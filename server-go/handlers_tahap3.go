// TAHAP 3 (FEATURE-PLAN) — port 1:1 dari routes/x_tahap3.rs:
//
//	C3 Share Link      → /api/share-links + publik /api/share/{token}
//	C2 Grup Device     → /api/groups, /api/groups/dashboard
//	C1 Bot Telegram    → /api/telegram/link (kode, status, unlink) + /api/telegram/simulate
//	C4 API & Webhook   → /api/api-keys, /api/webhooks, /api/v1/* (X-API-Key)
//	+ pemicu job manual admin: POST /api/admin/jobs/run
//	+ endpoint uji webhook: /api/webhook-echo/{nonce}
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func t3TokenHex(n int) string {
	tok := genSessionToken()
	if n > len(tok) {
		n = len(tok)
	}
	return tok[:n]
}

func t3IsoPtr(t *time.Time) any {
	if t == nil {
		return nil
	}
	return iso(*t)
}

// t3Action membaca field "action" dengan default hanya bila tidak ada/tidak string.
func t3Action(b Obj, def string) string {
	if v, ok := jGet(b, "action").(string); ok {
		return v
	}
	return def
}

func t3StrSlice(b Obj, key string) []string {
	out := []string{}
	for _, v := range jArr(b, key) {
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func t3JoinStrSlice(b Obj, key string) string {
	return strings.Join(t3StrSlice(b, key), ",")
}

func t3QueryInt64(r *http.Request, key string, def int64) int64 {
	v := r.URL.Query().Get(key)
	if v == "" {
		return def
	}
	if n, err := strconv.ParseInt(v, 10, 64); err == nil {
		return n
	}
	return def
}

func t3ClampInt64(v, lo, hi int64) int64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// t3TodayWIB — tanggal WIB hari ini sebagai time.Time tengah malam UTC (padanan NaiveDate).
func t3TodayWIB() time.Time {
	wib := time.Now().UTC().Add(7 * time.Hour)
	return time.Date(wib.Year(), wib.Month(), wib.Day(), 0, 0, 0, 0, time.UTC)
}

func t3Date(y int, m time.Month, d int) time.Time {
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

func t3FormatDate(t time.Time) string { return t.Format("2006-01-02") }

// t3ValidDate menolak bulan/tanggal tak valid (padanan NaiveDate::from_ymd_opt().is_none()).
func t3ValidDate(y, mo, d int) bool {
	if mo < 1 || mo > 12 || d < 1 || d > 31 {
		return false
	}
	t := t3Date(y, time.Month(mo), d)
	return t.Year() == y && int(t.Month()) == mo && t.Day() == d
}

// t3ChartMonth — padanan validasi ?month=YYYY-MM di group_dashboard.
func t3ChartMonth(r *http.Request) (string, *string) {
	m, ok := r.URL.Query()["month"]
	if !ok || len(m) == 0 {
		return "", nil
	}
	raw := m[0]
	parts := strings.Split(raw, "-")
	if len(parts) != 2 {
		return "", nil
	}
	y, err1 := strconv.Atoi(parts[0])
	mo, err2 := strconv.Atoi(parts[1])
	if err1 != nil || err2 != nil || !t3ValidDate(y, mo, 1) {
		return "", nil
	}
	return strings.Clone(raw), &raw
}

func t3MonthParts(month string) (int, int) {
	y, mo := 2026, 1
	if len(month) >= 4 {
		if v, err := strconv.Atoi(month[0:4]); err == nil {
			y = v
		}
	}
	if len(month) >= 7 {
		if v, err := strconv.Atoi(month[5:7]); err == nil {
			mo = v
		}
	}
	return y, mo
}

// ------------------------------------------------------------------
// C3: share link
// ------------------------------------------------------------------

// GET /api/share-links?deviceId=
func getShareLinksHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	deviceID := r.URL.Query().Get("deviceId")
	rows, err := s.Pool.Query(ctx,
		"SELECT s.id, s.token, s.device_id, s.label, s.expires_at, s.revoked_at, s.created_at "+
			"FROM share_links s JOIN devices d ON d.id = s.device_id "+
			"WHERE ($1 = '' OR s.device_id = $1) "+
			"AND ($2 = 'admin' OR d.owner_user_id = $3) "+
			"ORDER BY s.created_at DESC LIMIT 100",
		deviceID, user.Role, user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	links := []any{}
	for rows.Next() {
		var id, token, devID string
		var label *string
		var expiresAt, revokedAt *time.Time
		var createdAt time.Time
		if err := rows.Scan(&id, &token, &devID, &label, &expiresAt, &revokedAt, &createdAt); err != nil {
			return nil, errDB(err)
		}
		links = append(links, Obj{
			"id": id, "token": token, "deviceId": devID, "label": label,
			"expiresAt": t3IsoPtr(expiresAt), "revokedAt": t3IsoPtr(revokedAt), "createdAt": iso(createdAt),
			"url": fmt.Sprintf("/share/%s", token),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"links": links}), nil
}

// POST /api/share-links {deviceId, label?, expiresInDays?} | {action:"revoke", id}
func postShareLinksHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	ctx := r.Context()
	if jStr(b, "action") == "revoke" {
		id := jStr(b, "id")
		ct, err := s.Pool.Exec(ctx,
			"UPDATE share_links s SET revoked_at = now() FROM devices d "+
				"WHERE s.device_id = d.id AND s.id = $1 "+
				"AND ($2 = 'admin' OR d.owner_user_id = $3) AND s.revoked_at IS NULL",
			id, user.Role, user.ID)
		if err != nil {
			return nil, errDB(err)
		}
		if ct.RowsAffected() == 0 {
			return nil, errNotFound()
		}
		return resOk(Obj{"ok": true}), nil
	}
	deviceID := jStr(b, "deviceId")
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	vis := deviceVisibleTo(user, dev)
	if vis == nil {
		return nil, errNotFound()
	}
	label := jStrPtr(b, "label")
	days := jIntDef(b, "expiresInDays", 0)
	var expiresAt any
	if days > 0 {
		expiresAt = time.Now().UTC().Add(time.Duration(days) * 24 * time.Hour)
	}
	token := t3TokenHex(24)
	id := genID()
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO share_links (id, token, device_id, created_by, label, expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
		id, token, deviceID, user.Email, label, expiresAt); err != nil {
		return nil, errDB(err)
	}
	detailDays := int64(0)
	if days > 0 {
		detailDays = days
	}
	detail := fmt.Sprintf("berlaku %d hari", detailDays)
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: &deviceID, UserID: &user.ID, Actor: user.Email,
		Action: "share_link_create", Target: &vis.Name,
		NewVal: label, Detail: &detail,
	})
	return resOk(Obj{"ok": true, "id": id, "token": token, "url": fmt.Sprintf("/share/%s", token)}), nil
}

// GET /api/share/{token} — PUBLIK, tanpa login, baca-saja
func publicShareHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	token := r.PathValue("token")
	var deviceID, name string
	var expiresAt, revokedAt *time.Time
	err := s.Pool.QueryRow(ctx,
		"SELECT s.device_id, d.name, s.expires_at, s.revoked_at FROM share_links s "+
			"JOIN devices d ON d.id = s.device_id WHERE s.token = $1", token).
		Scan(&deviceID, &name, &expiresAt, &revokedAt)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	}
	if err != nil {
		return nil, errDB(err)
	}
	if revokedAt != nil {
		return nil, newApiError(http.StatusGone, "link_revoked")
	}
	if expiresAt != nil && expiresAt.Before(time.Now().UTC()) {
		return nil, newApiError(http.StatusGone, "link_expired")
	}
	device, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if device == nil {
		return nil, errNotFound()
	}
	var latestAny any
	{
		var ts time.Time
		var pvW, loadW, battW, soc, gridW, tempC float64
		err := s.Pool.QueryRow(ctx,
			"SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings "+
				"WHERE device_id = $1 ORDER BY ts DESC LIMIT 1", deviceID).
			Scan(&ts, &pvW, &loadW, &battW, &soc, &gridW, &tempC)
		if err == nil {
			latestAny = latestJSON(ts, pvW, loadW, battW, round2(soc), gridW, tempC)
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}
	var todayAny any
	{
		var pvKwh, loadKwh, hematKwh float64
		err := s.Pool.QueryRow(ctx,
			"SELECT pv_kwh, load_kwh, hemat_kwh FROM daily_energy "+
				"WHERE device_id = $1 AND day = (now() + interval '7 hours')::date", deviceID).
			Scan(&pvKwh, &loadKwh, &hematKwh)
		if err == nil {
			todayAny = Obj{
				"pvKwh": round2(pvKwh), "loadKwh": round2(loadKwh), "hematKwh": round2(hematKwh),
			}
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}
	rows, err := s.Pool.Query(ctx,
		"SELECT hour_ts, pv_wh, load_wh FROM hourly_energy "+
			"WHERE device_id = $1 AND hour_ts >= now() - interval '24 hours' ORDER BY hour_ts ASC", deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	hourly := []any{}
	for rows.Next() {
		var hourTs time.Time
		var pvWh, loadWh float64
		if err := rows.Scan(&hourTs, &pvWh, &loadWh); err != nil {
			return nil, errDB(err)
		}
		hourly = append(hourly, Obj{
			"hour": iso(hourTs), "pvKwh": round2(pvWh / 1000.0), "loadKwh": round2(loadWh / 1000.0),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{
		"share": true,
		"device": Obj{
			"id": deviceID, "name": name, "status": device.Status,
			"lastSeenAt": t3IsoPtr(device.LastSeenAt),
		},
		"latest":      latestAny,
		"today":       todayAny,
		"hourly24":    hourly,
		"generatedAt": iso(time.Now().UTC()),
	}), nil
}

// ------------------------------------------------------------------
// C2: grup device
// ------------------------------------------------------------------

// GET /api/groups
func getGroupsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	rows, err := s.Pool.Query(r.Context(),
		"SELECT g.id, g.name, (SELECT COUNT(1) FROM device_group_members m WHERE m.group_id = g.id), g.image_url "+
			"FROM device_groups g WHERE ($1 = 'admin' OR g.owner_user_id = $2) ORDER BY g.created_at ASC",
		user.Role, user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	groups := []any{}
	for rows.Next() {
		var id, name string
		var members int64
		var imageURL *string
		if err := rows.Scan(&id, &name, &members, &imageURL); err != nil {
			return nil, errDB(err)
		}
		groups = append(groups, Obj{"id": id, "name": name, "members": members, "imageUrl": imageURL})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"groups": groups}), nil
}

// POST /api/groups {action: create|rename|add-device|remove-device|delete, ...}
func postGroupsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	ctx := r.Context()
	action := t3Action(b, "create")

	if action == "create" {
		name := strings.TrimSpace(jStr(b, "name"))
		if name == "" {
			return nil, errBad("missing_name")
		}
		id := genID()
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO device_groups (id, owner_user_id, name) VALUES ($1,$2,$3)",
			id, user.ID, name); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"ok": true, "id": id, "name": name}), nil
	}

	groupID := jStr(b, "groupId")
	// kepemilikan grup: admin boleh semua, client hanya miliknya
	var owned string
	err = s.Pool.QueryRow(ctx,
		"SELECT g.owner_user_id FROM device_groups g WHERE g.id = $1 AND ($2 = 'admin' OR g.owner_user_id = $3)",
		groupID, user.Role, user.ID).Scan(&owned)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	}
	if err != nil {
		return nil, errDB(err)
	}

	switch action {
	case "rename":
		name := strings.TrimSpace(jStr(b, "name"))
		if name == "" {
			return nil, errBad("missing_name")
		}
		if _, err := s.Pool.Exec(ctx,
			"UPDATE device_groups SET name = $2 WHERE id = $1", groupID, name); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"ok": true}), nil
	case "set-image":
		raw := strings.TrimSpace(jStr(b, "imageUrl"))
		if utf8.RuneCountInString(raw) > 2048 {
			return nil, errBad("image_too_long")
		}
		var value *string
		if raw != "" {
			v := raw
			value = &v
		}
		if _, err := s.Pool.Exec(ctx,
			"UPDATE device_groups SET image_url = $2 WHERE id = $1", groupID, value); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"ok": true}), nil
	case "add-device", "remove-device":
		deviceID := jStr(b, "deviceId")
		dev, err := fetchDevice(ctx, s.Pool, deviceID)
		if err != nil {
			return nil, errDB(err)
		}
		if dev == nil {
			return nil, errNotFound()
		}
		// device harus milik pemilik grup (admin bebas)
		if user.Role != "admin" && (dev.OwnerUserID == nil || *dev.OwnerUserID != user.ID) {
			return nil, errForbidden()
		}
		if action == "add-device" {
			if _, err := s.Pool.Exec(ctx,
				"INSERT INTO device_group_members (group_id, device_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
				groupID, deviceID); err != nil {
				return nil, errDB(err)
			}
		} else {
			if _, err := s.Pool.Exec(ctx,
				"DELETE FROM device_group_members WHERE group_id = $1 AND device_id = $2",
				groupID, deviceID); err != nil {
				return nil, errDB(err)
			}
		}
		return resOk(Obj{"ok": true}), nil
	case "delete":
		if _, err := s.Pool.Exec(ctx,
			"DELETE FROM device_groups WHERE id = $1", groupID); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"ok": true}), nil
	default:
		return nil, errBad("unknown_action")
	}
}

// GET /api/groups/dashboard?groupId=
func groupDashboardHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	groupID := r.URL.Query().Get("groupId")
	chartMonthStr, chartMonth := t3ChartMonth(r)

	var gid, gname, owner string
	err := s.Pool.QueryRow(ctx,
		"SELECT id, name, owner_user_id FROM device_groups WHERE id = $1", groupID).
		Scan(&gid, &gname, &owner)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	}
	if err != nil {
		return nil, errDB(err)
	}
	if user.Role != "admin" && owner != user.ID {
		return nil, errForbidden()
	}

	mrows, err := s.Pool.Query(ctx,
		"SELECT d.id, d.name, d.status, d.last_seen_at FROM device_group_members m "+
			"JOIN devices d ON d.id = m.device_id WHERE m.group_id = $1 ORDER BY d.name ASC", gid)
	if err != nil {
		return nil, errDB(err)
	}
	type memberRow struct {
		id, name, status string
		lastSeenAt       *time.Time
	}
	var members []memberRow
	for mrows.Next() {
		var m memberRow
		if err := mrows.Scan(&m.id, &m.name, &m.status, &m.lastSeenAt); err != nil {
			mrows.Close()
			return nil, errDB(err)
		}
		members = append(members, m)
	}
	mrows.Close()
	if err := mrows.Err(); err != nil {
		return nil, errDB(err)
	}

	todayWIB := t3TodayWIB()
	curStart := t3Date(todayWIB.Year(), todayWIB.Month(), 1)
	prevYear, prevMonth := todayWIB.Year(), todayWIB.Month()-1
	if prevMonth == 0 {
		prevYear--
		prevMonth = 12
	}
	prevStart := t3Date(prevYear, prevMonth, 1)
	prevEndExcl := prevStart.AddDate(0, 0, int(todayWIB.Day()))
	// Periode terpilih untuk kartu perbandingan + deret MTD: ?month=YYYY-MM, default bulan berjalan MTD.
	var selStart, selEnd, selPrevStart, selPrevEndExcl time.Time
	if chartMonth != nil {
		y, mo := t3MonthParts(chartMonthStr)
		first := curStart
		if t3ValidDate(y, mo, 1) {
			first = t3Date(y, time.Month(mo), 1)
		}
		var nextFirst time.Time
		if mo == 12 {
			nextFirst = t3Date(y+1, 1, 1)
		} else {
			nextFirst = t3Date(y, time.Month(mo+1), 1)
		}
		last := nextFirst.AddDate(0, 0, -1)
		end := last
		if last.After(todayWIB) {
			end = todayWIB
		}
		py, pm := y, mo-1
		if pm == 0 {
			py--
			pm = 12
		}
		pFirst := prevStart
		if t3ValidDate(py, pm, 1) {
			pFirst = t3Date(py, time.Month(pm), 1)
		}
		var pNext time.Time
		if pm == 12 {
			pNext = t3Date(py+1, 1, 1)
		} else {
			pNext = t3Date(py, time.Month(pm+1), 1)
		}
		periodLen := int(end.Sub(first).Hours()/24) + 1
		pEnd := pFirst.AddDate(0, 0, periodLen)
		if pEnd.After(pNext) {
			pEnd = pNext
		}
		selStart, selEnd, selPrevStart, selPrevEndExcl = first, end, pFirst, pEnd
	} else {
		selStart, selEnd, selPrevStart, selPrevEndExcl = curStart, todayWIB, prevStart, prevEndExcl
	}

	var totalPvToday, totalLoadToday, totalHematToday float64
	var totalBattChargeToday, totalBattDischargeToday, totalGridToday float64
	var totalHematMonth float64
	var online, offline int64
	var socW, socSum float64
	perDevice := []any{}
	ids := []string{}
	for _, m := range members {
		ids = append(ids, m.id)
	}

	for _, m := range members {
		if m.status == "online" {
			online++
		} else {
			offline++
		}
		var pv, load, hemat, battCharge, battDischarge, grid float64
		hasToday := false
		err := s.Pool.QueryRow(ctx,
			"SELECT pv_kwh, load_kwh, hemat_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh FROM daily_energy "+
				"WHERE device_id = $1 AND day = (now() + interval '7 hours')::date", m.id).
			Scan(&pv, &load, &hemat, &battCharge, &battDischarge, &grid)
		if err == nil {
			hasToday = true
			totalPvToday += pv
			totalLoadToday += load
			totalHematToday += hemat
			totalBattChargeToday += battCharge
			totalBattDischargeToday += battDischarge
			totalGridToday += grid
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
		_ = hasToday
		var monthHemat, prevMonthHemat float64
		if err := s.Pool.QueryRow(ctx,
			"SELECT COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), "+
				"COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $4 AND day < $5),0) "+
				"FROM daily_energy WHERE device_id = $1 AND day >= $4 AND day <= $3",
			m.id, selStart, selEnd, selPrevStart, selPrevEndExcl).
			Scan(&monthHemat, &prevMonthHemat); err != nil {
			return nil, errDB(err)
		}
		totalHematMonth += monthHemat
		var soc, battW float64
		err = s.Pool.QueryRow(ctx,
			"SELECT COALESCE(soc,0), COALESCE(batt_w,0) FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1", m.id).
			Scan(&soc, &battW)
		if err == pgx.ErrNoRows {
			soc, battW = 0, 0
		} else if err != nil {
			return nil, errDB(err)
		}
		w := battW
		if w < 50.0 {
			w = 50.0
		} // bobot baterai; default 50 agar device tanpa data tetap terhitung
		socSum += soc * w
		socW += w
		perDevice = append(perDevice, Obj{
			"deviceId": m.id, "name": m.name, "status": m.status,
			"today": Obj{
				"pvKwh": round2(pv), "loadKwh": round2(load), "hematKwh": round2(hemat),
				"battChargeKwh": round2(battCharge), "battDischargeKwh": round2(battDischarge),
				"gridImportKwh": round2(grid),
			},
			"monthHematKwh":     round2(monthHemat),
			"prevMonthHematKwh": round2(prevMonthHemat),
			"soc":               round2(soc),
		})
	}

	// deret 7 hari (jumlah semua device)
	series7 := []any{}
	dayStrs := []string{}
	for back := 6; back >= 0; back-- {
		daySQL := fmt.Sprintf("(now() + interval '7 hours')::date - INTERVAL '%d days'", back)
		var pv, hemat, load, battCharge, battDischarge, grid float64
		if len(ids) > 0 {
			if err := s.Pool.QueryRow(ctx,
				"SELECT COALESCE(SUM(pv_kwh),0), COALESCE(SUM(hemat_kwh),0), COALESCE(SUM(load_kwh),0), "+
					"COALESCE(SUM(batt_charge_kwh),0), COALESCE(SUM(batt_discharge_kwh),0), COALESCE(SUM(grid_import_kwh),0) "+
					"FROM daily_energy WHERE day = "+daySQL+" AND device_id = ANY($1)", ids).
				Scan(&pv, &hemat, &load, &battCharge, &battDischarge, &grid); err != nil {
				return nil, errDB(err)
			}
		}
		var day time.Time
		if err := s.Pool.QueryRow(ctx, fmt.Sprintf("SELECT (%s)::date", daySQL)).Scan(&day); err != nil {
			return nil, errDB(err)
		}
		dayStrs = append(dayStrs, t3FormatDate(day))
		series7 = append(series7, Obj{
			"day": t3FormatDate(day), "pvKwh": round2(pv), "hematKwh": round2(hemat), "loadKwh": round2(load),
			"battChargeKwh": round2(battCharge), "battDischargeKwh": round2(battDischarge), "gridImportKwh": round2(grid),
		})
	}

	// Deret per inverter untuk grafik: rentang 7 hari terakhir, atau sebulan penuh bila ?month=YYYY-MM dipilih.
	var rangeStart, rangeEnd time.Time
	var rangeDays []string
	if chartMonth != nil {
		y, mo := t3MonthParts(chartMonthStr)
		first := todayWIB
		if t3ValidDate(y, mo, 1) {
			first = t3Date(y, time.Month(mo), 1)
		}
		var nextFirst time.Time
		if mo == 12 {
			nextFirst = t3Date(y+1, 1, 1)
		} else {
			nextFirst = t3Date(y, time.Month(mo+1), 1)
		}
		last := nextFirst.AddDate(0, 0, -1)
		end := last
		if last.After(todayWIB) {
			end = todayWIB
		}
		rangeStart, rangeEnd = first, end
		rangeDays = []string{}
		for cur := first; !cur.After(end); cur = cur.AddDate(0, 0, 1) {
			rangeDays = append(rangeDays, t3FormatDate(cur))
		}
	} else {
		rangeStart = todayWIB.AddDate(0, 0, -6)
		rangeEnd = todayWIB
		rangeDays = dayStrs
	}
	seriesByDevice := []any{}
	for _, m := range members {
		drows, err := s.Pool.Query(ctx,
			"SELECT day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh "+
				"FROM daily_energy WHERE device_id = $1 "+
				"AND day >= $2 AND day <= $3 ORDER BY day",
			m.id, rangeStart, rangeEnd)
		if err != nil {
			return nil, errDB(err)
		}
		byDay := map[string][6]float64{}
		for drows.Next() {
			var day time.Time
			var v [6]float64
			if err := drows.Scan(&day, &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]); err != nil {
				drows.Close()
				return nil, errDB(err)
			}
			byDay[t3FormatDate(day)] = v
		}
		drows.Close()
		if err := drows.Err(); err != nil {
			return nil, errDB(err)
		}
		days := []any{}
		for _, day := range rangeDays {
			v := byDay[day] // nol bila tak ada
			days = append(days, Obj{
				"day": day, "pvKwh": round2(v[0]), "loadKwh": round2(v[1]),
				"battChargeKwh": round2(v[2]), "battDischargeKwh": round2(v[3]),
				"gridImportKwh": round2(v[4]), "hematKwh": round2(v[5]),
			})
		}
		seriesByDevice = append(seriesByDevice, Obj{"deviceId": m.id, "name": m.name, "days": days})
	}

	// Total bulan berjalan vs bulan lalu (hari selaras) + deret harian bulan berjalan untuk kartu perbandingan.
	var pvMtd, loadMtd, pvPrev, loadPrev, hematPrev, gridMtd, gridPrev float64
	if len(ids) > 0 {
		var hematMtd float64
		if err := s.Pool.QueryRow(ctx,
			"SELECT COALESCE(SUM(pv_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), "+
				"COALESCE(SUM(load_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), "+
				"COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), "+
				"COALESCE(SUM(pv_kwh) FILTER (WHERE day >= $4 AND day < $5),0), "+
				"COALESCE(SUM(load_kwh) FILTER (WHERE day >= $4 AND day < $5),0), "+
				"COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $4 AND day < $5),0), "+
				"COALESCE(SUM(grid_import_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), "+
				"COALESCE(SUM(grid_import_kwh) FILTER (WHERE day >= $4 AND day < $5),0) "+
				"FROM daily_energy WHERE device_id = ANY($1) AND day >= $4 AND day <= $3",
			ids, selStart, selEnd, selPrevStart, selPrevEndExcl).
			Scan(&pvMtd, &loadMtd, &hematMtd, &pvPrev, &loadPrev, &hematPrev, &gridMtd, &gridPrev); err != nil {
			return nil, errDB(err)
		}
		_ = hematMtd
	}
	mtdByDay := map[string][4]float64{}
	if len(ids) > 0 {
		trows, err := s.Pool.Query(ctx,
			"SELECT day, COALESCE(SUM(pv_kwh),0), COALESCE(SUM(load_kwh),0), COALESCE(SUM(hemat_kwh),0), COALESCE(SUM(grid_import_kwh),0) "+
				"FROM daily_energy WHERE device_id = ANY($1) AND day >= $2 AND day <= $3 GROUP BY day ORDER BY day",
			ids, selStart, selEnd)
		if err != nil {
			return nil, errDB(err)
		}
		for trows.Next() {
			var day time.Time
			var v [4]float64
			if err := trows.Scan(&day, &v[0], &v[1], &v[2], &v[3]); err != nil {
				trows.Close()
				return nil, errDB(err)
			}
			mtdByDay[t3FormatDate(day)] = v
		}
		trows.Close()
		if err := trows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	seriesMtd := []any{}
	for cur := selStart; !cur.After(selEnd); cur = cur.AddDate(0, 0, 1) {
		v := mtdByDay[t3FormatDate(cur)]
		seriesMtd = append(seriesMtd, Obj{
			"day": t3FormatDate(cur), "pvKwh": round2(v[0]), "loadKwh": round2(v[1]),
			"hematKwh": round2(v[2]), "gridImportKwh": round2(v[3]),
		})
	}

	var socAvg any
	if socW > 0 {
		socAvg = round2(socSum / socW)
	}
	return resOk(Obj{
		"group": Obj{"id": gid, "name": gname},
		"totals": Obj{
			"pvTodayKwh":            round2(totalPvToday),
			"loadTodayKwh":          round2(totalLoadToday),
			"battChargeTodayKwh":    round2(totalBattChargeToday),
			"battDischargeTodayKwh": round2(totalBattDischargeToday),
			"gridTodayKwh":          round2(totalGridToday),
			"hematTodayKwh":         round2(totalHematToday),
			"hematMonthKwh":         round2(totalHematMonth),
			"pvMonthKwh":            round2(pvMtd),
			"pvPrevMonthKwh":        round2(pvPrev),
			"loadMonthKwh":          round2(loadMtd),
			"loadPrevMonthKwh":      round2(loadPrev),
			"hematPrevMonthKwh":     round2(hematPrev),
			"gridMonthKwh":          round2(gridMtd),
			"gridPrevMonthKwh":      round2(gridPrev),
			"socAvg":                socAvg,
			"online":                online, "offline": offline,
		},
		"devices":        perDevice,
		"series7":        series7,
		"seriesByDevice": seriesByDevice,
		"chartMonth":     chartMonth, // *string: null bila tak dipilih, string bila valid
		"seriesMtd":      seriesMtd,
		"generatedAt":    iso(time.Now().UTC()),
	}), nil
}

// ------------------------------------------------------------------
// C1: penghubungan bot + simulate (uji tanpa jaringan)
// ------------------------------------------------------------------

// GET /api/telegram/link — status + kode aktif
func getTelegramLinkHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	chat, err := botLinkedChat(ctx, s, user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	var linkedAt *time.Time
	if chat != nil {
		var la *time.Time
		err := s.Pool.QueryRow(ctx,
			"SELECT linked_at FROM telegram_links WHERE user_id = $1", user.ID).Scan(&la)
		if err == pgx.ErrNoRows {
			// Rust .fetch_optional().flatten() → None
		} else if err != nil {
			return nil, errDB(err)
		} else {
			linkedAt = la
		}
	}
	var pendingCode *string
	var pendingExpiresAt *time.Time
	{
		var code string
		var exp time.Time
		err := s.Pool.QueryRow(ctx,
			"SELECT code, expires_at FROM telegram_link_codes WHERE user_id = $1 AND used_at IS NULL "+
				"AND expires_at > now() ORDER BY expires_at DESC LIMIT 1", user.ID).
			Scan(&code, &exp)
		if err == nil {
			c := code
			pendingCode = &c
			e2 := exp
			pendingExpiresAt = &e2
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}
	botConfigured := user.BotToken != nil && *user.BotToken != ""
	return resOk(Obj{
		"linked":           chat != nil,
		"chatId":           chat,
		"linkedAt":         t3IsoPtr(linkedAt),
		"pendingCode":      pendingCode,
		"pendingExpiresAt": t3IsoPtr(pendingExpiresAt),
		"botUsernameHint":  "Buka @BotFather-mu, kirim /start PB-KODE ke bot milikmu",
		"botConfigured":    botConfigured,
	}), nil
}

// POST /api/telegram/link — buat kode penghubung baru
func postTelegramLinkHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	code, err := botMakeLinkCode(r.Context(), s, user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"ok": true, "code": code, "validMinutes": 15, "command": fmt.Sprintf("/start %s", code)}), nil
}

// DELETE /api/telegram/link — putuskan koneksi
func deleteTelegramLinkHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	ct, err := s.Pool.Exec(ctx, "DELETE FROM telegram_links WHERE user_id = $1", user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	audit(ctx, s.Pool, AuditEntry{
		UserID: &user.ID, Actor: user.Email, Action: "telegram_unlink",
	})
	return resOk(Obj{"ok": true, "removed": ct.RowsAffected() > 0}), nil
}

// POST /api/telegram/simulate {text} — dry-run handler bot (uji + demo)
func postTelegramSimulateHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	text := jStr(b, "text")
	chat := "SIM-CHAT"
	if p := jStrPtr(b, "chatId"); p != nil {
		chat = *p
	}
	reply, err := botHandleMessage(r.Context(), s, chat, text, &user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"ok": true, "reply": reply}), nil
}

// ------------------------------------------------------------------
// C4: API key & webhook kelola
// ------------------------------------------------------------------

// GET /api/api-keys
func getApiKeysHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	rows, err := s.Pool.Query(r.Context(),
		"SELECT id, name, key_prefix, device_ids, expires_at, revoked_at, last_used_at, created_at "+
			"FROM api_keys WHERE ($1 = 'admin' OR user_id = $2) ORDER BY created_at DESC LIMIT 100",
		user.Role, user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	keys := []any{}
	for rows.Next() {
		var id, name, prefix, deviceIDs string
		var expiresAt, revokedAt, lastUsedAt *time.Time
		var createdAt time.Time
		if err := rows.Scan(&id, &name, &prefix, &deviceIDs, &expiresAt, &revokedAt, &lastUsedAt, &createdAt); err != nil {
			return nil, errDB(err)
		}
		keys = append(keys, Obj{
			"id": id, "name": name, "prefix": prefix, "deviceIds": deviceIDs,
			"expiresAt": t3IsoPtr(expiresAt), "revokedAt": t3IsoPtr(revokedAt),
			"lastUsedAt": t3IsoPtr(lastUsedAt), "createdAt": iso(createdAt),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"keys": keys}), nil
}

// POST /api/api-keys {name, deviceIds?, expiresInDays?} | {action:"revoke", id}
func postApiKeysHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	ctx := r.Context()
	if jStr(b, "action") == "revoke" {
		id := jStr(b, "id")
		ct, err := s.Pool.Exec(ctx,
			"UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND ($2 = 'admin' OR user_id = $3) AND revoked_at IS NULL",
			id, user.Role, user.ID)
		if err != nil {
			return nil, errDB(err)
		}
		if ct.RowsAffected() == 0 {
			return nil, errNotFound()
		}
		audit(ctx, s.Pool, AuditEntry{
			UserID: &user.ID, Actor: user.Email, Action: "api_key_revoke", Target: &id,
		})
		return resOk(Obj{"ok": true}), nil
	}
	name := strings.TrimSpace(jStr(b, "name"))
	if name == "" {
		return nil, errBad("missing_name")
	}
	deviceIDs := t3JoinStrSlice(b, "deviceIds")
	days := jIntDef(b, "expiresInDays", 0)
	var expiresAt any
	var expiresPtr *time.Time
	if days > 0 {
		t := time.Now().UTC().Add(time.Duration(days) * 24 * time.Hour)
		expiresAt = t
		expiresPtr = &t
	}
	// kunci penuh ditampilkan SEKALI: pbk_ + 48 hex
	raw := fmt.Sprintf("pbk_%s", genSessionToken())
	id := genID()
	prefix := []rune(raw)
	prefixStr := raw
	if len(prefix) >= 12 {
		prefixStr = string(prefix[:12])
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO api_keys (id, user_id, name, key_hash, key_prefix, device_ids, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
		id, user.ID, name, sha256Hex(raw), prefixStr, deviceIDs, expiresAt); err != nil {
		return nil, errDB(err)
	}
	audit(ctx, s.Pool, AuditEntry{
		UserID: &user.ID, Actor: user.Email, Action: "api_key_create", Target: &name,
	})
	return resOk(Obj{
		"ok": true, "id": id, "name": name,
		"key":       raw, // HANYA SEKALI INI — server menyimpan hash saja
		"expiresAt": t3IsoPtr(expiresPtr),
	}), nil
}

// GET /api/webhooks
func getWebhooksHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	rows, err := s.Pool.Query(ctx,
		"SELECT id, url, events, active, created_at FROM webhook_endpoints "+
			"WHERE ($1 = 'admin' OR user_id = $2) ORDER BY created_at DESC LIMIT 100",
		user.Role, user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	webhooks := []any{}
	for rows.Next() {
		var id, url, events string
		var active bool
		var createdAt time.Time
		if err := rows.Scan(&id, &url, &events, &active, &createdAt); err != nil {
			rows.Close()
			return nil, errDB(err)
		}
		webhooks = append(webhooks, Obj{
			"id": id, "url": url, "events": events, "active": active, "createdAt": iso(createdAt),
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	// log pengiriman (opsional filter endpointId)
	drows, err := s.Pool.Query(ctx,
		"SELECT d.id, d.endpoint_id, d.event, d.status, d.attempts, d.last_code, d.created_at "+
			"FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id "+
			"WHERE ($1 = 'admin' OR e.user_id = $2) AND ($3 = '' OR d.endpoint_id = $3) "+
			"ORDER BY d.created_at DESC LIMIT 100",
		user.Role, user.ID, r.URL.Query().Get("endpointId"))
	if err != nil {
		return nil, errDB(err)
	}
	defer drows.Close()
	deliveries := []any{}
	for drows.Next() {
		var id, endpointID, event, status string
		var attempts int32
		var lastCode *int32
		var createdAt time.Time
		if err := drows.Scan(&id, &endpointID, &event, &status, &attempts, &lastCode, &createdAt); err != nil {
			return nil, errDB(err)
		}
		deliveries = append(deliveries, Obj{
			"id": id, "endpointId": endpointID, "event": event, "status": status,
			"attempts": attempts, "lastCode": lastCode, "createdAt": iso(createdAt),
		})
	}
	if err := drows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{
		"webhooks":        webhooks,
		"deliveries":      deliveries,
		"supportedEvents": []string{"device_offline", "subscription_expired", "daily_goal"},
	}), nil
}

// POST /api/webhooks {url, events?, secret?} | {action:"delete"|"toggle", id}
func postWebhooksHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	ctx := r.Context()
	action := t3Action(b, "create")
	if action == "delete" || action == "toggle" {
		id := jStr(b, "id")
		var ct pgconn.CommandTag
		var err error
		if action == "delete" {
			ct, err = s.Pool.Exec(ctx,
				"DELETE FROM webhook_endpoints WHERE id = $1 AND ($2 = 'admin' OR user_id = $3)",
				id, user.Role, user.ID)
		} else {
			ct, err = s.Pool.Exec(ctx,
				"UPDATE webhook_endpoints SET active = NOT active WHERE id = $1 AND ($2 = 'admin' OR user_id = $3)",
				id, user.Role, user.ID)
		}
		if err != nil {
			return nil, errDB(err)
		}
		if ct.RowsAffected() == 0 {
			return nil, errNotFound()
		}
		return resOk(Obj{"ok": true}), nil
	}
	url := strings.TrimSpace(jStr(b, "url"))
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		return nil, errBad("invalid_url")
	}
	events := t3JoinStrSlice(b, "events")
	if events == "" {
		events = "device_offline,subscription_expired,daily_goal"
	}
	secret := jStr(b, "secret")
	if secret == "" {
		secret = fmt.Sprintf("whsec_%s", t3TokenHex(32))
	}
	id := genID()
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO webhook_endpoints (id, user_id, url, secret, events) VALUES ($1,$2,$3,$4,$5)",
		id, user.ID, url, secret, events); err != nil {
		return nil, errDB(err)
	}
	eventsVal := events
	audit(ctx, s.Pool, AuditEntry{
		UserID: &user.ID, Actor: user.Email, Action: "webhook_create",
		Target: &url, NewVal: &eventsVal,
	})
	return resOk(Obj{
		"ok": true, "id": id, "url": url, "events": events,
		"secret": secret, // ditampilkan sekali — dipakai user untuk memverifikasi tanda tangan
	}), nil
}

// ------------------------------------------------------------------
// /api/v1/* — API publik baca-saja dengan X-API-Key
// ------------------------------------------------------------------

func t3V1Device(s *AppState, ctx context.Context, apiCtx *ApiKeyCtx, deviceID string) (*DeviceFull, *ApiError) {
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if dev == nil {
		return nil, errNotFound()
	}
	if !apiCtx.allowsDevice(dev.OwnerUserID, deviceID) {
		return nil, errForbidden()
	}
	return dev, nil
}

// GET /api/v1/status?deviceId=
func v1StatusHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	apiCtx, e := whAuthenticateAPIKey(ctx, s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.URL.Query().Get("deviceId")
	dev, e := t3V1Device(s, ctx, apiCtx, deviceID)
	if e != nil {
		return nil, e
	}
	var latestAny any
	{
		var ts time.Time
		var pvW, loadW, battW, soc, gridW, tempC float64
		err := s.Pool.QueryRow(ctx,
			"SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings "+
				"WHERE device_id = $1 ORDER BY ts DESC LIMIT 1", deviceID).
			Scan(&ts, &pvW, &loadW, &battW, &soc, &gridW, &tempC)
		if err == nil {
			latestAny = latestJSON(ts, pvW, loadW, battW, round2(soc), gridW, tempC)
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}
	var subAny any
	if dev.Subscription != nil {
		subAny = Obj{
			"plan": dev.Subscription.Plan, "status": dev.Subscription.Status,
			"expiresAt": iso(dev.Subscription.ExpiresAt),
		}
	}
	return resOk(Obj{
		"deviceId": dev.ID, "name": dev.Name, "status": dev.Status,
		"lastSeenAt":   t3IsoPtr(dev.LastSeenAt),
		"latest":       latestAny,
		"subscription": subAny,
	}), nil
}

// GET /api/v1/daily?deviceId=&month=YYYY-MM
func v1DailyHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	apiCtx, e := whAuthenticateAPIKey(ctx, s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.URL.Query().Get("deviceId")
	if _, e := t3V1Device(s, ctx, apiCtx, deviceID); e != nil {
		return nil, e
	}
	month := r.URL.Query().Get("month")
	if month == "" {
		month = currentJakartaMonth(time.Now().UTC())
	}
	y, m := t3MonthParts(month)
	start := t3Date(2026, 1, 1)
	if t3ValidDate(y, m, 1) {
		start = t3Date(y, time.Month(m), 1)
	}
	end := start.AddDate(0, 1, 0)
	rows, err := s.Pool.Query(ctx,
		"SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition FROM daily_energy "+
			"WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC LIMIT 62",
		deviceID, start, end)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	daily := []any{}
	for rows.Next() {
		var day time.Time
		var pvKwh, loadKwh, hematKwh float64
		var weather string
		if err := rows.Scan(&day, &pvKwh, &loadKwh, &hematKwh, &weather); err != nil {
			return nil, errDB(err)
		}
		daily = append(daily, Obj{
			"day": t3FormatDate(day), "pvKwh": round2(pvKwh), "loadKwh": round2(loadKwh),
			"hematKwh": round2(hematKwh), "weather": weather,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"deviceId": deviceID, "month": month, "daily": daily}), nil
}

// GET /api/v1/readings?deviceId=&hours=24&limit=1000
func v1ReadingsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	apiCtx, e := whAuthenticateAPIKey(ctx, s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.URL.Query().Get("deviceId")
	if _, e := t3V1Device(s, ctx, apiCtx, deviceID); e != nil {
		return nil, e
	}
	hours := t3ClampInt64(t3QueryInt64(r, "hours", 24), 1, 24*30)
	limit := t3ClampInt64(t3QueryInt64(r, "limit", 1000), 1, 5000)
	rows, err := s.Pool.Query(ctx,
		"SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings "+
			"WHERE device_id = $1 AND ts >= now() - ($2 || ' hours')::interval "+
			"ORDER BY ts ASC LIMIT $3",
		deviceID, strconv.FormatInt(hours, 10), limit)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	readings := []any{}
	for rows.Next() {
		var ts time.Time
		var pvW, loadW, battW, soc, gridW, tempC float64
		if err := rows.Scan(&ts, &pvW, &loadW, &battW, &soc, &gridW, &tempC); err != nil {
			return nil, errDB(err)
		}
		readings = append(readings, latestJSON(ts, pvW, loadW, battW, round2(soc), gridW, tempC))
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"deviceId": deviceID, "hours": hours, "readings": readings}), nil
}

// ------------------------------------------------------------------
// Pemicu job manual (admin) + echo webhook uji
// ------------------------------------------------------------------

// POST /api/admin/jobs/run {job: smart|gamify|reports|broadcast|webhooks|bot|all}
func adminJobsRunHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	job := jStr(b, "job")
	out, e := t3RunJob(r.Context(), s, job, b)
	if e != nil {
		return nil, e
	}
	audit(r.Context(), s.Pool, AuditEntry{
		Actor: admin.Email, Action: "job_run", Target: &job,
	})
	return resOk(out), nil
}

// t3RunJob — padanan run_job Rust. Job runner lain diasumsikan ada di file modulnya:
//
//	runSmartChecks(ctx, s) (SmartSummary, error)            — smart.go (.Checked, .Attempts, .Delivered)
//	gamifyJob(ctx, s) (any, error)                          — handlers_tahap2.go
//	sendMonthlyReports(ctx, s) (any, error)                 — handlers_tahap2.go
//	processBroadcast(ctx, s, broadcastID string) (any, error) — handlers_tahap2.go
//	runOfflineSweep(ctx, s, deviceIDs []string) error       — jobs.go
//	whProcessPending/processPending(ctx, s) (DeliverSummary, error) — webhook.go (file ini)
//	botPollAll/pollAll(ctx, s) (int, error)                 — bot.go (file ini)
func t3RunJob(ctx context.Context, s *AppState, job string, body Obj) (Obj, *ApiError) {
	smart := func() any {
		sum, err := runSmartChecks(ctx, s)
		if err != nil {
			return Obj{"error": err.Error()}
		}
		return Obj{"checked": sum.Checked, "attempts": len(sum.Attempts), "delivered": sum.Delivered}
	}
	gamify := func() any {
		v, err := gamifyJob(ctx, s)
		if err != nil {
			return Obj{"error": err.Error()}
		}
		return v
	}
	reports := func() any {
		v, err := sendMonthlyReports(ctx, s)
		if err != nil {
			return Obj{"error": err.Error()}
		}
		return v
	}
	broadcast := func() any {
		// proses broadcast queued (maks 3 antrean per pemanggilan)
		queued := []string{}
		rows, err := s.Pool.Query(ctx,
			"SELECT id FROM broadcasts WHERE status = 'queued' ORDER BY created_at ASC LIMIT 3")
		if err == nil {
			for rows.Next() {
				var id string
				if err := rows.Scan(&id); err == nil {
					queued = append(queued, id)
				}
			}
			rows.Close()
		}
		results := []any{}
		for _, id := range queued {
			v, err := processBroadcast(ctx, s, id)
			if err != nil {
				results = append(results, Obj{"id": id, "error": err.Error()})
			} else {
				results = append(results, Obj{"id": id, "result": v})
			}
		}
		return Obj{"processed": len(results), "items": results}
	}
	webhooks := func() any {
		sum, err := whProcessPending(ctx, s)
		if err != nil {
			return Obj{"error": err.Error()}
		}
		return Obj{"tried": sum.Tried, "delivered": sum.Delivered, "failed": sum.Failed}
	}
	botJob := func() any {
		n, err := botPollAll(ctx, s)
		if err != nil {
			return Obj{"error": err.Error()}
		}
		return Obj{"messagesHandled": n}
	}

	switch job {
	case "smart":
		return Obj{"smart": smart()}, nil
	case "gamify":
		return Obj{"gamify": gamify()}, nil
	case "reports":
		return Obj{"reports": reports()}, nil
	case "broadcast":
		return Obj{"broadcast": broadcast()}, nil
	case "webhooks":
		return Obj{"webhooks": webhooks()}, nil
	case "offline":
		ids := t3StrSlice(body, "deviceIds")
		if err := runOfflineSweep(ctx, s, ids); err != nil {
			return Obj{"offline": Obj{"error": err.Error()}}, nil
		}
		return Obj{"offline": Obj{"ok": true, "forced": len(ids)}}, nil
	case "bot":
		return Obj{"bot": botJob()}, nil
	case "all":
		return Obj{
			"smart":     smart(),
			"gamify":    gamify(),
			"reports":   reports(),
			"broadcast": broadcast(),
			"webhooks":  webhooks(),
			"offline":   Obj{"ok": true},
			"bot":       botJob(),
		}, nil
	default:
		return nil, errBad("unknown_job")
	}
}

// POST /api/webhook-echo/{nonce} — PENERIMA UJI webhook: mencatat payload+signature
func webhookEchoPostHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	nonce := r.PathValue("nonce")
	if len(nonce) < 8 {
		return nil, errNotFound()
	}
	sig := r.Header.Get("X-PolarBear-Signature")
	ev := r.Header.Get("X-PolarBear-Event")
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, errDB(err)
	}
	bodyStr := strings.ToValidUTF8(string(data), "�")
	rec := Obj{"event": ev, "signature": sig, "body": bodyStr, "receivedAt": iso(time.Now().UTC())}
	if _, err := s.Pool.Exec(r.Context(),
		"INSERT INTO app_settings (key, value) VALUES ($1,$2) "+
			"ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
		fmt.Sprintf("wh_echo_%s", nonce), whMarshalPayload(rec)); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"ok": true}), nil
}

// GET /api/webhook-echo/{nonce} — lihat apa yang tercatat (hanya pemegang nonce)
func webhookEchoGetHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	nonce := r.PathValue("nonce")
	var v string
	err := s.Pool.QueryRow(r.Context(),
		"SELECT value FROM app_settings WHERE key = $1", fmt.Sprintf("wh_echo_%s", nonce)).Scan(&v)
	if err == pgx.ErrNoRows {
		return resOk(Obj{"empty": true}), nil
	}
	if err != nil {
		return nil, errDB(err)
	}
	var parsed any
	dec := json.NewDecoder(strings.NewReader(v))
	dec.UseNumber()
	if err := dec.Decode(&parsed); err != nil {
		return resOk(Obj{"raw": v}), nil
	}
	return resOk(parsed), nil
}
