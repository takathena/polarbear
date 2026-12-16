// GET/POST /api/alerts — port dari alerts.rs (F-2, F-7).
package main

import (
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

func alrUnreadCount(s *AppState, r *http.Request, admin bool, userID string) int64 {
	var unread int64
	if admin {
		_ = s.Pool.QueryRow(r.Context(), "SELECT COUNT(1) FROM alerts WHERE read_at IS NULL").Scan(&unread)
	} else {
		_ = s.Pool.QueryRow(r.Context(),
			"SELECT COUNT(1) FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.read_at IS NULL AND d.owner_user_id = $1", userID).Scan(&unread)
	}
	return unread
}

// alrFirstDeviceID: queryScalar id device pertama; "" bila tidak ada baris.
func alrFirstDeviceID(s *AppState, r *http.Request, query string, args ...any) (string, error) {
	var id *string
	err := s.Pool.QueryRow(r.Context(), query, args...).Scan(&id)
	if err == pgx.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if id == nil {
		return "", nil
	}
	return *id, nil
}

func listAlertsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	qp := r.URL.Query()
	admin := user.Role == "admin"
	ctx := r.Context()

	if qp.Has("count") {
		return resOk(Obj{"unread": alrUnreadCount(s, r, admin, user.ID)}), nil
	}

	limit64 := int64(50)
	if v := qp.Get("limit"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			limit64 = n
		}
	}
	if limit64 < 1 {
		limit64 = 1
	}
	if limit64 > 200 {
		limit64 = 200
	}
	limit := int(limit64)

	type alrRow struct {
		id, deviceID, deviceName, typ, severity, message string
		ts                                               time.Time
		readAt                                           *time.Time
		delivered                                        bool
	}
	rowsOut := []alrRow{}
	var rows pgx.Rows
	var err error
	if admin {
		rows, err = s.Pool.Query(ctx,
			"SELECT a.id, a.device_id, d.name, a.type, a.severity, a.message, a.ts, a.read_at, a.delivered FROM alerts a JOIN devices d ON d.id = a.device_id ORDER BY a.ts DESC LIMIT $1", limit)
	} else {
		rows, err = s.Pool.Query(ctx,
			"SELECT a.id, a.device_id, d.name, a.type, a.severity, a.message, a.ts, a.read_at, a.delivered FROM alerts a JOIN devices d ON d.id = a.device_id WHERE d.owner_user_id = $1 ORDER BY a.ts DESC LIMIT $2", user.ID, limit)
	}
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	for rows.Next() {
		var row alrRow
		if serr := rows.Scan(&row.id, &row.deviceID, &row.deviceName, &row.typ, &row.severity, &row.message, &row.ts, &row.readAt, &row.delivered); serr != nil {
			return nil, errDB(serr)
		}
		rowsOut = append(rowsOut, row)
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	alerts := []any{}
	for _, row := range rowsOut {
		var readAt any
		if row.readAt != nil {
			readAt = iso(*row.readAt)
		}
		alerts = append(alerts, Obj{
			"id": row.id, "deviceId": row.deviceID, "deviceName": row.deviceName, "type": row.typ,
			"severity": row.severity, "message": row.message, "ts": iso(row.ts),
			"readAt": readAt, "delivered": row.delivered,
		})
	}
	return resOk(Obj{
		"unread": alrUnreadCount(s, r, admin, user.ID),
		"alerts": alerts,
	}), nil
}

func postAlertsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	action := jStr(b, "action")
	admin := user.Role == "admin"
	ctx := r.Context()

	if action == "read" {
		id := jStr(b, "id")
		var owner *string
		err := s.Pool.QueryRow(ctx,
			"SELECT d.owner_user_id FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.id = $1", id).Scan(&owner)
		if err == pgx.ErrNoRows {
			return nil, errNotFound()
		}
		if err != nil {
			return nil, errDB(err)
		}
		if !admin && (owner == nil || *owner != user.ID) {
			return nil, errForbidden()
		}
		if _, err := s.Pool.Exec(ctx, "UPDATE alerts SET read_at = $2 WHERE id = $1", id, time.Now().UTC()); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"ok": true}), nil
	}

	if action == "readAll" {
		if admin {
			if _, err := s.Pool.Exec(ctx, "UPDATE alerts SET read_at = $1 WHERE read_at IS NULL", time.Now().UTC()); err != nil {
				return nil, errDB(err)
			}
		} else {
			if _, err := s.Pool.Exec(ctx,
				"UPDATE alerts SET read_at = $1 WHERE read_at IS NULL AND device_id IN (SELECT id FROM devices WHERE owner_user_id = $2)", time.Now().UTC(), user.ID); err != nil {
				return nil, errDB(err)
			}
		}
		return resOk(Obj{"ok": true}), nil
	}

	if action == "test" {
		// Uji kirim ke bot milik user ini (F-7 "Uji Kirim")
		testUser := &AuthUser{
			ID: user.ID, Name: "", Email: user.Email, Role: user.Role,
			RateRpPerKwh: 0.0, Locale: user.Locale,
			BotToken: user.BotToken, ChatID: user.ChatID,
			TelegramEnabled: true, TelegramEvents: "*", Impersonated: false,
		}
		res := notifyUser(ctx, s, testUser, EVTest, "PolarBear", "pengiriman uji", true)

		deviceID := ""
		if admin {
			id, qerr := alrFirstDeviceID(s, r, "SELECT id FROM devices ORDER BY created_at ASC LIMIT 1")
			if qerr != nil {
				return nil, errDB(qerr)
			}
			deviceID = id
		} else {
			id, qerr := alrFirstDeviceID(s, r, "SELECT id FROM devices WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1", user.ID)
			if qerr != nil {
				return nil, errDB(qerr)
			}
			deviceID = id
			if deviceID == "" {
				// fallback seperti v1: device pertama apa pun (alert test masih perlu device)
				id2, qerr := alrFirstDeviceID(s, r, "SELECT id FROM devices ORDER BY created_at ASC LIMIT 1")
				if qerr != nil {
					return nil, errDB(qerr)
				}
				deviceID = id2
			}
		}
		if deviceID != "" {
			message := "Alert uji dibuat di dashboard, tapi pengiriman Telegram GAGAL — periksa bot token & chat id di Pengaturan."
			if res.Delivered {
				message = "Alert uji TERKIRIM ke Telegram Anda. Konfigurasi bot valid."
			}
			_, _ = s.Pool.Exec(ctx,
				"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'test','info',$3,$4)",
				genID(), deviceID, message, res.Delivered)
		}
		return resOk(Obj{"ok": true, "delivered": res.Delivered, "reason": res.Reason}), nil
	}

	return nil, errBad("unknown_action")
}
