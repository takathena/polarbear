// Auth & sesi — port dari auth.rs.
// - Sesi cookie httpOnly + tabel sessions, 7 hari sliding
// - Lockout login 5 gagal/5 menit per (email+IP) → lock 15 menit
// - Audit insert-only
// - Scoping device: client hanya device miliknya (expired tetap terlihat)
package main

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const sessionCookie = "pb_session"
const sessionDays = 7

const (
	lockWindowMs = 5 * 60_000
	lockMaxFails = 5
	lockMs       = 15 * 60_000
)

type AuthUser struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Email           string  `json:"email"`
	Role            string  `json:"role"`
	RateRpPerKwh    float64 `json:"rateRpPerKwh"`
	Locale          string  `json:"locale"`
	BotToken        *string `json:"botToken"`
	ChatID          *string `json:"chatId"`
	TelegramEnabled bool    `json:"telegramEnabled"`
	TelegramEvents  string  `json:"telegramEvents"`
	// true = sesi ini adalah "mode bantuan" oleh admin (read-only untuk user target)
	Impersonated bool `json:"impersonated"`
	// internal: token sesi asal (tidak diserialisasi)
	sessionID string
}

// ---------------- lockout ----------------

func lockKey(email, ip string) string {
	return fmt.Sprintf("%s|%s", strings.ToLower(email), ip)
}

func (s *AppState) checkLocked(email, ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e, ok := s.LoginFails[lockKey(email, ip)]; ok {
		return e.LockedUntilMs > nowMs()
	}
	return false
}

func (s *AppState) recordFail(email, ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := lockKey(email, ip)
	now := nowMs()
	e, ok := s.LoginFails[k]
	if !ok {
		e = &LockEntry{FirstMs: now}
		s.LoginFails[k] = e
	}
	if now-e.FirstMs > lockWindowMs {
		e.Count = 1
		e.FirstMs = now
		e.LockedUntilMs = 0
	} else {
		e.Count++
		if e.Count >= lockMaxFails {
			e.LockedUntilMs = now + lockMs
		}
	}
}

func (s *AppState) clearFails(email, ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.LoginFails, lockKey(email, ip))
}

// ---------------- cookie helpers ----------------

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		if ip := strings.TrimSpace(parts[0]); ip != "" {
			return ip
		}
	}
	return "local"
}

func sessionCookieValue(token string, secure bool) string {
	maxAge := sessionDays * 86400
	v := fmt.Sprintf("%s=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d", sessionCookie, token, maxAge)
	if secure {
		v += "; Secure"
	}
	return v
}

func clearCookieValue() string {
	return fmt.Sprintf("%s=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0", sessionCookie)
}

func extractSessionToken(r *http.Request) string {
	raw := r.Header.Get("Cookie")
	for _, part := range strings.Split(raw, ";") {
		p := strings.TrimSpace(part)
		if strings.HasPrefix(p, sessionCookie+"=") {
			return strings.TrimSpace(strings.TrimPrefix(p, sessionCookie+"="))
		}
	}
	return ""
}

// ---------------- sessions ----------------

func createSession(ctx context.Context, pool *pgxpool.Pool, userID string) (string, error) {
	token := genSessionToken()
	expiresAt := time.Now().UTC().Add(sessionDays * 24 * time.Hour)
	_, err := pool.Exec(ctx, "INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)", token, userID, expiresAt)
	return token, err
}

func getAuth(s *AppState, r *http.Request) *AuthUser {
	token := extractSessionToken(r)
	if token == "" {
		return nil
	}
	var uid, name, email, role, locale, tgEvents, sid string
	var isActive, tgEnabled bool
	var rate float64
	var bot, chat, impBy *string
	var expiresAt time.Time
	err := s.Pool.QueryRow(r.Context(),
		`SELECT u.id, u.name, u.email, u.is_active, u.role, u.locale, u.rate_rp_per_kwh,
		        u.bot_token, u.chat_id, u.telegram_enabled, u.telegram_events,
		        s.expires_at, s.id, s.impersonated_by
		 FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1`, token).
		Scan(&uid, &name, &email, &isActive, &role, &locale, &rate, &bot, &chat, &tgEnabled, &tgEvents, &expiresAt, &sid, &impBy)
	if err != nil {
		return nil
	}
	now := time.Now().UTC()
	if !isActive || expiresAt.Before(now) {
		_, _ = s.Pool.Exec(r.Context(), "DELETE FROM sessions WHERE id = $1", token)
		return nil
	}
	// Sliding window: perpanjang bila lebih dari setengah masa berlaku terpakai
	remaining := expiresAt.Sub(now).Milliseconds()
	if remaining < sessionDays*86400_000/2 {
		_, _ = s.Pool.Exec(r.Context(),
			"UPDATE sessions SET expires_at = $2, last_seen_at = now() WHERE id = $1",
			sid, now.Add(sessionDays*24*time.Hour))
	}
	roleOut := "client"
	if role == "admin" {
		roleOut = "admin"
	}
	localeOut := "id"
	if locale == "en" {
		localeOut = "en"
	}
	return &AuthUser{
		ID: uid, Name: name, Email: email, Role: roleOut,
		RateRpPerKwh: rate, Locale: localeOut,
		BotToken: bot, ChatID: chat, TelegramEnabled: tgEnabled, TelegramEvents: tgEvents,
		Impersonated: impBy != nil,
		sessionID:    sid,
	}
}

func requireAuth(s *AppState, r *http.Request) (*AuthUser, *ApiError) {
	if u := getAuth(s, r); u != nil {
		return u, nil
	}
	return nil, errUnauthorized()
}

func requireAdmin(s *AppState, r *http.Request) (*AuthUser, *ApiError) {
	u, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	if u.Role != "admin" {
		return nil, errForbidden()
	}
	return u, nil
}

// / requireAuth + tolak sesi impersonasi (mode bantuan bersifat read-only).
func requireAuthWritable(s *AppState, r *http.Request) (*AuthUser, *ApiError) {
	u, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	if u.Impersonated {
		return nil, newApiError(http.StatusForbidden, "impersonation_read_only")
	}
	return u, nil
}

// ---------------- audit (insert-only) ----------------

type AuditEntry struct {
	DeviceID *string
	UserID   *string
	Actor    string
	Action   string
	Target   *string
	OldVal   *string
	NewVal   *string
	Status   *string
	Detail   *string
}

func strPtrOrNilExec(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func audit(ctx context.Context, pool *pgxpool.Pool, e AuditEntry) {
	status := "ok"
	if e.Status != nil {
		status = *e.Status
	}
	_, err := pool.Exec(ctx,
		"INSERT INTO audits (id, device_id, user_id, actor, action, target, old_val, new_val, status, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
		genID(), strPtrOrNilExec(e.DeviceID), strPtrOrNilExec(e.UserID), e.Actor, e.Action,
		strPtrOrNilExec(e.Target), strPtrOrNilExec(e.OldVal), strPtrOrNilExec(e.NewVal), status, strPtrOrNilExec(e.Detail))
	if err != nil {
		// log tanpa membuat dependensi baru
		println_("audit failed: " + err.Error())
	}
}

func println_(s string) { fmt.Println(s) }

// ---------------- scoping device ----------------

type SubRow struct {
	Plan      string
	Status    string
	StartsAt  time.Time
	ExpiresAt time.Time
	PriceRp   float64
}

type DeviceFull struct {
	ID           string
	Name         string
	Serial       *string
	ProfileKey   string
	Location     *string
	Lat          *float64
	Lon          *float64
	LocKey       *string
	ImageURL     *string
	OwnerUserID  *string
	Status       string
	LastSeenAt   *time.Time
	CreatedAt    time.Time
	Owner        *[3]string // id, name, email
	Subscription *SubRow
}

const deviceSelect = `SELECT
     d.id, d.name, d.serial, d.profile_key,
     d.location, d.lat, d.lon, d.loc_key, d.image_url,
     d.owner_user_id, d.status, d.last_seen_at,
     d.created_at,
     o.id, o.name, o.email,
     s.id, s.plan, s.status, s.starts_at,
     s.expires_at, s.price_rp
   FROM devices d
   LEFT JOIN users o ON o.id = d.owner_user_id
   LEFT JOIN subscriptions s ON s.device_id = d.id `

func scanDeviceFull(row pgx.Row) (*DeviceFull, error) {
	var d DeviceFull
	var oID, oName, oEmail *string
	var sID, sPlan, sStatus *string
	var sStarts, sExpires *time.Time
	var sPrice *float64
	err := row.Scan(
		&d.ID, &d.Name, &d.Serial, &d.ProfileKey,
		&d.Location, &d.Lat, &d.Lon, &d.LocKey, &d.ImageURL,
		&d.OwnerUserID, &d.Status, &d.LastSeenAt,
		&d.CreatedAt,
		&oID, &oName, &oEmail,
		&sID, &sPlan, &sStatus, &sStarts,
		&sExpires, &sPrice,
	)
	if err != nil {
		return nil, err
	}
	if oID != nil && oName != nil && oEmail != nil {
		d.Owner = &[3]string{*oID, *oName, *oEmail}
	}
	if sID != nil && sStatus != nil && sStarts != nil && sExpires != nil && sPlan != nil && sPrice != nil {
		d.Subscription = &SubRow{Plan: *sPlan, Status: *sStatus, StartsAt: *sStarts, ExpiresAt: *sExpires, PriceRp: *sPrice}
	}
	return &d, nil
}

func fetchDevice(ctx context.Context, pool *pgxpool.Pool, deviceID string) (*DeviceFull, error) {
	row := pool.QueryRow(ctx, deviceSelect+" WHERE d.id = $1", deviceID)
	d, err := scanDeviceFull(row)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	return d, err
}

// / Gerbang scoping satu-satunya untuk endpoint device-scoped.
// / Admin: semua. Client: hanya miliknya (termasuk yang expired, P1-10).
func deviceVisibleTo(user *AuthUser, device *DeviceFull) *DeviceFull {
	if device == nil {
		return nil
	}
	if user.Role == "admin" {
		return device
	}
	if device.OwnerUserID == nil || *device.OwnerUserID != user.ID {
		return nil
	}
	return device
}

func subJSON(d *DeviceFull) any {
	if d.Subscription != nil {
		s := d.Subscription
		return Obj{
			"plan": s.Plan, "status": s.Status,
			"startsAt": iso(s.StartsAt), "expiresAt": iso(s.ExpiresAt),
			"priceRp": s.PriceRp,
		}
	}
	return nil
}

func latestJSON(ts time.Time, pvW, loadW, battW, soc, gridW, tempC float64) Obj {
	return Obj{
		"ts": iso(ts), "pvW": pvW, "loadW": loadW, "battW": battW,
		"soc": soc, "gridW": gridW, "tempC": tempC,
	}
}

// / Helper kecil: ambil kredensial user (id, password_hash, role, is_active, name).
func userCredentials(ctx context.Context, pool *pgxpool.Pool, email string) (id, hash, role, name string, isActive bool, found bool) {
	err := pool.QueryRow(ctx,
		"SELECT id, password_hash, role, is_active, name FROM users WHERE email = $1", email).
		Scan(&id, &hash, &role, &isActive, &name)
	if err != nil {
		return "", "", "", "", false, false
	}
	return id, hash, role, name, isActive, true
}

func verifyPw(pw, stored string) bool { return verifyPassword(pw, stored) }
