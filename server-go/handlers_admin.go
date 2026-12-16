// Admin — port dari routes/admin.rs: GET/POST /api/admin + GET /api/admin/profiles.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------------- helper adm_ ----------------

func admStrPtr(s string) *string { return &s }

func admFloatAny(p *float64) any {
	if p == nil {
		return nil
	}
	return *p
}

// Display f64 gaya Rust {} (tanpa ".0" untuk bilangan bulat).
func admFmtF64(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// Debug f64 gaya Rust {:?} (bilangan bulat tetap "1.0").
func admFmtF64Debug(f float64) string {
	s := admFmtF64(f)
	if !strings.ContainsAny(s, ".e") {
		s += ".0"
	}
	return s
}

func admDbgOptStr(p *string) string {
	if p == nil {
		return "None"
	}
	return fmt.Sprintf("Some(%q)", *p)
}

func admDbgOptF64(p *float64) string {
	if p == nil {
		return "None"
	}
	return "Some(" + admFmtF64Debug(*p) + ")"
}

func admCount(ctx context.Context, s *AppState, sql string) (int64, error) {
	var n int64
	err := s.Pool.QueryRow(ctx, sql).Scan(&n)
	return n, err
}

// admQueryStrPtr: scalar nullable + fetch_optional (tak ada baris → nil, nil).
func admQueryStrPtr(ctx context.Context, s *AppState, query string, args ...any) (*string, error) {
	var v *string
	err := s.Pool.QueryRow(ctx, query, args...).Scan(&v)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return v, nil
}

// admAudit: semua audit di file ini actor="admin".
func admAudit(ctx context.Context, s *AppState, auditUserID string, deviceID *string, action string, target, oldVal, newVal, status, detail *string) {
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: deviceID, UserID: &auditUserID, Actor: "admin", Action: action,
		Target: target, OldVal: oldVal, NewVal: newVal, Status: status, Detail: detail,
	})
}

func admAlert(ctx context.Context, s *AppState, deviceID, typ, sev, msg string) {
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,$3,$4,$5)",
		genID(), deviceID, typ, sev, msg)
}

func admDeviceJSON(d *DeviceFull) any {
	if d == nil {
		return nil
	}
	var owner any
	if d.Owner != nil {
		o := d.Owner
		owner = Obj{"id": o[0], "name": o[1], "email": o[2]}
	}
	var lastSeen any
	if d.LastSeenAt != nil {
		lastSeen = iso(*d.LastSeenAt)
	}
	return Obj{
		"id": d.ID, "name": d.Name, "serial": d.Serial, "profileKey": d.ProfileKey,
		"location": d.Location, "lat": d.Lat, "lon": d.Lon, "imageUrl": d.ImageURL,
		"status":       d.Status,
		"lastSeenAt":   lastSeen,
		"createdAt":    iso(d.CreatedAt),
		"owner":        owner,
		"subscription": subJSON(d),
	}
}

func admPlanInfo(ctx context.Context, s *AppState, key string) (int64, float64, bool) {
	var days int64
	var price float64
	err := s.Pool.QueryRow(ctx,
		"SELECT days::bigint, price_rp FROM plans WHERE key = $1 AND active = true", key).
		Scan(&days, &price)
	if err != nil {
		return 0, 0, false
	}
	return days, price, true
}

func admCleanMethod(v any) string {
	str, ok := v.(string)
	if !ok {
		return "transfer"
	}
	t := strings.TrimSpace(str)
	switch t {
	case "qris", "tunai", "lainnya":
		return t
	}
	return "transfer"
}

func admParsePaidAt(b Obj) *time.Time {
	sp := jStrPtr(b, "paidAt")
	if sp == nil {
		return nil
	}
	str := strings.TrimSpace(*sp)
	if str == "" {
		return nil
	}
	if t, err := time.Parse(time.RFC3339, str); err == nil {
		u := t.UTC()
		return &u
	}
	if d, err := time.Parse("2006-01-02", str); err == nil {
		t := time.Date(d.Year(), d.Month(), d.Day(), 12, 0, 0, 0, time.UTC)
		return &t
	}
	return nil
}

func admRecordPayment(ctx context.Context, s *AppState, deviceID, plan string, amount float64, method string, note *string, recordedBy string, paidAt *time.Time) error {
	if amount <= 0 {
		return nil
	}
	owner, err := admQueryStrPtr(ctx, s, "SELECT owner_user_id FROM devices WHERE id = $1", deviceID)
	if err != nil {
		return err
	}
	var noteBind any
	if note != nil {
		if t := strings.TrimSpace(*note); t != "" {
			noteBind = t
		}
	}
	var paidBind any
	if paidAt != nil {
		paidBind = *paidAt
	}
	_, err = s.Pool.Exec(ctx,
		"INSERT INTO payments (id, device_id, user_id, plan, amount_rp, method, note, paid_at, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8, now()),$9)",
		genID(), deviceID, strPtrOrNilExec(owner), plan, amount, method, noteBind, paidBind, recordedBy)
	return err
}

// admResolveSubDays: durasi paket (plan_info) atau fallback days>0, default 30.
func admResolveSubDays(ctx context.Context, s *AppState, b Obj, plan *string) (int64, *float64) {
	fallback := int64(30)
	if f, ok := jFloat(b, "days"); ok && f > 0 {
		fallback = int64(f)
	}
	if plan != nil && *plan != "custom" {
		if dd, pp, ok := admPlanInfo(ctx, s, *plan); ok {
			return dd, &pp
		}
	}
	return fallback, nil
}

func admRecordWanted(b Obj) bool {
	if p := jBoolPtr(b, "recordPayment"); p != nil {
		return *p
	}
	return true
}

func admValidProfileKey(key string) bool {
	for _, c := range key {
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			continue
		}
		return false
	}
	return true
}

// ---------------- GET /api/admin ----------------

func getAdminHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	ctx := r.Context()
	q := r.URL.Query()

	if q.Has("audit") {
		limit := atoiDef(q.Get("limit"), 50)
		if limit < 1 {
			limit = 1
		} else if limit > 500 {
			limit = 500
		}
		sqlStr := "SELECT id, device_id, actor, action, target, old_val, new_val, status, detail, ts FROM audits WHERE 1=1"
		var binds []any
		n := 0
		// Penomoran berurutan per bind (Rust menambah n ekstra sesudah actor/action — tidak direplikasi).
		if v := q.Get("deviceId"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND device_id = $%d", n)
			binds = append(binds, v)
		}
		if v := q.Get("actor"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND actor LIKE $%d", n)
			binds = append(binds, "%"+v+"%")
		}
		if v := q.Get("action"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND action = $%d", n)
			binds = append(binds, v)
		}
		if v := q.Get("q"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND (detail ILIKE $%d OR target ILIKE $%d OR new_val ILIKE $%d)", n, n, n)
			binds = append(binds, "%"+v+"%")
		}
		sqlStr += fmt.Sprintf(" ORDER BY ts DESC LIMIT %d", limit)
		rows, err := s.Pool.Query(ctx, sqlStr, binds...)
		if err != nil {
			return nil, errDB(err)
		}
		defer rows.Close()
		out := []any{}
		for rows.Next() {
			var id, actor, action, status string
			var devID, target, oldVal, newVal, detail *string
			var ts time.Time
			if err := rows.Scan(&id, &devID, &actor, &action, &target, &oldVal, &newVal, &status, &detail, &ts); err != nil {
				return nil, errDB(err)
			}
			out = append(out, Obj{
				"id": id, "deviceId": devID, "actor": actor, "action": action, "target": target,
				"oldVal": oldVal, "newVal": newVal, "status": status, "detail": detail, "ts": iso(ts),
			})
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"audit": out}), nil
	}

	users, err := admCount(ctx, s, "SELECT COUNT(1) FROM users WHERE is_active = true")
	if err != nil {
		return nil, errDB(err)
	}
	devices, err := admCount(ctx, s, "SELECT COUNT(1) FROM devices")
	if err != nil {
		return nil, errDB(err)
	}
	activeSubs, err := admCount(ctx, s, "SELECT COUNT(1) FROM subscriptions WHERE status = 'active' AND expires_at > now()")
	if err != nil {
		return nil, errDB(err)
	}
	expiredSubs, err := admCount(ctx, s, "SELECT COUNT(1) FROM subscriptions WHERE status IN ('expired','revoked')")
	if err != nil {
		return nil, errDB(err)
	}

	now := time.Now().UTC()
	in7 := now.Add(time.Duration(24*7) * time.Hour)
	rows, err := s.Pool.Query(ctx,
		"SELECT s.device_id, d.name, s.expires_at FROM subscriptions s JOIN devices d ON d.id = s.device_id WHERE s.status = 'active' AND s.expires_at >= $1 AND s.expires_at <= $2 ORDER BY s.expires_at ASC",
		now, in7)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	expiring := []any{}
	for rows.Next() {
		var devID, devName string
		var expires time.Time
		if err := rows.Scan(&devID, &devName, &expires); err != nil {
			return nil, errDB(err)
		}
		expiring = append(expiring, Obj{
			"deviceId": devID, "deviceName": devName, "expiresAt": iso(expires),
			"daysLeft": int64(math.Ceil(float64(expires.Sub(now).Milliseconds()) / 86400000.0)),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{
		"counts":   Obj{"users": users, "devices": devices, "activeSubs": activeSubs, "expiredSubs": expiredSubs},
		"expiring": expiring,
	}), nil
}

// GET /api/admin/profiles — daftar profil inverter lengkap untuk editor admin.
func getAdminProfilesHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	rows, err := s.Pool.Query(r.Context(),
		"SELECT p.key, p.vendor, p.model, p.protocol, p.baudrate, p.description, p.decoder_json, p.writable_json, p.metrics_json, COUNT(d.id) FROM profiles p LEFT JOIN devices d ON d.profile_key = p.key GROUP BY p.key ORDER BY p.key")
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	out := []any{}
	for rows.Next() {
		var key, vendor, model, protocol, decoder, writable, metrics string
		var baud int32
		var desc *string
		var count int64
		if err := rows.Scan(&key, &vendor, &model, &protocol, &baud, &desc, &decoder, &writable, &metrics, &count); err != nil {
			return nil, errDB(err)
		}
		out = append(out, Obj{
			"key": key, "vendor": vendor, "model": model, "protocol": protocol, "baudrate": baud,
			"description": desc, "decoderJson": decoder, "writableJson": writable, "metricsJson": metrics,
			"deviceCount": count,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"profiles": out}), nil
}

// ---------------- POST /api/admin (dispatch) ----------------

func postAdminHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("invalid_body")
	}
	switch jStr(b, "action") {
	case "onboard":
		return admOnboardHandler(s, r, admin, b)
	case "regenerate-token":
		return admRegenerateTokenHandler(s, r, admin, b)
	case "reveal-token":
		return admRevealTokenHandler(s, r, admin, b)
	case "activate-subscription":
		return admActivateSubscriptionHandler(s, r, admin, b)
	case "update-subscription":
		return admUpdateSubscriptionHandler(s, r, admin, b)
	case "record-payment":
		return admRecordPaymentHandler(s, r, admin, b)
	case "simulate-expire":
		return admSimulateExpireHandler(s, r, admin, b)
	case "restore-subscription":
		return admRestoreSubscriptionHandler(s, r, admin, b)
	case "revoke-subscription":
		return admRevokeSubscriptionHandler(s, r, admin, b)
	case "profile-create":
		return admProfileCreateHandler(s, r, admin, b)
	case "profile-update":
		return admProfileUpdateHandler(s, r, admin, b)
	case "profile-delete":
		return admProfileDeleteHandler(s, r, admin, b)
	case "assign-device":
		return admAssignDeviceHandler(s, r, admin, b)
	case "update-device":
		return admUpdateDeviceHandler(s, r, admin, b)
	case "set-device-location":
		return admSetDeviceLocationHandler(s, r, admin, b)
	case "create-user":
		return admCreateUserHandler(s, r, admin, b)
	case "reset-password":
		return admResetPasswordHandler(s, r, admin, b)
	case "set-user-active":
		return admSetUserActiveHandler(s, r, admin, b)
	case "update-user":
		return admUpdateUserHandler(s, r, admin, b)
	case "update-settings":
		return admUpdateSettingsHandler(s, r, admin, b)
	case "test-admin-telegram":
		return admTestAdminTelegramHandler(s, r, admin, b)
	case "simulate-ingest":
		return admSimulateIngestHandler(s, r, admin, b)
	}
	return nil, errBad("unknown_action")
}

// ---------------- onboarding & token ----------------

func admOnboardHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	name := strings.TrimSpace(jStr(b, "name"))
	var serial *string
	if sp := jStrPtr(b, "serial"); sp != nil {
		if t := strings.TrimSpace(*sp); t != "" {
			serial = &t
		}
	}
	profileKey := jStr(b, "profileKey")
	var location *string
	if sp := jStrPtr(b, "location"); sp != nil && *sp != "" {
		location = sp
	}
	var lat, lon *float64
	if f, ok := jFloat(b, "lat"); ok {
		lat = &f
	}
	if f, ok := jFloat(b, "lon"); ok {
		lon = &f
	}
	var owner *string
	if sp := jStrPtr(b, "ownerUserId"); sp != nil && *sp != "" {
		owner = sp
	}
	if name == "" || profileKey == "" {
		return nil, errBad("missing_fields")
	}
	if serial != nil {
		exists, err := admQueryStrPtr(ctx, s, "SELECT id FROM devices WHERE serial = $1", *serial)
		if err != nil {
			return nil, errDB(err)
		}
		if exists != nil {
			return nil, newApiError(http.StatusConflict, "serial_exists")
		}
	}
	token := genDeviceToken()
	deviceID := genID()
	var lk *string
	if lat != nil && lon != nil {
		k := locKey(*lat, *lon)
		lk = &k
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO devices (id, name, serial, token_hash, token_enc, profile_key, location, lat, lon, loc_key, owner_user_id, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'offline')",
		deviceID, name, strPtrOrNilExec(serial), sha256Hex(token), encryptToken(s.Cfg.AppSecret, token),
		profileKey, strPtrOrNilExec(location), admFloatAny(lat), admFloatAny(lon), strPtrOrNilExec(lk), strPtrOrNilExec(owner)); err != nil {
		return nil, errDB(err)
	}
	if _, err := s.Pool.Exec(ctx, "INSERT INTO device_settings (device_id, values) VALUES ($1, '{}')", deviceID); err != nil {
		return nil, errDB(err)
	}
	admAlert(ctx, s, deviceID, "info", "info",
		fmt.Sprintf("Perangkat \"%s\" dibuat — menunggu provisioning WiFi & aktivasi langganan.", name))
	target := name
	if serial != nil {
		target = fmt.Sprintf("%s (%s)", name, *serial)
	}
	admAudit(ctx, s, admin.ID, &deviceID, "onboard", &target, nil, &profileKey, nil, admStrPtr("token digenerate, tampil 1x"))
	if lk != nil {
		_ = refreshWeather(s, *lk)
	}
	return resOk(Obj{"device": Obj{"id": deviceID, "name": name}, "token": token}), nil
}

func admRegenerateTokenHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	name, err := admQueryStrPtr(ctx, s, "SELECT name FROM devices WHERE id = $1", deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if name == nil {
		return nil, errNotFound()
	}
	token := genDeviceToken()
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET token_hash = $2, token_enc = $3 WHERE id = $1",
		deviceID, sha256Hex(token), encryptToken(s.Cfg.AppSecret, token)); err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, admin.ID, &deviceID, "token_regen", name, nil, nil, nil, admStrPtr("token lama dicabut, token baru tampil 1x"))
	return resOk(Obj{"token": token}), nil
}

func admRevealTokenHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	enc, err := admQueryStrPtr(ctx, s, "SELECT token_enc FROM devices WHERE id = $1", deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if enc == nil {
		return nil, errNotFound()
	}
	token := decryptToken(s.Cfg.AppSecret, *enc)
	if token == "" {
		return nil, newApiError(http.StatusInternalServerError, "decrypt_failed")
	}
	name, err := admQueryStrPtr(ctx, s, "SELECT name FROM devices WHERE id = $1", deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, admin.ID, &deviceID, "token_reveal", name, nil, nil, admStrPtr("ok"), admStrPtr("token ditampilkan ulang oleh admin"))
	return resOk(Obj{"token": token}), nil
}

// ---------------- subscription lifecycle ----------------

func admActivateSubscriptionHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	planPtr := jStrPtr(b, "plan")
	d, planPrice := admResolveSubDays(ctx, s, b, planPtr)
	price := 0.0
	if f, ok := jFloat(b, "priceRp"); ok {
		price = f
	} else if planPrice != nil {
		price = *planPrice
	}
	now := time.Now().UTC()
	// Sisa trial ditambahkan agar tidak hilang saat aktivasi.
	var trialRemaining int64
	var trPtr *int64
	err := s.Pool.QueryRow(ctx,
		"SELECT GREATEST(0, CEIL(EXTRACT(EPOCH FROM (expires_at - now()))/86400))::bigint FROM subscriptions WHERE device_id = $1 AND plan = 'trial' AND status = 'active' AND expires_at > now()",
		deviceID).Scan(&trPtr)
	if err != nil && err != pgx.ErrNoRows {
		return nil, errDB(err)
	}
	if trPtr != nil {
		trialRemaining = *trPtr
	}
	expires := now.Add(time.Duration(24*(d+trialRemaining)) * time.Hour)
	planVal := "custom"
	if planPtr != nil {
		planVal = *planPtr
	}
	var retID, retPlan string
	if err := s.Pool.QueryRow(ctx,
		"INSERT INTO subscriptions (id, device_id, plan, status, starts_at, expires_at, price_rp, updated_at) VALUES ($1,$2,$3,'active',$4,$5,$6,now()) ON CONFLICT (device_id) DO UPDATE SET plan = EXCLUDED.plan, status = 'active', starts_at = EXCLUDED.starts_at, expires_at = EXCLUDED.expires_at, price_rp = EXCLUDED.price_rp, paused_days = 0, updated_at = now() RETURNING id, plan",
		genID(), deviceID, planVal, now, expires, price).Scan(&retID, &retPlan); err != nil {
		return nil, errDB(err)
	}
	method := admCleanMethod(jGet(b, "method"))
	if admRecordWanted(b) {
		if err := admRecordPayment(ctx, s, deviceID, planVal, price, method, jStrPtr(b, "note"), admin.Email, admParsePaidAt(b)); err != nil {
			log.Printf("record payment gagal: %v", err)
		}
	}
	admAlert(ctx, s, deviceID, "info", "info",
		fmt.Sprintf("Langganan diaktifkan (%s, %d hari) — sampai %s.", planVal, d, expires.Format("2006-01-02")))
	newVal := fmt.Sprintf("%d hari", d)
	detail := fmt.Sprintf("harga Rp %d · metode %s", int64(price), method)
	admAudit(ctx, s, admin.ID, &deviceID, "subscription_activate", &planVal, nil, &newVal, nil, &detail)
	sub := Obj{
		"deviceId": deviceID, "plan": planVal, "status": "active",
		"startsAt": iso(now), "expiresAt": iso(expires), "priceRp": price,
	}
	return resOk(Obj{"subscription": sub}), nil
}

func admUpdateSubscriptionHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	planPtr := jStrPtr(b, "plan")
	d, planPrice := admResolveSubDays(ctx, s, b, planPtr)
	var subID string
	var oldExpiry time.Time
	var oldPlan string
	var oldPrice float64
	err := s.Pool.QueryRow(ctx,
		"SELECT id, expires_at, COALESCE(plan,'custom'), price_rp FROM subscriptions WHERE device_id = $1", deviceID).
		Scan(&subID, &oldExpiry, &oldPlan, &oldPrice)
	if err == pgx.ErrNoRows {
		return nil, newApiError(http.StatusNotFound, "no_subscription")
	}
	if err != nil {
		return nil, errDB(err)
	}
	base := time.Now().UTC()
	if oldExpiry.After(base) {
		base = oldExpiry
	}
	newExpiry := base.Add(time.Duration(24*d) * time.Hour)
	planFinal := oldPlan
	if planPtr != nil {
		planFinal = *planPtr
	}
	pricePtr := planPrice
	if f, ok := jFloat(b, "priceRp"); ok {
		pricePtr = &f
	}
	if _, err := s.Pool.Exec(ctx,
		"UPDATE subscriptions SET status = 'active', plan = $3, expires_at = $4, price_rp = COALESCE($5, price_rp), updated_at = now() WHERE id = $2",
		deviceID, subID, planFinal, newExpiry, admFloatAny(pricePtr)); err != nil {
		return nil, errDB(err)
	}
	method := admCleanMethod(jGet(b, "method"))
	if admRecordWanted(b) {
		amt := oldPrice
		if pricePtr != nil {
			amt = *pricePtr
		}
		if err := admRecordPayment(ctx, s, deviceID, planFinal, amt, method, jStrPtr(b, "note"), admin.Email, admParsePaidAt(b)); err != nil {
			log.Printf("record payment gagal: %v", err)
		}
	}
	admAlert(ctx, s, deviceID, "info", "info",
		fmt.Sprintf("Langganan diperpanjang +%d hari — sampai %s.", d, newExpiry.Format("2006-01-02")))
	oldVal := oldExpiry.Format("2006-01-02")
	newVal := newExpiry.Format("2006-01-02")
	detail := fmt.Sprintf("+%d hari · metode %s", d, method)
	admAudit(ctx, s, admin.ID, &deviceID, "subscription_renew", nil, &oldVal, &newVal, nil, &detail)
	return resOk(Obj{"subscription": Obj{
		"deviceId": deviceID, "plan": planFinal, "status": "active", "expiresAt": iso(newExpiry),
	}}), nil
}

func admRecordPaymentHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	amount := jFloatDef(b, "amountRp", 0)
	if amount <= 0 {
		return nil, errBad("bad_amount").with("detail", "nominal harus > 0")
	}
	plan := "custom"
	if p := jStrPtr(b, "plan"); p != nil {
		plan = *p
	}
	method := admCleanMethod(jGet(b, "method"))
	exists, err := admQueryStrPtr(ctx, s, "SELECT id FROM devices WHERE id = $1", deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if exists == nil {
		return nil, errNotFound()
	}
	if err := admRecordPayment(ctx, s, deviceID, plan, amount, method, jStrPtr(b, "note"), admin.Email, admParsePaidAt(b)); err != nil {
		return nil, errDB(err)
	}
	newVal := fmt.Sprintf("Rp %d", int64(amount))
	detail := fmt.Sprintf("metode %s", method)
	admAudit(ctx, s, admin.ID, &deviceID, "payment_record", &plan, nil, &newVal, nil, &detail)
	return resOk(Obj{"ok": true}), nil
}

// admSimulateExpireHandler: TIDAK ada di admin.rs (di sana unknown_action);
// diimplementasikan sesuai daftar API.md — bekukan sisa hari ke paused_days,
// lalu majukan expires_at & status 'expired' agar restore dapat mengembalikannya.
func admSimulateExpireHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	tag, err := s.Pool.Exec(ctx,
		"UPDATE subscriptions SET status = 'expired', paused_days = GREATEST(0, CEIL(EXTRACT(EPOCH FROM (expires_at - now())) / 86400)::int), expires_at = now() - INTERVAL '1 day', updated_at = now() WHERE device_id = $1",
		deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if tag.RowsAffected() == 0 {
		return nil, newApiError(http.StatusNotFound, "no_subscription")
	}
	admAlert(ctx, s, deviceID, "subscription_expired", "warning", "Langganan disimulasikan kedaluwarsa oleh admin (simulate-expire).")
	admAudit(ctx, s, admin.ID, &deviceID, "subscription_simulate_expire", nil, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admRestoreSubscriptionHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	var pausedPtr *int64
	err := s.Pool.QueryRow(ctx, "SELECT paused_days::bigint FROM subscriptions WHERE device_id = $1", deviceID).Scan(&pausedPtr)
	if err != nil && err != pgx.ErrNoRows {
		return nil, errDB(err)
	}
	var paused int64
	if pausedPtr != nil {
		paused = *pausedPtr
	}
	days := int64(30)
	if paused > 0 {
		days = paused
	}
	tag, err := s.Pool.Exec(ctx,
		"UPDATE subscriptions SET status = 'active', expires_at = $2, paused_days = 0, updated_at = now() WHERE device_id = $1",
		deviceID, time.Now().UTC().Add(time.Duration(24*days)*time.Hour))
	if err != nil {
		return nil, errDB(err)
	}
	if tag.RowsAffected() == 0 {
		return nil, newApiError(http.StatusNotFound, "no_subscription")
	}
	admAlert(ctx, s, deviceID, "info", "info",
		fmt.Sprintf("Langganan diaktifkan kembali (+%d hari) — ingest normal, tanpa reboot device.", days))
	admAudit(ctx, s, admin.ID, &deviceID, "subscription_restore", nil, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admRevokeSubscriptionHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	tag, err := s.Pool.Exec(ctx,
		"UPDATE subscriptions SET status = 'revoked', paused_days = GREATEST(0, CEIL(EXTRACT(EPOCH FROM (expires_at - now())) / 86400)::int), updated_at = now() WHERE device_id = $1",
		deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if tag.RowsAffected() == 0 {
		return nil, newApiError(http.StatusNotFound, "no_subscription")
	}
	admAlert(ctx, s, deviceID, "subscription_expired", "warning", "Langganan dicabut oleh admin (revoked).")
	admAudit(ctx, s, admin.ID, &deviceID, "subscription_revoke", nil, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

// ---------------- profil inverter ----------------

func admProfileCreateHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	return admProfileSaveHandler(s, r, admin, b, true)
}

func admProfileUpdateHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	return admProfileSaveHandler(s, r, admin, b, false)
}

func admProfileSaveHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj, isCreate bool) (*Res, *ApiError) {
	ctx := r.Context()
	key := strings.ToLower(strings.TrimSpace(jStr(b, "key")))
	vendor := strings.TrimSpace(jStr(b, "vendor"))
	model := strings.TrimSpace(jStr(b, "model"))
	protocol := "modbus-rtu"
	if p := jStrPtr(b, "protocol"); p != nil {
		protocol = strings.TrimSpace(*p)
	}
	baudrate := jIntDef(b, "baudrate", 9600)
	var description *string
	if sp := jStrPtr(b, "description"); sp != nil {
		if t := strings.TrimSpace(*sp); t != "" {
			description = &t
		}
	}
	decoder := "{\"input\":[],\"holding\":[]}"
	if sp := jStrPtr(b, "decoderJson"); sp != nil {
		decoder = *sp
	}
	writable := "[]"
	if sp := jStrPtr(b, "writableJson"); sp != nil {
		writable = *sp
	}
	metrics := "[]"
	if sp := jStrPtr(b, "metricsJson"); sp != nil {
		metrics = *sp
	}
	if len(key) < 3 || len(key) > 60 || !admValidProfileKey(key) {
		return nil, errBad("invalid_key_format")
	}
	if vendor == "" || model == "" {
		return nil, errBad("vendor_model_required")
	}
	var dec DecoderSpec
	if err := json.Unmarshal([]byte(decoder), &dec); err != nil {
		return nil, errBad("decoder_json_invalid: " + err.Error())
	}
	var wr []WritableSpec
	if err := json.Unmarshal([]byte(writable), &wr); err != nil {
		return nil, errBad("writable_json_invalid: " + err.Error())
	}
	var mv any
	if err := json.Unmarshal([]byte(metrics), &mv); err != nil {
		return nil, errBad("metrics_json_invalid: " + err.Error())
	}
	if _, isArr := mv.([]any); !isArr {
		return nil, errBad("metrics_json_invalid: not_an_array")
	}
	if isCreate {
		var exists bool
		if err := s.Pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM profiles WHERE key = $1)", key).Scan(&exists); err != nil {
			return nil, errDB(err)
		}
		if exists {
			return nil, newApiError(http.StatusConflict, "profile_exists")
		}
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO profiles (key, vendor, model, protocol, baudrate, description, decoder_json, writable_json, metrics_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
			key, vendor, model, protocol, int32(baudrate), strPtrOrNilExec(description), decoder, writable, metrics); err != nil {
			return nil, errDB(err)
		}
	} else {
		tag, err := s.Pool.Exec(ctx,
			"UPDATE profiles SET vendor = $2, model = $3, protocol = $4, baudrate = $5, description = $6, decoder_json = $7, writable_json = $8, metrics_json = $9 WHERE key = $1",
			key, vendor, model, protocol, int32(baudrate), strPtrOrNilExec(description), decoder, writable, metrics)
		if err != nil {
			return nil, errDB(err)
		}
		if tag.RowsAffected() == 0 {
			return nil, errNotFound()
		}
	}
	action := "profile_update"
	if isCreate {
		action = "profile_create"
	}
	admAudit(ctx, s, admin.ID, nil, action, &key, nil, nil, nil, nil)
	return resOk(Obj{"ok": true, "key": key}), nil
}

func admProfileDeleteHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	key := strings.TrimSpace(jStr(b, "key"))
	var usedN int64
	if err := s.Pool.QueryRow(ctx, "SELECT COUNT(*) FROM devices WHERE profile_key = $1", key).Scan(&usedN); err != nil {
		return nil, errDB(err)
	}
	if usedN > 0 {
		return nil, newApiError(http.StatusConflict, fmt.Sprintf("profile_in_use:%d", usedN))
	}
	tag, err := s.Pool.Exec(ctx, "DELETE FROM profiles WHERE key = $1", key)
	if err != nil {
		return nil, errDB(err)
	}
	if tag.RowsAffected() == 0 {
		return nil, errNotFound()
	}
	admAudit(ctx, s, admin.ID, nil, "profile_delete", &key, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

// ---------------- device ----------------

func admAssignDeviceHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	var owner *string
	if sp := jStrPtr(b, "ownerUserId"); sp != nil && *sp != "" {
		owner = sp
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET owner_user_id = $2 WHERE id = $1", deviceID, strPtrOrNilExec(owner)); err != nil {
		return nil, errDB(err)
	}
	var ownerEmail *string
	if owner != nil {
		email, err := admQueryStrPtr(ctx, s, "SELECT email FROM users WHERE id = $1", *owner)
		if err != nil {
			return nil, errDB(err)
		}
		ownerEmail = email
	}
	newVal := "(tanpa pemilik)"
	if ownerEmail != nil {
		newVal = *ownerEmail
	}
	admAudit(ctx, s, admin.ID, &deviceID, "device_assign", nil, nil, &newVal, nil, nil)
	device, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"device": admDeviceJSON(device)}), nil
}

func admUpdateDeviceHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	var name, location *string
	if sp := jStrPtr(b, "name"); sp != nil {
		if t := strings.TrimSpace(*sp); t != "" {
			name = &t
		}
	}
	if sp := jStrPtr(b, "location"); sp != nil {
		if t := strings.TrimSpace(*sp); t != "" {
			location = &t
		}
	}
	var lat, lon *float64
	if f, ok := jFloat(b, "lat"); ok {
		lat = &f
	}
	if f, ok := jFloat(b, "lon"); ok {
		lon = &f
	}
	var lk *string
	if lat != nil && lon != nil {
		k := locKey(*lat, *lon)
		lk = &k
	}
	if _, err := s.Pool.Exec(ctx,
		"UPDATE devices SET name = COALESCE($2, name), location = COALESCE($3, location), lat = COALESCE($4, lat), lon = COALESCE($5, lon), loc_key = CASE WHEN $4 IS NOT NULL AND $5 IS NOT NULL THEN $6 ELSE loc_key END WHERE id = $1",
		deviceID, strPtrOrNilExec(name), strPtrOrNilExec(location), admFloatAny(lat), admFloatAny(lon), strPtrOrNilExec(lk)); err != nil {
		return nil, errDB(err)
	}
	device, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if lk != nil {
		_ = refreshWeather(s, *lk)
	}
	var target *string
	if device != nil {
		target = &device.Name
	}
	newVal := fmt.Sprintf("{\"name\":%s,\"location\":%s,\"lat\":%s,\"lon\":%s}",
		admDbgOptStr(name), admDbgOptStr(location), admDbgOptF64(lat), admDbgOptF64(lon))
	admAudit(ctx, s, admin.ID, &deviceID, "device_update", target, nil, &newVal, nil, nil)
	return resOk(Obj{"device": admDeviceJSON(device)}), nil
}

func admSetDeviceLocationHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	vis := deviceVisibleTo(admin, dev)
	if vis == nil {
		return nil, errNotFound()
	}
	label := jStrPtr(b, "label")
	lat := jFloatDef(b, "lat", 0)
	lon := jFloatDef(b, "lon", 0)
	lk := locKey(lat, lon)
	var locBind any
	if label != nil && *label != "" {
		locBind = *label
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET location = $2, lat = $3, lon = $4, loc_key = $5 WHERE id = $1",
		deviceID, locBind, lat, lon, lk); err != nil {
		return nil, errDB(err)
	}
	ok := refreshWeather(s, lk)
	newVal := fmt.Sprintf("%s (%s,%s)", admDbgOptStr(label), admFmtF64(lat), admFmtF64(lon))
	detail := "fetch cuaca gagal — pakai data lama"
	if ok {
		detail = "cuaca diperbarui"
	}
	target := vis.Name
	admAudit(ctx, s, admin.ID, &deviceID, "device_location", &target, nil, &newVal, nil, &detail)
	device, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"device": admDeviceJSON(device), "weatherUpdated": ok}), nil
}

// ---------------- users ----------------

func admCreateUserHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	name := strings.TrimSpace(jStr(b, "name"))
	email := strings.ToLower(strings.TrimSpace(jStr(b, "email")))
	password := jStr(b, "password")
	roleRaw := "client"
	if p := jStrPtr(b, "role"); p != nil {
		roleRaw = *p
	}
	if name == "" || email == "" || password == "" {
		return nil, errBad("missing_fields")
	}
	if len(password) < 8 {
		return nil, errBad("password_min").with("detail", "minimum 8 karakter (DR-30)")
	}
	exists, err := admQueryStrPtr(ctx, s, "SELECT id FROM users WHERE email = $1", email)
	if err != nil {
		return nil, errDB(err)
	}
	if exists != nil {
		return nil, newApiError(http.StatusConflict, "email_exists")
	}
	uid := genID()
	roleVal := "client"
	if roleRaw == "admin" {
		roleVal = "admin"
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO users (id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,$5)",
		uid, name, email, hashPassword(password), roleVal); err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, uid, nil, "user_create", &email, nil, &roleVal, nil, nil)
	return resOk(Obj{"user": Obj{"id": uid, "name": name, "email": email, "role": roleVal}}), nil
}

func admResetPasswordHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	userID := jStr(b, "userId")
	password := jStr(b, "password")
	if len(password) < 8 {
		return nil, errBad("password_min").with("detail", "minimum 8 karakter (DR-30)")
	}
	email, err := admQueryStrPtr(ctx, s, "SELECT email FROM users WHERE id = $1", userID)
	if err != nil {
		return nil, errDB(err)
	}
	if email == nil {
		return nil, errNotFound()
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE users SET password_hash = $2 WHERE id = $1", userID, hashPassword(password)); err != nil {
		return nil, errDB(err)
	}
	if _, err := s.Pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", userID); err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, userID, nil, "user_reset_password", email, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admSetUserActiveHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	userID := jStr(b, "userId")
	active := jBool(b, "isActive")
	email, err := admQueryStrPtr(ctx, s, "SELECT email FROM users WHERE id = $1", userID)
	if err != nil {
		return nil, errDB(err)
	}
	if email == nil {
		return nil, errNotFound()
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE users SET is_active = $2 WHERE id = $1", userID, active); err != nil {
		return nil, errDB(err)
	}
	if !active {
		if _, err := s.Pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", userID); err != nil {
			return nil, errDB(err)
		}
	}
	action := "user_deactivate"
	if active {
		action = "user_activate"
	}
	admAudit(ctx, s, userID, nil, action, email, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admUpdateUserHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	userID := jStr(b, "userId")
	var rate *float64
	if f, ok := jFloat(b, "rateRpPerKwh"); ok && f > 0 {
		rate = &f
	}
	var locale *string
	if sp := jStrPtr(b, "locale"); sp != nil && (*sp == "id" || *sp == "en") {
		locale = sp
	}
	var beforeRate float64
	var beforeLocale string
	err := s.Pool.QueryRow(ctx, "SELECT rate_rp_per_kwh, locale FROM users WHERE id = $1", userID).
		Scan(&beforeRate, &beforeLocale)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	}
	if err != nil {
		return nil, errDB(err)
	}
	if _, err := s.Pool.Exec(ctx,
		"UPDATE users SET rate_rp_per_kwh = COALESCE($2, rate_rp_per_kwh), locale = COALESCE($3, locale) WHERE id = $1",
		userID, admFloatAny(rate), strPtrOrNilExec(locale)); err != nil {
		return nil, errDB(err)
	}
	var afterRate float64
	var afterLocale, afterEmail, afterRole string
	if err := s.Pool.QueryRow(ctx, "SELECT rate_rp_per_kwh, locale, email, role FROM users WHERE id = $1", userID).
		Scan(&afterRate, &afterLocale, &afterEmail, &afterRole); err != nil {
		return nil, errDB(err)
	}
	oldVal := fmt.Sprintf("{\"rate\":%s,\"locale\":\"%s\"}", admFmtF64(beforeRate), beforeLocale)
	newVal := fmt.Sprintf("{\"rate\":%s,\"locale\":\"%s\"}", admFmtF64(afterRate), afterLocale)
	admAudit(ctx, s, userID, nil, "user_update", &afterEmail, &oldVal, &newVal, nil, nil)
	return resOk(Obj{"user": Obj{
		"id": userID, "name": "", "email": afterEmail, "role": afterRole,
		"rateRpPerKwh": afterRate, "locale": afterLocale,
	}}), nil
}

// ---------------- settings, telegram, simulator ----------------

func admUpdateSettingsHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	if sp := jStrPtr(b, "serverUrl"); sp != nil {
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO app_settings (key, value) VALUES ('server_url', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
			*sp); err != nil {
			return nil, errDB(err)
		}
	}
	if sp := jStrPtr(b, "adminWhatsapp"); sp != nil {
		var sb strings.Builder
		for _, c := range *sp {
			if c >= '0' && c <= '9' {
				sb.WriteRune(c)
			}
		}
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO app_settings (key, value) VALUES ('admin_whatsapp', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
			sb.String()); err != nil {
			return nil, errDB(err)
		}
	}
	if wt, present := b["weatherThresholds"]; present {
		data, err := json.Marshal(wt)
		if err != nil {
			return nil, errDB(err)
		}
		wtStr := string(data)
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO app_settings (key, value) VALUES ('weather_thresholds', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
			wtStr); err != nil {
			return nil, errDB(err)
		}
		admAudit(ctx, s, admin.ID, nil, "settings_weather_thresholds", nil, nil, &wtStr, nil, nil)
	}
	if tg := jObj(b, "adminTelegram"); tg != nil {
		botPtr := jStrPtr(tg, "botToken")
		chatPtr := jStrPtr(tg, "chatId")
		if botPtr != nil && chatPtr != nil {
			bot, chat := *botPtr, *chatPtr
			var botBind, chatBind any
			if bot != "" {
				botBind = bot
			}
			if chat != "" {
				chatBind = chat
			}
			if _, err := s.Pool.Exec(ctx,
				"UPDATE users SET bot_token = $2, chat_id = $3, telegram_enabled = $4 WHERE id = $1",
				admin.ID, botBind, chatBind, bot != "" && chat != ""); err != nil {
				return nil, errDB(err)
			}
			newVal := "(kosong)"
			if chat != "" {
				newVal = chat
			}
			admAudit(ctx, s, admin.ID, nil, "settings_admin_telegram", nil, nil, &newVal, nil, nil)
		}
	}
	return resOk(Obj{"ok": true}), nil
}

func admTestAdminTelegramHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	user := &AuthUser{
		ID: admin.ID, Name: "", Email: admin.Email, Role: "admin",
		RateRpPerKwh: 0, Locale: admin.Locale,
		BotToken: admin.BotToken, ChatID: admin.ChatID,
		TelegramEnabled: true, TelegramEvents: "*", Impersonated: false,
	}
	res := notifyUser(r.Context(), s, user, EVTest, "PolarBear Admin", "pengiriman uji", true)
	return resOk(Obj{"ok": true, "delivered": res.Delivered, "reason": res.Reason}), nil
}

// admSimulateIngestHandler: TIDAK ada di admin.rs (di sana unknown_action);
// memanggil ingest internal (ingestInner) — bukan HTTP ke diri sendiri.
// Token: dari field "token", atau didekripsi dari token_enc deviceId.
// Payload: field "payload" bila objek, selain itu isi body tanpa action/deviceId/token.
func admSimulateIngestHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	token := jStr(b, "token")
	payload := jObj(b, "payload")
	if payload == nil {
		payload = Obj{}
		for k, v := range b {
			if k != "action" && k != "deviceId" && k != "token" {
				payload[k] = v
			}
		}
	}
	if token == "" {
		if deviceID == "" {
			return nil, errBad("missing_deviceId")
		}
		enc, err := admQueryStrPtr(ctx, s, "SELECT token_enc FROM devices WHERE id = $1", deviceID)
		if err != nil {
			return nil, errDB(err)
		}
		if enc == nil {
			return nil, errNotFound()
		}
		token = decryptToken(s.Cfg.AppSecret, *enc)
		if token == "" {
			return nil, newApiError(http.StatusInternalServerError, "decrypt_failed")
		}
	}
	out := ingestInner(s, ctx, token, payload)
	var devPtr *string
	if deviceID != "" {
		devPtr = &deviceID
	}
	admAudit(ctx, s, admin.ID, devPtr, "simulate_ingest", nil, nil, nil, nil, admStrPtr("ingest disimulasikan oleh admin"))
	body := out.Body
	if body == nil {
		body = Obj{}
	}
	status := out.Status
	if status == 0 {
		status = http.StatusOK
	}
	return resJSON(status, body), nil
}
