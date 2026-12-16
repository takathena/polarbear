// TAHAP 2 (FEATURE-PLAN) — port 1:1 dari routes/x_tahap2.rs:
// B2 Gamifikasi → /api/goals, /api/achievements; A2 Kupon → /api/admin/coupons;
// A3 Broadcast → /api/admin/broadcast; B1 Laporan Bulanan → /api/report, /api/report/send.
package main

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func t2ParseYearMonth(month string) (int, int) {
	y, m := 2026, 1
	if len(month) >= 7 {
		if v, err := strconv.Atoi(month[0:4]); err == nil {
			y = v
		}
		if v, err := strconv.Atoi(month[5:7]); err == nil {
			m = v
		}
	}
	return y, m
}

func t2MonthBounds(month string) (time.Time, time.Time) {
	y, m := t2ParseYearMonth(month)
	start := time.Date(y, time.Month(m), 1, 0, 0, 0, 0, time.UTC)
	var next time.Time
	if m == 12 {
		next = time.Date(y+1, 1, 1, 0, 0, 0, 0, time.UTC)
	} else {
		next = time.Date(y, time.Month(m+1), 1, 0, 0, 0, 0, time.UTC)
	}
	return start, next
}

func t2LastMonthStr() string {
	ds := jakartaDayString(time.Now().UTC())
	y, _ := strconv.Atoi(ds[0:4])
	m, _ := strconv.Atoi(ds[5:7])
	if m == 1 {
		return fmt.Sprintf("%04d-12", y-1)
	}
	return fmt.Sprintf("%04d-%02d", y, m-1)
}

func t2BadgeCatalog() []any {
	out := []any{}
	for _, bl := range badgeLabels {
		out = append(out, Obj{"code": bl[0], "label": bl[1]})
	}
	return out
}

func t2StrAny(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

// ------------------------------------------------------------------
// B2: target & lencana
// ------------------------------------------------------------------

// GET /api/goals?deviceId=&month=
func getGoalsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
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
	var monthPtr *string
	if vals, ok := q["month"]; ok && len(vals) > 0 {
		v := vals[0]
		monthPtr = &v
	}
	snap, err := gamifySnapshot(ctx, s, deviceID, monthPtr)
	if err != nil {
		return nil, errDB(err)
	}
	badges, err := listBadges(ctx, s, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	rate := user.RateRpPerKwh
	if rate <= 0 {
		rate = 1444.7
	}
	return resOk(Obj{
		"device":         Obj{"id": deviceID, "name": vis.Name},
		"goalKwh":        snap.GoalKwh,
		"goalAuto":       snap.GoalAuto,
		"dailyTargetKwh": snap.DailyTarget,
		"monthTotalKwh":  snap.MonthTotal,
		"todayHematKwh":  snap.TodayHemat,
		"streak":         snap.Streak,
		"bestStreak":     snap.BestStreak,
		"totalHematKwh":  snap.TotalHematKwh,
		"totalPvKwh":     snap.TotalPvKwh,
		"totalBattKwh":   snap.TotalBattKwh,
		"offgridDays":    snap.OffgridDays,
		"hematRpTotal":   round2(snap.TotalHematKwh * rate),
		"days":           snap.Days,
		"badges":         badges,
		"badgeCatalog":   t2BadgeCatalog(),
	}), nil
}

// GET /api/goals/year?deviceId=&year=
func getGoalsYearHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}

	todayYear, _ := strconv.Atoi(jakartaDayString(time.Now().UTC())[0:4])
	year := todayYear
	if v, err := strconv.Atoi(q.Get("year")); err == nil {
		year = v
	}
	goalKwh, _, err := effectiveGoal(ctx, s, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	dailyTarget := goalKwh / 30.0

	start := time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC)
	end := time.Date(year+1, 1, 1, 0, 0, 0, 0, time.UTC)
	type t2DayHemat struct {
		day   time.Time
		hemat float64
	}
	var rows []t2DayHemat
	qrows, err := s.Pool.Query(ctx,
		"SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
		deviceID, start, end)
	if err != nil {
		return nil, errDB(err)
	}
	for qrows.Next() {
		var row t2DayHemat
		if err := qrows.Scan(&row.day, &row.hemat); err != nil {
			qrows.Close()
			return nil, errDB(err)
		}
		rows = append(rows, row)
	}
	if err := qrows.Err(); err != nil {
		qrows.Close()
		return nil, errDB(err)
	}
	qrows.Close()

	months := []any{}
	for m := 1; m <= 12; m++ {
		ms, me := t2MonthBounds(fmt.Sprintf("%d-%02d", year, m))
		dim := int(me.Sub(ms).Hours() / 24)
		chars := make([]byte, dim)
		for i := range chars {
			chars[i] = '.'
		}
		total := 0.0
		for _, row := range rows {
			if row.day.Before(ms) || !row.day.Before(me) {
				continue
			}
			total += row.hemat
			idx := int(row.day.Sub(ms).Hours() / 24)
			if idx < len(chars) {
				ratio := 0.0
				if dailyTarget > 0 {
					ratio = row.hemat / dailyTarget
				}
				if ratio >= 1.0 {
					chars[idx] = 'g'
				} else if ratio >= 0.8 {
					chars[idx] = 'y'
				} else {
					chars[idx] = 'm'
				}
			}
		}
		months = append(months, Obj{
			"month":    fmt.Sprintf("%d-%02d", year, m),
			"totalKwh": round2(total),
			"days":     string(chars),
		})
	}

	return resOk(Obj{
		"year":           year,
		"goalKwh":        goalKwh,
		"dailyTargetKwh": round2(dailyTarget),
		"months":         months,
	}), nil
}

// POST /api/goals {deviceId, monthlyKwh} | {deviceId, action:"reset"}
func postGoalsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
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
	if jStr(b, "action") == "reset" {
		if _, err := s.Pool.Exec(ctx, "DELETE FROM device_goals WHERE device_id = $1", deviceID); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"ok": true, "reset": true}), nil
	}
	goal, ok := jFloat(b, "monthlyKwh")
	if !ok {
		return nil, errBad("missing_monthlyKwh")
	}
	if !(goal >= 5.0 && goal <= 10000.0) {
		return nil, errBad("goal_out_of_range")
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO device_goals (device_id, monthly_kwh) VALUES ($1,$2) "+
			"ON CONFLICT (device_id) DO UPDATE SET monthly_kwh = EXCLUDED.monthly_kwh, updated_at = now()",
		deviceID, goal); err != nil {
		return nil, errDB(err)
	}
	devIDCopy, userIDCopy, targetCopy := deviceID, user.ID, vis.Name
	newVal := fmt.Sprintf("%s kWh/bulan", strconv.FormatFloat(goal, 'f', -1, 64))
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: &devIDCopy, UserID: &userIDCopy, Actor: user.Email,
		Action: "goal_set", Target: &targetCopy,
		NewVal: &newVal,
	})
	return resOk(Obj{"ok": true, "monthlyKwh": goal}), nil
}

// GET /api/achievements?deviceId=
func getAchievementsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
	deviceID := r.URL.Query().Get("deviceId")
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
	newBadges, err := checkBadges(ctx, s, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	badges, err := listBadges(ctx, s, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{
		"device":       Obj{"id": deviceID, "name": vis.Name},
		"badges":       badges,
		"new":          newBadges,
		"badgeCatalog": t2BadgeCatalog(),
	}), nil
}

// Dipanggil job harian: cek lencana semua device + Telegram + webhook goal_month.
func gamifyJob(ctx context.Context, s *AppState) (Obj, error) {
	type t2Dev struct {
		id, name string
		owner    *string
	}
	var devices []t2Dev
	qrows, err := s.Pool.Query(ctx,
		"SELECT d.id, d.name, d.owner_user_id FROM devices d WHERE d.owner_user_id IS NOT NULL")
	if err != nil {
		return nil, err
	}
	for qrows.Next() {
		var d t2Dev
		if err := qrows.Scan(&d.id, &d.name, &d.owner); err != nil {
			qrows.Close()
			return nil, err
		}
		devices = append(devices, d)
	}
	if err := qrows.Err(); err != nil {
		qrows.Close()
		return nil, err
	}
	qrows.Close()

	unlocked := 0
	for _, d := range devices {
		newBadges, err := checkBadges(ctx, s, d.id)
		if err != nil {
			return nil, err
		}
		if len(newBadges) == 0 {
			continue
		}
		unlocked += len(newBadges)
		if d.owner != nil {
			hasGoalMonth := false
			for _, nb := range newBadges {
				if obj, ok := nb.(Obj); ok && obj["code"] == "goal_month" {
					hasGoalMonth = true
					break
				}
			}
			if hasGoalMonth {
				webhookEnqueue(ctx, s, *d.owner, whEvDailyGoal, Obj{
					"event":   "daily_goal",
					"time":    iso(time.Now().UTC()),
					"device":  d.id,
					"name":    d.name,
					"message": "Target bulan tercapai",
				})
			}
			if bot, chat, ok := smartTargetChat(ctx, s, *d.owner); ok {
				lines := []string{}
				for _, nb := range newBadges {
					label := ""
					if obj, ok2 := nb.(Obj); ok2 {
						if ls, ok3 := obj["label"].(string); ok3 {
							label = ls
						}
					}
					lines = append(lines, fmt.Sprintf("Lencana baru: '%s'", label))
				}
				text := fmt.Sprintf("[ PolarBear · %s ]\nSelamat! %s\nLanjutkan menjaga streak-mu!",
					d.name, strings.Join(lines, "\n"))
				sendTelegram(ctx, s, bot, chat, text)
			}
		}
	}
	return Obj{"ok": true, "devices": len(devices), "unlocked": unlocked}, nil
}

// (bot_token, chat_id) untuk owner — prioritas telegram_links (C1).
func smartTargetChat(ctx context.Context, s *AppState, userID string) (string, string, bool) {
	var botP, chatP *string
	var enabled bool
	err := s.Pool.QueryRow(ctx,
		"SELECT bot_token, chat_id, telegram_enabled FROM users WHERE id = $1 AND is_active = true", userID).
		Scan(&botP, &chatP, &enabled)
	if err != nil {
		return "", "", false
	}
	_ = enabled
	if botP == nil || *botP == "" {
		return "", "", false
	}
	var linkedP *string
	if err := s.Pool.QueryRow(ctx, "SELECT chat_id FROM telegram_links WHERE user_id = $1", userID).Scan(&linkedP); err != nil {
		linkedP = nil
	}
	chatID := ""
	if linkedP != nil {
		chatID = *linkedP
	} else if chatP != nil {
		chatID = *chatP
	}
	if chatID == "" {
		return "", "", false
	}
	return *botP, chatID, true
}

// ------------------------------------------------------------------
// A2: kupon & promo
// ------------------------------------------------------------------

// GET /api/admin/coupons
func getCouponsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	if _, errA := requireAdmin(s, r); errA != nil {
		return nil, errA
	}
	type t2Coupon struct {
		id, code, kind string
		value          int32
		maxUses        int32
		usedCount      int32
		active         bool
		validUntil     *time.Time
		note           *string
		createdAt      time.Time
	}
	coupons := []any{}
	qrows, err := s.Pool.Query(ctx,
		"SELECT id, code, kind, value, max_uses, used_count, active, valid_until, note, created_at "+
			"FROM coupons ORDER BY created_at DESC LIMIT 200")
	if err != nil {
		return nil, errDB(err)
	}
	for qrows.Next() {
		var c t2Coupon
		if err := qrows.Scan(&c.id, &c.code, &c.kind, &c.value, &c.maxUses, &c.usedCount, &c.active, &c.validUntil, &c.note, &c.createdAt); err != nil {
			qrows.Close()
			return nil, errDB(err)
		}
		var vu any
		if c.validUntil != nil {
			vu = iso(*c.validUntil)
		}
		coupons = append(coupons, Obj{
			"id": c.id, "code": c.code, "kind": c.kind, "value": c.value,
			"maxUses": c.maxUses, "usedCount": c.usedCount, "active": c.active,
			"validUntil": vu, "note": t2StrAny(c.note), "createdAt": iso(c.createdAt),
		})
	}
	if err := qrows.Err(); err != nil {
		qrows.Close()
		return nil, errDB(err)
	}
	qrows.Close()

	redemptions := []any{}
	qrows, err = s.Pool.Query(ctx,
		"SELECT cr.coupon_id, cr.device_id, d.name, cr.days_added, cr.applied_by, cr.applied_at "+
			"FROM coupon_redemptions cr JOIN devices d ON d.id = cr.device_id "+
			"ORDER BY cr.applied_at DESC LIMIT 200")
	if err != nil {
		return nil, errDB(err)
	}
	defer qrows.Close()
	for qrows.Next() {
		var couponID, deviceID, deviceName, appliedBy string
		var daysAdded int32
		var appliedAt time.Time
		if err := qrows.Scan(&couponID, &deviceID, &deviceName, &daysAdded, &appliedBy, &appliedAt); err != nil {
			return nil, errDB(err)
		}
		redemptions = append(redemptions, Obj{
			"couponId": couponID, "deviceId": deviceID, "deviceName": deviceName,
			"daysAdded": daysAdded, "appliedBy": appliedBy, "appliedAt": iso(appliedAt),
		})
	}
	if err := qrows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"coupons": coupons, "redemptions": redemptions}), nil
}

// POST /api/admin/coupons {action: create | disable | apply}
func postCouponsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	admin, errA := requireAdmin(s, r)
	if errA != nil {
		return nil, errA
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	switch jStr(b, "action") {
	case "create":
		kind := jStr(b, "kind")
		value := int32(jIntDef(b, "value", 0))
		if kind != "extra_days" && kind != "percent_discount" {
			return nil, errBad("invalid_kind")
		}
		if value <= 0 || (kind == "percent_discount" && value > 100) {
			return nil, errBad("invalid_value")
		}
		maxUses := int32(jIntDef(b, "maxUses", 0))
		var validUntil *time.Time
		if vs := jStr(b, "validUntil"); vs != "" {
			if t, err := time.Parse(time.RFC3339Nano, vs); err == nil {
				tt := t.UTC()
				validUntil = &tt
			}
		}
		note := jStrPtr(b, "note")
		code := strings.ToUpper(strings.TrimSpace(jStr(b, "code")))
		if code == "" {
			code = "PB" + strings.ToUpper(genSessionToken()[:6])
		}
		var existsID *string
		err := s.Pool.QueryRow(ctx, "SELECT id FROM coupons WHERE code = $1", code).Scan(&existsID)
		if err != nil && err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
		if existsID != nil {
			return nil, newApiError(http.StatusConflict, "code_exists")
		}
		var vuAny any
		if validUntil != nil {
			vuAny = *validUntil
		}
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO coupons (id, code, kind, value, max_uses, valid_until, note, created_by) "+
				"VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
			genID(), code, kind, value, maxUses, vuAny, t2StrAny(note), admin.Email); err != nil {
			return nil, errDB(err)
		}
		{
			targetCopy := code
			newVal := fmt.Sprintf("%s:%d", kind, value)
			audit(ctx, s.Pool, AuditEntry{
				Actor: admin.Email, Action: "coupon_create", Target: &targetCopy, NewVal: &newVal,
			})
		}
		return resOk(Obj{"ok": true, "code": code, "kind": kind, "value": value}), nil

	case "disable":
		id := jStr(b, "id")
		tag, err := s.Pool.Exec(ctx, "UPDATE coupons SET active = false WHERE id = $1", id)
		if err != nil {
			return nil, errDB(err)
		}
		if tag.RowsAffected() == 0 {
			return nil, errNotFound()
		}
		{
			targetCopy := id
			audit(ctx, s.Pool, AuditEntry{
				Actor: admin.Email, Action: "coupon_disable", Target: &targetCopy,
			})
		}
		return resOk(Obj{"ok": true}), nil

	case "apply":
		code := strings.ToUpper(strings.TrimSpace(jStr(b, "code")))
		deviceID := jStr(b, "deviceId")
		var cid, kind string
		var value, maxUses, usedCount int32
		var active bool
		var validUntil *time.Time
		err := s.Pool.QueryRow(ctx,
			"SELECT id, code, kind, value, max_uses, used_count, active, valid_until FROM coupons WHERE code = $1", code).
			Scan(&cid, new(string), &kind, &value, &maxUses, &usedCount, &active, &validUntil)
		if err == pgx.ErrNoRows {
			return nil, errNotFound()
		}
		if err != nil {
			return nil, errDB(err)
		}
		if !active {
			return nil, errBad("coupon_inactive")
		}
		if validUntil != nil && validUntil.Before(time.Now().UTC()) {
			return nil, errBad("coupon_expired")
		}
		if maxUses > 0 && usedCount >= maxUses {
			return nil, errBad("coupon_exhausted")
		}
		device, err := fetchDevice(ctx, s.Pool, deviceID)
		if err != nil {
			return nil, errDB(err)
		}
		if device == nil {
			return nil, errNotFound()
		}
		sub := device.Subscription
		if sub == nil {
			return nil, errBad("no_subscription")
		}
		subExpires := sub.ExpiresAt

		var daysAdded int32
		if kind == "extra_days" {
			base := subExpires
			if now := time.Now().UTC(); now.After(base) {
				base = now
			}
			newExp := base.Add(time.Duration(24*int64(value)) * time.Hour)
			if _, err := s.Pool.Exec(ctx,
				"UPDATE subscriptions SET expires_at = $2, status = 'active', updated_at = now() WHERE device_id = $1",
				deviceID, newExp); err != nil {
				return nil, errDB(err)
			}
			daysAdded = value
		}
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO coupon_redemptions (id, coupon_id, device_id, days_added, applied_by) VALUES ($1,$2,$3,$4,$5)",
			genID(), cid, deviceID, daysAdded, admin.Email); err != nil {
			return nil, errDB(err)
		}
		if _, err := s.Pool.Exec(ctx, "UPDATE coupons SET used_count = used_count + 1 WHERE id = $1", cid); err != nil {
			return nil, errDB(err)
		}

		var detail string
		var newValStr string
		if kind == "extra_days" {
			var newExp time.Time
			if err := s.Pool.QueryRow(ctx, "SELECT expires_at FROM subscriptions WHERE device_id = $1", deviceID).Scan(&newExp); err != nil {
				return nil, errDB(err)
			}
			detail = fmt.Sprintf("Kode %s — tambahan %d hari gratis. Masa aktif baru s.d. %s.",
				code, value, newExp.Format("02 Jan 2006"))
			newValStr = iso(newExp)
		} else {
			detail = fmt.Sprintf("Kode %s — potongan %d%% tercatat (bulan berjalan).", code, value)
			newValStr = fmt.Sprintf("%d%%", value)
		}
		{
			devCopy, targetCopy := deviceID, code
			oldVal := iso(subExpires)
			audit(ctx, s.Pool, AuditEntry{
				DeviceID: &devCopy, UserID: device.OwnerUserID, Actor: admin.Email,
				Action: "coupon_apply", Target: &targetCopy,
				OldVal: &oldVal, NewVal: &newValStr, Detail: &detail,
			})
		}
		notifyDeviceEvent(ctx, s, deviceID, EVInfo, detail)
		return resOk(Obj{
			"ok": true, "code": code, "kind": kind, "daysAdded": daysAdded,
			"message": detail,
		}), nil
	}
	return nil, errBad("unknown_action")
}

// ------------------------------------------------------------------
// A3: broadcast Telegram
// ------------------------------------------------------------------

// GET /api/admin/broadcast atau ?id= untuk detail penerima
func getBroadcastHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	if _, errA := requireAdmin(s, r); errA != nil {
		return nil, errA
	}
	if id := r.URL.Query().Get("id"); id != "" {
		var bid, title, body, target string
		var created time.Time
		err := s.Pool.QueryRow(ctx,
			"SELECT id, title, body, target, created_at FROM broadcasts WHERE id = $1", id).
			Scan(&bid, &title, &body, &target, &created)
		if err == pgx.ErrNoRows {
			return nil, errNotFound()
		}
		if err != nil {
			return nil, errDB(err)
		}
		type t2Recip struct {
			status string
			name   string
			email  string
			detail *string
			sentAt *time.Time
		}
		recips := []t2Recip{}
		qrows, err := s.Pool.Query(ctx,
			"SELECT br.status, COALESCE(u.name, '-'), COALESCE(u.email, '-'), br.detail, br.sent_at "+
				"FROM broadcast_recipients br LEFT JOIN users u ON u.id = br.user_id "+
				"WHERE br.broadcast_id = $1 ORDER BY u.email ASC", bid)
		if err != nil {
			return nil, errDB(err)
		}
		for qrows.Next() {
			var rec t2Recip
			if err := qrows.Scan(&rec.status, &rec.name, &rec.email, &rec.detail, &rec.sentAt); err != nil {
				qrows.Close()
				return nil, errDB(err)
			}
			recips = append(recips, rec)
		}
		if err := qrows.Err(); err != nil {
			qrows.Close()
			return nil, errDB(err)
		}
		qrows.Close()

		sent, failed, skipped := 0, 0, 0
		recipObjs := []any{}
		for _, rec := range recips {
			switch rec.status {
			case "sent":
				sent++
			case "failed":
				failed++
			case "skipped":
				skipped++
			}
			var sentAt any
			if rec.sentAt != nil {
				sentAt = iso(*rec.sentAt)
			}
			recipObjs = append(recipObjs, Obj{
				"status": rec.status, "name": rec.name, "email": rec.email,
				"detail": t2StrAny(rec.detail), "sentAt": sentAt,
			})
		}
		status := "queued"
		if sent+failed+skipped >= len(recips) && len(recips) > 0 {
			status = "done"
		}
		return resOk(Obj{
			"id": bid, "title": title, "body": body, "target": target, "createdAt": iso(created),
			"status":     status,
			"summary":    Obj{"total": len(recips), "sent": sent, "failed": failed, "skipped": skipped},
			"recipients": recipObjs,
		}), nil
	}

	broadcasts := []any{}
	qrows, err := s.Pool.Query(ctx,
		"SELECT b.id, b.title, b.target, b.status, "+
			"COALESCE((SELECT COUNT(1) FROM broadcast_recipients br WHERE br.broadcast_id = b.id AND br.status = 'sent'),0)::text, "+
			"b.created_at "+
			"FROM broadcasts b ORDER BY b.created_at DESC LIMIT 100")
	if err != nil {
		return nil, errDB(err)
	}
	defer qrows.Close()
	for qrows.Next() {
		var id, title, target, status, sent string
		var created time.Time
		if err := qrows.Scan(&id, &title, &target, &status, &sent, &created); err != nil {
			return nil, errDB(err)
		}
		broadcasts = append(broadcasts, Obj{
			"id": id, "title": title, "target": target, "status": status, "sent": sent, "createdAt": iso(created),
		})
	}
	if err := qrows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"broadcasts": broadcasts}), nil
}

// POST /api/admin/broadcast {title, body, target, sendNow}
func postBroadcastHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	admin, errA := requireAdmin(s, r)
	if errA != nil {
		return nil, errA
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	title := strings.TrimSpace(jStr(b, "title"))
	text := strings.TrimSpace(jStr(b, "body"))
	target := "all"
	if tp := jStrPtr(b, "target"); tp != nil {
		target = *tp
	}
	sendNow := true
	if bp := jBoolPtr(b, "sendNow"); bp != nil {
		sendNow = *bp
	}
	if title == "" || text == "" {
		return nil, errBad("missing_fields")
	}
	if target != "all" && target != "active" && target != "expired" {
		return nil, errBad("invalid_target")
	}
	bid := genID()
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO broadcasts (id, title, body, target, created_by) VALUES ($1,$2,$3,$4,$5)",
		bid, title, text, target, admin.Email); err != nil {
		return nil, errDB(err)
	}

	usersSQL := "SELECT id FROM users WHERE is_active = true"
	switch target {
	case "active":
		usersSQL = "SELECT DISTINCT u.id FROM users u JOIN devices d ON d.owner_user_id = u.id " +
			"JOIN subscriptions s ON s.device_id = d.id " +
			"WHERE u.is_active = true AND s.status = 'active' AND s.expires_at > now()"
	case "expired":
		usersSQL = "SELECT DISTINCT u.id FROM users u JOIN devices d ON d.owner_user_id = u.id " +
			"JOIN subscriptions s ON s.device_id = d.id " +
			"WHERE u.is_active = true AND (s.status IN ('expired','revoked') OR s.expires_at <= now())"
	}
	var users []string
	qrows, err := s.Pool.Query(ctx, usersSQL)
	if err != nil {
		return nil, errDB(err)
	}
	for qrows.Next() {
		var uid string
		if err := qrows.Scan(&uid); err != nil {
			qrows.Close()
			return nil, errDB(err)
		}
		users = append(users, uid)
	}
	if err := qrows.Err(); err != nil {
		qrows.Close()
		return nil, errDB(err)
	}
	qrows.Close()

	for _, uid := range users {
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO broadcast_recipients (id, broadcast_id, user_id) VALUES ($1,$2,$3)",
			genID(), bid, uid); err != nil {
			return nil, errDB(err)
		}
	}
	{
		targetCopy, titleCopy := target, title
		detail := fmt.Sprintf("%d penerima", len(users))
		audit(ctx, s.Pool, AuditEntry{
			Actor: admin.Email, Action: "broadcast_create", Target: &targetCopy,
			NewVal: &titleCopy, Detail: &detail,
		})
	}

	if sendNow {
		summary, err := processBroadcast(ctx, s, bid)
		if err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"ok": true, "id": bid, "recipients": len(users), "result": summary}), nil
	}
	return resOk(Obj{"ok": true, "id": bid, "recipients": len(users), "queued": true}), nil
}

// Kirim semua penerima 'pending' pada satu broadcast. Jeda 50 ms per kirim.
func processBroadcast(ctx context.Context, s *AppState, broadcastID string) (Obj, error) {
	var title, body string
	err := s.Pool.QueryRow(ctx, "SELECT title, body FROM broadcasts WHERE id = $1", broadcastID).Scan(&title, &body)
	if err == pgx.ErrNoRows {
		return Obj{"sent": 0, "failed": 0, "skipped": 0}, nil
	}
	if err != nil {
		return nil, err
	}
	type t2Pending struct{ rid, uid string }
	var recips []t2Pending
	qrows, err := s.Pool.Query(ctx,
		"SELECT br.id, br.user_id FROM broadcast_recipients br "+
			"WHERE br.broadcast_id = $1 AND br.status = 'pending' ORDER BY br.id LIMIT 500", broadcastID)
	if err != nil {
		return nil, err
	}
	for qrows.Next() {
		var rec t2Pending
		if err := qrows.Scan(&rec.rid, &rec.uid); err != nil {
			qrows.Close()
			return nil, err
		}
		recips = append(recips, rec)
	}
	if err := qrows.Err(); err != nil {
		qrows.Close()
		return nil, err
	}
	qrows.Close()

	text := fmt.Sprintf("[ PolarBear — Pengumuman ]\n%s\n\n%s", title, body)
	sent, failed, skipped := 0, 0, 0
	for _, rec := range recips {
		bot, chat, ok := smartTargetChat(ctx, s, rec.uid)
		if !ok {
			if _, err := s.Pool.Exec(ctx,
				"UPDATE broadcast_recipients SET status='skipped', detail='telegram belum terhubung' WHERE id = $1", rec.rid); err != nil {
				return nil, err
			}
			skipped++
			continue
		}
		if sendTelegram(ctx, s, bot, chat, text) {
			if _, err := s.Pool.Exec(ctx,
				"UPDATE broadcast_recipients SET status='sent', sent_at=now() WHERE id = $1", rec.rid); err != nil {
				return nil, err
			}
			sent++
		} else {
			if _, err := s.Pool.Exec(ctx,
				"UPDATE broadcast_recipients SET status='failed', detail='API Telegram gagal' WHERE id = $1", rec.rid); err != nil {
				return nil, err
			}
			failed++
		}
		time.Sleep(50 * time.Millisecond)
	}
	_, _ = s.Pool.Exec(ctx, "UPDATE broadcasts SET status = 'done' WHERE id = $1", broadcastID)
	return Obj{"sent": sent, "failed": failed, "skipped": skipped}, nil
}

// ------------------------------------------------------------------
// B1: laporan bulanan
// ------------------------------------------------------------------

func t2UserRate(ctx context.Context, s *AppState, userID string) float64 {
	var rate *float64
	if err := s.Pool.QueryRow(ctx, "SELECT rate_rp_per_kwh FROM users WHERE id = $1", userID).Scan(&rate); err != nil || rate == nil {
		return 0.0
	}
	return *rate
}

func t2MonthLabel(month string) string {
	bulan := [12]string{
		"Januari", "Februari", "Maret", "April", "Mei", "Juni",
		"Juli", "Agustus", "September", "Oktober", "November", "Desember",
	}
	_, m := t2ParseYearMonth(month)
	idx := m - 1
	if idx < 0 {
		idx = 0
	}
	if idx > 11 {
		idx = 11
	}
	yearStr := ""
	if len(month) >= 4 {
		yearStr = month[0:4]
	} else {
		y, _ := t2ParseYearMonth(month)
		yearStr = fmt.Sprintf("%04d", y)
	}
	return fmt.Sprintf("%s %s", bulan[idx], yearStr)
}

func t2PrevMonth(month string) string {
	y, m := t2ParseYearMonth(month)
	if m == 1 {
		return fmt.Sprintf("%04d-12", y-1)
	}
	return fmt.Sprintf("%04d-%02d", y, m-1)
}

// Susun data laporan lengkap satu device untuk satu bulan.
func buildReport(ctx context.Context, s *AppState, deviceID, month string) (Obj, *ApiError) {
	device, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if device == nil {
		return nil, errNotFound()
	}
	start, end := t2MonthBounds(month)
	type t2ReportRow struct {
		day     time.Time
		pv      float64
		load    float64
		hemat   float64
		weather string
		cloud   float64
	}
	var rows []t2ReportRow
	qrows, err := s.Pool.Query(ctx,
		"SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition, cloud_pct FROM daily_energy "+
			"WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC", deviceID, start, end)
	if err != nil {
		return nil, errDB(err)
	}
	for qrows.Next() {
		var row t2ReportRow
		if err := qrows.Scan(&row.day, &row.pv, &row.load, &row.hemat, &row.weather, &row.cloud); err != nil {
			qrows.Close()
			return nil, errDB(err)
		}
		rows = append(rows, row)
	}
	if err := qrows.Err(); err != nil {
		qrows.Close()
		return nil, errDB(err)
	}
	qrows.Close()

	prev := t2PrevMonth(month)
	pStart, pEnd := t2MonthBounds(prev)
	var prevTotals *Obj
	{
		var pPv, pLoad, pHemat float64
		err := s.Pool.QueryRow(ctx,
			"SELECT COALESCE(SUM(pv_kwh),0), COALESCE(SUM(load_kwh),0), COALESCE(SUM(hemat_kwh),0) "+
				"FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3", deviceID, pStart, pEnd).
			Scan(&pPv, &pLoad, &pHemat)
		if err == nil {
			o := Obj{"pv": pPv, "load": pLoad, "hemat": pHemat}
			prevTotals = &o
		}
	}

	var totalPv, totalLoad, totalHemat float64
	for _, row := range rows {
		totalPv += row.pv
		totalLoad += row.load
		totalHemat += row.hemat
	}

	var socAvg *float64
	if err := s.Pool.QueryRow(ctx,
		"SELECT AVG(soc_avg) FROM hourly_energy WHERE device_id = $1 AND hour_ts >= $2 AND hour_ts < $3",
		deviceID, start, end).Scan(&socAvg); err != nil {
		socAvg = nil
	}

	ranked := make([]t2ReportRow, len(rows))
	copy(ranked, rows)
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].hemat > ranked[j].hemat })
	bestObj := func(row t2ReportRow) Obj {
		return Obj{
			"day": row.day.Format("2006-01-02"), "hematKwh": round2(row.hemat),
			"pvKwh": round2(row.pv), "weather": row.weather,
		}
	}
	var bestAny, worstAny any
	if len(ranked) > 0 {
		bestAny = bestObj(ranked[0])
	}
	if len(rows) > 1 && len(ranked) > 0 {
		worstAny = bestObj(ranked[len(ranked)-1])
	}

	rate := 0.0
	if device.OwnerUserID != nil {
		rate = t2UserRate(ctx, s, *device.OwnerUserID)
	}

	var daysLeftVal int64
	hasDaysLeft := false
	if device.Subscription != nil {
		daysLeftVal = int64(math.Ceil(float64(device.Subscription.ExpiresAt.Sub(time.Now().UTC()).Milliseconds()) / 86400_000.0))
		hasDaysLeft = true
	}

	daily := []any{}
	for _, row := range rows {
		daily = append(daily, Obj{
			"day": row.day.Format("2006-01-02"), "pvKwh": round2(row.pv), "loadKwh": round2(row.load),
			"hematKwh": round2(row.hemat), "hematRp": jsRound(row.hemat * rate),
			"weather": row.weather, "cloudPct": row.cloud,
		})
	}

	var socAvgAny any
	if socAvg != nil {
		socAvgAny = round2(*socAvg)
	}
	var prevAny any
	if prevTotals != nil {
		p := *prevTotals
		var pvPctAny, hematPctAny any
		if pv, _ := p["pv"].(float64); pv > 0 {
			pvPctAny = round2((totalPv - pv) / pv * 100.0)
		}
		if ph, _ := p["hemat"].(float64); ph > 0 {
			hematPctAny = round2((totalHemat - ph) / ph * 100.0)
		}
		prevAny = Obj{
			"pvKwh": round2(p["pv"].(float64)), "loadKwh": round2(p["load"].(float64)), "hematKwh": round2(p["hemat"].(float64)),
			"pvPct": pvPctAny, "hematPct": hematPctAny,
		}
	}
	var ownerAny any
	if device.Owner != nil {
		ownerAny = Obj{"name": device.Owner[1], "email": device.Owner[2]}
	}
	var subAny any
	if device.Subscription != nil {
		var daysLeftAny any
		renewSoon := false
		if hasDaysLeft {
			daysLeftAny = daysLeftVal
			renewSoon = daysLeftVal < 14
		}
		subAny = Obj{
			"plan": device.Subscription.Plan, "status": device.Subscription.Status,
			"expiresAt": iso(device.Subscription.ExpiresAt),
			"daysLeft":  daysLeftAny,
			"renewSoon": renewSoon,
		}
	}

	return Obj{
		"month":      month,
		"monthLabel": t2MonthLabel(month),
		"device": Obj{
			"id": device.ID, "name": device.Name,
			"serial": t2StrAny(device.Serial), "location": t2StrAny(device.Location),
		},
		"owner": ownerAny,
		"totals": Obj{
			"pvKwh": round2(totalPv), "loadKwh": round2(totalLoad),
			"hematKwh": round2(totalHemat), "hematRp": jsRound(totalHemat * rate),
			"socAvg": socAvgAny,
			"days":   len(rows),
		},
		"prev":         prevAny,
		"best":         bestAny,
		"worst":        worstAny,
		"subscription": subAny,
		"rate":         rate,
		"daily":        daily,
		"generatedAt":  iso(time.Now().UTC()),
	}, nil
}

// GET /api/report?deviceId=&month=
func getReportHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}
	month := t2LastMonthStr()
	if vals, ok := q["month"]; ok && len(vals) > 0 {
		month = vals[0]
	}
	report, apiErr := buildReport(ctx, s, deviceID, month)
	if apiErr != nil {
		return nil, apiErr
	}
	return resOk(report), nil
}

// POST /api/report/send {deviceId, month}
func postReportSendHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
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
	month := t2LastMonthStr()
	if mp := jStrPtr(b, "month"); mp != nil {
		month = *mp
	}
	report, apiErr := buildReport(ctx, s, deviceID, month)
	if apiErr != nil {
		return nil, apiErr
	}
	delivered := sendReportToOwner(ctx, s, deviceID, month, report)
	status := "failed"
	detail := "telegram gagal"
	if delivered {
		status = "sent"
		detail = "manual"
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO report_logs (id, device_id, month, status, detail) VALUES ($1,$2,$3,$4,$5) "+
			"ON CONFLICT (device_id, month) DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, created_at = now()",
		genID(), deviceID, month, status, detail); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"ok": true, "delivered": delivered, "month": month, "device": vis.Name}), nil
}

func t2ValueStr(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case float64:
		str := strconv.FormatFloat(x, 'f', -1, 64)
		if !strings.ContainsAny(str, ".eE") {
			str += ".0"
		}
		return str
	case int64:
		return strconv.FormatInt(x, 10)
	case int:
		return strconv.Itoa(x)
	case int32:
		return strconv.FormatInt(int64(x), 10)
	case string:
		return x
	}
	return fmt.Sprint(v)
}

func t2PctStr(obj Obj, key string) string {
	if f, ok := jFloat(obj, key); ok {
		return fmt.Sprintf("%+.0f%%", f)
	}
	return "-"
}

// Kirim ringkasan laporan via Telegram pemilik device. true = terkirim.
func sendReportToOwner(ctx context.Context, s *AppState, deviceID, month string, report Obj) bool {
	ownerObj := jObj(report, "owner")
	if ownerObj == nil {
		return false
	}
	if _, ok := ownerObj["email"].(string); !ok {
		return false
	}
	var ownerIDP *string
	if err := s.Pool.QueryRow(ctx, "SELECT owner_user_id FROM devices WHERE id = $1", deviceID).Scan(&ownerIDP); err != nil || ownerIDP == nil {
		return false
	}
	bot, chat, ok := smartTargetChat(ctx, s, *ownerIDP)
	if !ok {
		return false
	}
	tot := jObj(report, "totals")
	deviceObj := jObj(report, "device")
	prevObj := jObj(report, "prev")

	prevPart := ""
	if prevObj != nil {
		prevPart = fmt.Sprintf("vs bulan lalu: PV %s, hemat %s\n",
			t2PctStr(prevObj, "pvPct"), t2PctStr(prevObj, "hematPct"))
	}
	subsObj := jObj(report, "subscription")
	subsPart := "tidak aktif"
	if subsObj != nil {
		if jBool(subsObj, "renewSoon") {
			subsPart = fmt.Sprintf("aktif s.d. %s — segera perpanjang ya!", jStr(subsObj, "expiresAt"))
		} else if exp, ok2 := subsObj["expiresAt"].(string); ok2 {
			subsPart = fmt.Sprintf("aktif s.d. %s", exp)
		}
	}
	monthLabel := jStr(report, "monthLabel")
	if monthLabel == "" {
		// Rust: report["monthLabel"].as_str().unwrap_or(month)
		if _, isStr := report["monthLabel"].(string); !isStr {
			monthLabel = month
		}
	}
	text := fmt.Sprintf(
		"[ PolarBear — Laporan Bulanan ]\n%s\n%s\n\nTotal PV: %s kWh\nTotal beban: %s kWh\nTotal hemat: %s kWh (Rp %s)\n%s\nLangganan: %s",
		jStr(deviceObj, "name"),
		monthLabel,
		t2ValueStr(jGet(tot, "pvKwh")), t2ValueStr(jGet(tot, "loadKwh")),
		t2ValueStr(jGet(tot, "hematKwh")), t2ValueStr(jGet(tot, "hematRp")),
		prevPart,
		subsPart,
	)
	return sendTelegram(ctx, s, bot, chat, text)
}

// Job tanggal-1 08:05 WIB (atau pemicu manual admin): laporan semua device.
func sendMonthlyReports(ctx context.Context, s *AppState) (Obj, error) {
	month := t2LastMonthStr()
	var devices []string
	qrows, err := s.Pool.Query(ctx,
		"SELECT DISTINCT de.device_id FROM daily_energy de "+
			"JOIN devices d ON d.id = de.device_id "+
			"WHERE d.owner_user_id IS NOT NULL AND to_char(de.day,'YYYY-MM') = $1", month)
	if err != nil {
		return nil, err
	}
	for qrows.Next() {
		var id string
		if err := qrows.Scan(&id); err != nil {
			qrows.Close()
			return nil, err
		}
		devices = append(devices, id)
	}
	if err := qrows.Err(); err != nil {
		qrows.Close()
		return nil, err
	}
	qrows.Close()

	sent, failed, skipped := 0, 0, 0
	for _, deviceID := range devices {
		var statusP *string
		err := s.Pool.QueryRow(ctx, "SELECT status FROM report_logs WHERE device_id = $1 AND month = $2", deviceID, month).Scan(&statusP)
		if err != nil && err != pgx.ErrNoRows {
			return nil, err
		}
		if statusP != nil && *statusP == "sent" {
			skipped++
			continue
		}
		report, apiErr := buildReport(ctx, s, deviceID, month)
		if apiErr != nil {
			failed++
			continue
		}
		delivered := sendReportToOwner(ctx, s, deviceID, month, report)
		status := "sent"
		if delivered {
			sent++
		} else {
			failed++
			status = "failed"
		}
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO report_logs (id, device_id, month, status, detail) VALUES ($1,$2,$3,$4,$5) "+
				"ON CONFLICT (device_id, month) DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, created_at = now()",
			genID(), deviceID, month, status, "job tanggal-1"); err != nil {
			return nil, err
		}
	}
	return Obj{"ok": true, "month": month, "devices": len(devices), "sent": sent, "failed": failed, "skipped": skipped}, nil
}
