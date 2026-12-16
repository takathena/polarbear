// TAHAP 1 (FEATURE-PLAN) — port 1:1 dari routes/x_tahap1.rs:
//
//	B3 Preferensi Notifikasi  → /api/notification-prefs
//	A1 Dashboard Bisnis       → /api/admin/stats
//	A4 Manajemen User         → /api/admin/users, /api/admin/impersonate(-stop)
//	B4 Halaman Perbandingan   → /api/compare
package main

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

func t1_strPtr(s string) *string { return &s }

func t1_boolArg(p *bool) any {
	if p == nil {
		return nil
	}
	return *p
}

// Tanggal WIB (YYYY-MM-DD) sebagai time.Time UTC tengah malam pada tanggal tsb.
func t1_jakartaDate(t time.Time) time.Time {
	d, _ := parseDate(jakartaDayString(t))
	return d
}

func t1_monthBounds(month string) (time.Time, time.Time) {
	y, m := 2026, 1
	if len(month) >= 7 {
		if v, err := strconv.Atoi(month[0:4]); err == nil {
			y = v
		}
		if v, err := strconv.Atoi(month[5:7]); err == nil {
			m = v
		}
	}
	start := time.Date(y, time.Month(m), 1, 0, 0, 0, 0, time.UTC)
	return start, start.AddDate(0, 1, 0)
}

func t1_prevMonth(month string) string {
	start, _ := t1_monthBounds(month)
	return start.AddDate(0, -1, 0).Format("2006-01")
}

// ------------------------------------------------------------------
// B3: preferensi notifikasi (5 saklar per user)
// ------------------------------------------------------------------

// GET /api/notification-prefs
func getNotificationPrefsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	var m, pv, nl, bat, gn bool
	err := s.Pool.QueryRow(ctx,
		"SELECT morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on FROM notification_prefs WHERE user_id = $1",
		user.ID).Scan(&m, &pv, &nl, &bat, &gn)
	if err == pgx.ErrNoRows {
		m, pv, nl, bat, gn = false, true, true, true, true
	} else if err != nil {
		return nil, errDB(err)
	}
	linked, err := linkedChat(s, user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{
		"morningOn": m, "pvAnomalyOn": pv, "nightLoadOn": nl,
		"batteryOn": bat, "goodNewsOn": gn,
		"linkedTelegram": linked != nil,
		"rules":          []string{"morning", "pv_anomaly", "night_load", "battery", "good_news"},
	}), nil
}

// POST /api/notification-prefs
func postNotificationPrefsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	ctx := r.Context()
	_, err = s.Pool.Exec(ctx,
		"INSERT INTO notification_prefs (user_id, morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on) "+
			"VALUES ($1, COALESCE($2, FALSE), COALESCE($3, TRUE), COALESCE($4, TRUE), COALESCE($5, TRUE), COALESCE($6, TRUE)) "+
			"ON CONFLICT (user_id) DO UPDATE SET "+
			"morning_on = COALESCE($2, notification_prefs.morning_on), "+
			"pv_anomaly_on = COALESCE($3, notification_prefs.pv_anomaly_on), "+
			"night_load_on = COALESCE($4, notification_prefs.night_load_on), "+
			"battery_on = COALESCE($5, notification_prefs.battery_on), "+
			"good_news_on = COALESCE($6, notification_prefs.good_news_on), "+
			"updated_at = now()",
		user.ID,
		t1_boolArg(jBoolPtr(b, "morningOn")),
		t1_boolArg(jBoolPtr(b, "pvAnomalyOn")),
		t1_boolArg(jBoolPtr(b, "nightLoadOn")),
		t1_boolArg(jBoolPtr(b, "batteryOn")),
		t1_boolArg(jBoolPtr(b, "goodNewsOn")))
	if err != nil {
		return nil, errDB(err)
	}
	audit(ctx, s.Pool, AuditEntry{
		UserID: &user.ID, Actor: user.Email,
		Action: "notif_prefs_update",
	})
	return resOk(Obj{"ok": true}), nil
}

// ------------------------------------------------------------------
// A1: Dashboard Bisnis
// ------------------------------------------------------------------

// GET /api/admin/stats
func adminStatsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	ctx := r.Context()
	now := time.Now().UTC()

	var mrrNow float64
	err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(price_rp / GREATEST(EXTRACT(EPOCH FROM (expires_at - starts_at)) / 86400.0, 1.0) * 30.0),0) FROM subscriptions WHERE status = 'active' AND expires_at > now()").Scan(&mrrNow)
	if err != nil {
		return nil, errDB(err)
	}

	// akhir bulan lalu (WIB) sebagai instant
	today := t1_jakartaDate(now)
	y, mo, _ := today.Date()
	firstThis := time.Date(y, mo, 1, 0, 0, 0, 0, time.UTC)
	var firstPrev time.Time
	if mo == time.January {
		firstPrev = time.Date(y-1, 12, 1, 0, 0, 0, 0, time.UTC)
	} else {
		firstPrev = time.Date(y, mo-1, 1, 0, 0, 0, 0, time.UTC)
	}
	prevEnd := startOfJakartaDay(firstThis) // 00:00 WIB hari-1 bulan ini dalam UTC
	prevStart := startOfJakartaDay(firstPrev)
	var mrrPrev float64
	err = s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(price_rp / GREATEST(EXTRACT(EPOCH FROM (expires_at - starts_at)) / 86400.0, 1.0) * 30.0),0) FROM subscriptions WHERE status <> 'revoked' AND starts_at <= $1 AND expires_at >= $2",
		prevEnd, prevStart).Scan(&mrrPrev)
	if err != nil {
		return nil, errDB(err)
	}

	var revenueThisMonth float64
	err = s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(amount_rp),0) FROM payments WHERE paid_at >= date_trunc('month', now())").Scan(&revenueThisMonth)
	if err != nil {
		return nil, errDB(err)
	}

	var activeDevices int64
	err = s.Pool.QueryRow(ctx,
		"SELECT COUNT(1) FROM subscriptions WHERE status = 'active' AND expires_at > now()").Scan(&activeDevices)
	if err != nil {
		return nil, errDB(err)
	}
	var expiredDevices int64
	err = s.Pool.QueryRow(ctx,
		"SELECT COUNT(1) FROM subscriptions WHERE status IN ('expired','revoked')").Scan(&expiredDevices)
	if err != nil {
		return nil, errDB(err)
	}

	in7 := now.Add(24 * 7 * time.Hour)
	expiring := []Obj{}
	rows, err := s.Pool.Query(ctx,
		"SELECT s.device_id, d.name, o.name, o.email, s.expires_at, s.price_rp FROM subscriptions s JOIN devices d ON d.id = s.device_id LEFT JOIN users o ON o.id = d.owner_user_id WHERE s.status = 'active' AND s.expires_at >= now() AND s.expires_at <= $1 ORDER BY s.expires_at ASC LIMIT 50",
		in7)
	if err != nil {
		return nil, errDB(err)
	}
	for rows.Next() {
		var devID, devName string
		var ownerName, ownerEmail *string
		var expiresAt time.Time
		var priceRp float64
		if err := rows.Scan(&devID, &devName, &ownerName, &ownerEmail, &expiresAt, &priceRp); err != nil {
			rows.Close()
			return nil, errDB(err)
		}
		expiring = append(expiring, Obj{
			"deviceId": devID, "deviceName": devName,
			"ownerName": strPtrVal(ownerName), "ownerEmail": strPtrVal(ownerEmail),
			"expiresAt": iso(expiresAt),
			"daysLeft":  int64(math.Ceil(float64(expiresAt.Sub(now).Milliseconds()) / 86400000.0)),
			"priceRp":   priceRp,
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	// pendapatan 12 bulan terakhir: uang yang benar-benar diterima (payments),
	// bukan harga penuh langganan yang diulang tiap bulan.
	var first12 time.Time
	if int(mo)-11 > 0 {
		first12 = time.Date(y, time.Month(int(mo)-11), 1, 0, 0, 0, 0, time.UTC)
	} else {
		back := 11 - int(mo)
		first12 = time.Date(y-1, time.Month(12-back), 1, 0, 0, 0, 0, time.UTC)
	}
	revenue12 := []Obj{}
	rows, err = s.Pool.Query(ctx,
		"SELECT to_char(m.mon, 'YYYY-MM'), COALESCE(SUM(p.amount_rp),0)::double precision FROM generate_series($1::date, $2::date, INTERVAL '1 month') m(mon) LEFT JOIN payments p ON p.paid_at >= m.mon AND p.paid_at < m.mon + INTERVAL '1 month' GROUP BY m.mon ORDER BY m.mon",
		first12.Format("2006-01-02"), firstThis.Format("2006-01-02"))
	if err != nil {
		return nil, errDB(err)
	}
	for rows.Next() {
		var mon string
		var total float64
		if err := rows.Scan(&mon, &total); err != nil {
			rows.Close()
			return nil, errDB(err)
		}
		revenue12 = append(revenue12, Obj{"month": mon, "total": round2(total)})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	// Pendaftaran client baru per hari bulan ini (WIB) untuk diagram Dashboard Bisnis.
	registrations := []Obj{}
	rows, err = s.Pool.Query(ctx,
		"SELECT to_char(m.mon, 'YYYY-MM-DD'), COUNT(u.id) FROM generate_series($1::date, $2::date, INTERVAL '1 day') m(mon) LEFT JOIN users u ON u.role = 'client' AND u.created_at >= (m.mon::timestamp AT TIME ZONE 'Asia/Jakarta') AND u.created_at < ((m.mon + INTERVAL '1 day')::timestamp AT TIME ZONE 'Asia/Jakarta') GROUP BY m.mon ORDER BY m.mon",
		firstThis.Format("2006-01-02"), today.Format("2006-01-02"))
	if err != nil {
		return nil, errDB(err)
	}
	for rows.Next() {
		var d string
		var c int64
		if err := rows.Scan(&d, &c); err != nil {
			rows.Close()
			return nil, errDB(err)
		}
		registrations = append(registrations, Obj{"day": d, "count": c})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	// Perangkat baru per hari bulan ini (WIB), seri kedua diagram pendaftaran.
	deviceRegistrations := []Obj{}
	rows, err = s.Pool.Query(ctx,
		"SELECT to_char(m.mon, 'YYYY-MM-DD'), COUNT(d.id) FROM generate_series($1::date, $2::date, INTERVAL '1 day') m(mon) LEFT JOIN devices d ON d.created_at >= (m.mon::timestamp AT TIME ZONE 'Asia/Jakarta') AND d.created_at < ((m.mon + INTERVAL '1 day')::timestamp AT TIME ZONE 'Asia/Jakarta') GROUP BY m.mon ORDER BY m.mon",
		firstThis.Format("2006-01-02"), today.Format("2006-01-02"))
	if err != nil {
		return nil, errDB(err)
	}
	for rows.Next() {
		var d string
		var c int64
		if err := rows.Scan(&d, &c); err != nil {
			rows.Close()
			return nil, errDB(err)
		}
		deviceRegistrations = append(deviceRegistrations, Obj{"day": d, "count": c})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	var paymentsThisMonthCount int64
	err = s.Pool.QueryRow(ctx,
		"SELECT COUNT(1) FROM payments WHERE paid_at >= date_trunc('month', now())").Scan(&paymentsThisMonthCount)
	if err != nil {
		return nil, errDB(err)
	}

	recentPayments := []Obj{}
	rows, err = s.Pool.Query(ctx,
		"SELECT p.id, p.paid_at, p.amount_rp, p.method, COALESCE(p.plan,''), COALESCE(d.name,'—') FROM payments p LEFT JOIN devices d ON d.id = p.device_id ORDER BY p.paid_at DESC LIMIT 10")
	if err != nil {
		return nil, errDB(err)
	}
	for rows.Next() {
		var id, method, plan, devName string
		var paidAt time.Time
		var amt float64
		if err := rows.Scan(&id, &paidAt, &amt, &method, &plan, &devName); err != nil {
			rows.Close()
			return nil, errDB(err)
		}
		recentPayments = append(recentPayments, Obj{
			"id": id, "paidAt": iso(paidAt), "amountRp": round2(amt),
			"method": method, "plan": plan, "deviceName": devName,
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	var growth any
	if mrrPrev > 0.0 {
		growth = round2((mrrNow - mrrPrev) / mrrPrev * 100.0)
	}
	return resOk(Obj{
		"mrrNow":                       round2(mrrNow),
		"mrrPrev":                      round2(mrrPrev),
		"revenueThisMonth":             round2(revenueThisMonth),
		"growthPct":                    growth,
		"activeDevices":                activeDevices,
		"expiredDevices":               expiredDevices,
		"expiring":                     expiring,
		"revenue12":                    revenue12,
		"paymentsThisMonthCount":       paymentsThisMonthCount,
		"registrationsThisMonth":       registrations,
		"deviceRegistrationsThisMonth": deviceRegistrations,
		"recentPayments":               recentPayments,
	}), nil
}

// ------------------------------------------------------------------
// A4: manajemen user
// ------------------------------------------------------------------

// GET /api/admin/users?search=
func adminUsersHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	ctx := r.Context()
	search := r.URL.Query().Get("search")
	users := []Obj{}
	rows, err := s.Pool.Query(ctx,
		"SELECT u.id, u.name, u.email, u.role, u.is_active, (SELECT COUNT(1) FROM devices d WHERE d.owner_user_id = u.id), u.created_at FROM users u WHERE ($1 = '' OR u.email ILIKE '%' || $1 || '%' OR u.name ILIKE '%' || $1 || '%') ORDER BY u.created_at ASC LIMIT 200",
		search)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, name, email, role string
		var isActive bool
		var devices int64
		var createdAt time.Time
		if err := rows.Scan(&id, &name, &email, &role, &isActive, &devices, &createdAt); err != nil {
			return nil, errDB(err)
		}
		users = append(users, Obj{
			"id": id, "name": name, "email": email, "role": role, "isActive": isActive,
			"devices": devices, "createdAt": iso(createdAt),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"users": users}), nil
}

// POST /api/admin/users {action: "reset-password"|"toggle-active", userId}
func postAdminUsersHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	ctx := r.Context()
	action := jStr(b, "action")
	userID := jStr(b, "userId")

	var tid, tname, temail string
	err = s.Pool.QueryRow(ctx, "SELECT id, name, email FROM users WHERE id = $1", userID).Scan(&tid, &tname, &temail)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	} else if err != nil {
		return nil, errDB(err)
	}

	switch action {
	case "reset-password":
		// password sementara — ditampilkan SEKALI di layar admin
		temp := genSessionToken()[:12]
		hash := hashPassword(temp)
		if _, err := s.Pool.Exec(ctx, "UPDATE users SET password_hash = $2 WHERE id = $1", tid, hash); err != nil {
			return nil, errDB(err)
		}
		// cabut semua sesi target agar login ulang wajib
		if _, err := s.Pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1 AND impersonated_by IS NULL", tid); err != nil {
			return nil, errDB(err)
		}
		audit(ctx, s.Pool, AuditEntry{
			UserID: &tid, Actor: admin.Email,
			Action: "admin_reset_password", Target: &temail,
			Detail: t1_strPtr("password sementara dibuat oleh admin"),
		})
		return resOk(Obj{"ok": true, "tempPassword": temp, "email": temail, "name": tname}), nil
	case "toggle-active":
		var active bool
		if err := s.Pool.QueryRow(ctx, "SELECT is_active FROM users WHERE id = $1", tid).Scan(&active); err != nil {
			return nil, errDB(err)
		}
		if tid == admin.ID {
			return nil, errBad("cannot_deactivate_self")
		}
		if _, err := s.Pool.Exec(ctx, "UPDATE users SET is_active = $2 WHERE id = $1", tid, !active); err != nil {
			return nil, errDB(err)
		}
		if active {
			_, _ = s.Pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", tid)
		}
		audit(ctx, s.Pool, AuditEntry{
			UserID: &tid, Actor: admin.Email,
			Action: "admin_toggle_active", Target: &temail,
			OldVal: t1_strPtr(strconv.FormatBool(active)), NewVal: t1_strPtr(strconv.FormatBool(!active)),
		})
		return resOk(Obj{"ok": true, "isActive": !active}), nil
	default:
		return nil, errBad("unknown_action")
	}
}

// POST /api/admin/impersonate {userId} — mulai "mode bantuan"
func impersonateStartHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	adminToken := extractSessionToken(r)
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	userID := jStr(b, "userId")
	if userID == admin.ID {
		return nil, errBad("cannot_impersonate_self")
	}
	var tid, tname, temail string
	var tactive bool
	err = s.Pool.QueryRow(ctx, "SELECT id, name, email, is_active FROM users WHERE id = $1", userID).Scan(&tid, &tname, &temail, &tactive)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	} else if err != nil {
		return nil, errDB(err)
	}
	if !tactive {
		return nil, errBad("user_inactive")
	}
	// sesi baru milik TARGET dengan penanda sesi admin asal
	token, err := createSession(ctx, s.Pool, tid)
	if err != nil {
		return nil, errDB(err)
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE sessions SET impersonated_by = $2 WHERE id = $1", token, adminToken); err != nil {
		return nil, errDB(err)
	}
	audit(ctx, s.Pool, AuditEntry{
		UserID: &tid, Actor: admin.Email,
		Action: "impersonate_start", Target: &temail,
		Detail: t1_strPtr("admin masuk mode bantuan (read-only)"),
	})
	res := resOk(Obj{
		"ok": true,
		"target": Obj{
			"id": tid, "name": tname, "email": temail,
		},
		"banner": "MODE BANTUAN — akun admin melihat akun user (read-only)",
	})
	res.Header = http.Header{}
	res.Header.Set("Set-Cookie", sessionCookieValue(token, s.Cfg.CookieSecure))
	return res, nil
}

// POST /api/admin/impersonate-stop — kembali ke sesi admin
func impersonateStopHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	token := extractSessionToken(r)
	var adminTokenPtr *string
	err := s.Pool.QueryRow(ctx, "SELECT impersonated_by FROM sessions WHERE id = $1", token).Scan(&adminTokenPtr)
	if err != nil && err != pgx.ErrNoRows {
		return nil, errDB(err)
	}
	if adminTokenPtr == nil {
		return nil, errBad("not_impersonating")
	}
	adminToken := *adminTokenPtr
	// verifikasi sesi admin asal masih hidup
	var adminEmailPtr *string
	err = s.Pool.QueryRow(ctx,
		"SELECT u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.expires_at > now() AND u.role = 'admin'",
		adminToken).Scan(&adminEmailPtr)
	if err != nil && err != pgx.ErrNoRows {
		return nil, errDB(err)
	}
	if adminEmailPtr == nil {
		return nil, newApiError(http.StatusUnauthorized, "admin_session_gone")
	}
	adminEmail := *adminEmailPtr
	audit(ctx, s.Pool, AuditEntry{
		UserID: &user.ID, Actor: adminEmail,
		Action: "impersonate_stop", Target: &user.Email,
	})
	_, _ = s.Pool.Exec(ctx, "DELETE FROM sessions WHERE id = $1", token)
	res := resOk(Obj{"ok": true, "restored": adminEmail})
	res.Header = http.Header{}
	res.Header.Set("Set-Cookie", sessionCookieValue(adminToken, s.Cfg.CookieSecure))
	return res, nil
}

// ------------------------------------------------------------------
// B4: perbandingan dua bulan (adil: bulan berjalan dibatasi s.d. hari ini)
// ------------------------------------------------------------------

type t1_dayRow struct {
	Day      time.Time
	PvKwh    float64
	LoadKwh  float64
	HematKwh float64
	Weather  string
}

func t1_fetchMonth(ctx context.Context, s *AppState, deviceID, m string) ([]t1_dayRow, error) {
	start, next := t1_monthBounds(m)
	rows, err := s.Pool.Query(ctx,
		"SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
		deviceID, start.Format("2006-01-02"), next.Format("2006-01-02"))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []t1_dayRow{}
	for rows.Next() {
		var dr t1_dayRow
		if err := rows.Scan(&dr.Day, &dr.PvKwh, &dr.LoadKwh, &dr.HematKwh, &dr.Weather); err != nil {
			return nil, err
		}
		out = append(out, dr)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// GET /api/compare?deviceId=&month=YYYY-MM
func getCompareHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	vis := deviceVisibleTo(user, dev)
	if vis == nil {
		return nil, errNotFound()
	}
	deviceName := vis.Name

	// Mode semua bulan: total per metrik untuk 12 bulan terakhir (satu diagram).
	if q.Get("range") == "all" {
		today := t1_jakartaDate(time.Now().UTC())
		startM := today.Format("2006-01")
		for i := 0; i < 11; i++ {
			startM = t1_prevMonth(startM)
		}
		start, _ := t1_monthBounds(startM)
		_, end := t1_monthBounds(today.Format("2006-01"))
		months := []Obj{}
		rows, err := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM') AS m, COALESCE(sum(pv_kwh), 0), COALESCE(sum(load_kwh), 0), COALESCE(sum(hemat_kwh), 0) FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 GROUP BY m ORDER BY m ASC",
			deviceID, start.Format("2006-01-02"), end.Format("2006-01-02"))
		if err != nil {
			return nil, errDB(err)
		}
		for rows.Next() {
			var mon string
			var pv, load, hemat float64
			if err := rows.Scan(&mon, &pv, &load, &hemat); err != nil {
				rows.Close()
				return nil, errDB(err)
			}
			months = append(months, Obj{
				"month": mon, "pvKwh": round2(pv), "loadKwh": round2(load), "hematKwh": round2(hemat),
			})
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
		// 10 hari terbaik dari 12 bulan terakhir, per metrik (untuk card UI mode semua bulan).
		bestDays := Obj{}
		for _, kv := range []struct{ Key, Col string }{{"pvKwh", "pv_kwh"}, {"loadKwh", "load_kwh"}, {"hematKwh", "hemat_kwh"}} {
			dayRows := []Obj{}
			drows, err := s.Pool.Query(ctx,
				fmt.Sprintf("SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY %s DESC LIMIT 10", kv.Col),
				deviceID, start.Format("2006-01-02"), end.Format("2006-01-02"))
			if err != nil {
				return nil, errDB(err)
			}
			for drows.Next() {
				var dr t1_dayRow
				if err := drows.Scan(&dr.Day, &dr.PvKwh, &dr.LoadKwh, &dr.HematKwh, &dr.Weather); err != nil {
					drows.Close()
					return nil, errDB(err)
				}
				dayRows = append(dayRows, Obj{
					"day": dr.Day.Format("2006-01-02"), "pvKwh": round2(dr.PvKwh), "loadKwh": round2(dr.LoadKwh),
					"hematKwh": round2(dr.HematKwh), "weather": dr.Weather,
				})
			}
			drows.Close()
			if err := drows.Err(); err != nil {
				return nil, errDB(err)
			}
			bestDays[kv.Key] = dayRows
		}
		return resOk(Obj{
			"device":      Obj{"id": deviceID, "name": deviceName},
			"months":      months,
			"bestDays":    bestDays,
			"generatedAt": iso(time.Now().UTC()),
		}), nil
	}

	today := t1_jakartaDate(time.Now().UTC())
	month := q.Get("month")
	if !(len(month) == 7 && month != "") {
		month = today.Format("2006-01")
	}
	// Bulan pembanding bebas via `vs` (default: bulan sebelumnya).
	prev := q.Get("vs")
	if !(len(prev) == 7 && prev != "") {
		prev = t1_prevMonth(month)
	}
	curStr := today.Format("2006-01")
	isCurrent := month == curStr || prev == curStr

	curRows, err := t1_fetchMonth(ctx, s, deviceID, month)
	if err != nil {
		return nil, errDB(err)
	}
	prevRows, err := t1_fetchMonth(ctx, s, deviceID, prev)
	if err != nil {
		return nil, errDB(err)
	}

	// perbandingan adil: hanya rentang tanggal yang tersedia di kedua bulan
	align := len(curRows)
	if len(prevRows) < align {
		align = len(prevRows)
	}
	if month == curStr || prev == curStr {
		if today.Day() < align {
			align = today.Day()
		}
	}
	sumN := func(rows []t1_dayRow, n int) (float64, float64, float64) {
		var a, b, c float64
		for i := 0; i < n && i < len(rows); i++ {
			a += rows[i].PvKwh
			b += rows[i].LoadKwh
			c += rows[i].HematKwh
		}
		return a, b, c
	}
	cPv, cLoad, cHemat := sumN(curRows, align)
	pPv, pLoad, pHemat := sumN(prevRows, align)
	pct := func(c, p float64) any {
		if p > 0.0 {
			return round2((c - p) / p * 100.0)
		}
		return nil
	}

	series := func(rows []t1_dayRow) []Obj {
		out := []Obj{}
		for _, r := range rows {
			out = append(out, Obj{
				"day":   r.Day.Day(),
				"pvKwh": round2(r.PvKwh), "loadKwh": round2(r.LoadKwh),
				"hematKwh": round2(r.HematKwh), "weather": r.Weather,
			})
		}
		return out
	}

	// 9 hari terbaik & terlemah dari GABUNGAN kedua bulan yang diadu,
	// masing-masing dibatasi hari yang setara (align) supaya adil.
	ranked := []t1_dayRow{}
	ranked = append(ranked, curRows[:min(align, len(curRows))]...)
	ranked = append(ranked, prevRows[:min(align, len(prevRows))]...)
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].HematKwh > ranked[j].HematKwh })
	best := []Obj{}
	for i := 0; i < 9 && i < len(ranked); i++ {
		best = append(best, Obj{
			"day": ranked[i].Day.Format("2006-01-02"), "hematKwh": round2(ranked[i].HematKwh), "weather": ranked[i].Weather,
		})
	}
	asc := append([]t1_dayRow(nil), ranked...)
	sort.SliceStable(asc, func(i, j int) bool { return asc[i].HematKwh < asc[j].HematKwh })
	worst := []Obj{}
	for i := 0; i < 9 && i < len(asc); i++ {
		worst = append(worst, Obj{
			"day": asc[i].Day.Format("2006-01-02"), "hematKwh": round2(asc[i].HematKwh), "weather": asc[i].Weather,
		})
	}

	return resOk(Obj{
		"device":      Obj{"id": deviceID, "name": deviceName},
		"month":       month,
		"prevMonth":   prev,
		"partial":     isCurrent,
		"alignedDays": align,
		"current":     series(curRows),
		"prev":        series(prevRows),
		"summary": Obj{
			"pvPct":    pct(cPv, pPv),
			"loadPct":  pct(cLoad, pLoad),
			"hematPct": pct(cHemat, pHemat),
			"pvNow":    round2(cPv), "pvPrev": round2(pPv),
			"loadNow": round2(cLoad), "loadPrev": round2(pLoad),
			"hematNow": round2(cHemat), "hematPrev": round2(pHemat),
		},
		"best":        best,
		"worst":       worst,
		"generatedAt": iso(time.Now().UTC()),
	}), nil
}
