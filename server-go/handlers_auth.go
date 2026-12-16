// /api/auth/* — login, logout, me (port dari auth_routes.rs).
package main

import (
	"net/http"
	"strings"
)

func authStrPtr(s string) *string { return &s }

func authAuditLogin(s *AppState, r *http.Request, userID *string, email, action string, status *string, detail *string) {
	audit(r.Context(), s.Pool, AuditEntry{
		DeviceID: nil,
		UserID:   userID,
		Actor:    "login:" + email,
		Action:   action,
		Status:   status,
		Detail:   detail,
	})
}

func authUnreadCount(s *AppState, r *http.Request, user *AuthUser) int64 {
	var unread int64
	if user.Role == "admin" {
		_ = s.Pool.QueryRow(r.Context(), "SELECT COUNT(1) FROM alerts WHERE read_at IS NULL").Scan(&unread)
	} else {
		_ = s.Pool.QueryRow(r.Context(),
			"SELECT COUNT(1) FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.read_at IS NULL AND d.owner_user_id = $1", user.ID).Scan(&unread)
	}
	return unread
}

// POST /api/auth/login
func loginHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	b, _ := decodeObj(r)
	email := strings.ToLower(strings.TrimSpace(jStr(b, "email")))
	password := jStr(b, "password")
	ip := clientIP(r)

	if email == "" || password == "" {
		return nil, errBad("missing_fields")
	}

	if s.checkLocked(email, ip) {
		authAuditLogin(s, r, nil, email, "login_locked", authStrPtr("denied"), authStrPtr("lockout aktif"))
		return resJSON(http.StatusTooManyRequests, Obj{
			"error":   "locked",
			"message": "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.",
		}), nil
	}

	uidCred, pwHash, _, _, active, found := userCredentials(r.Context(), s.Pool, email)
	ok := false
	if found {
		ok = active && verifyPw(password, pwHash)
	} else {
		// tetap jalankan verifikasi dummy untuk meratakan waktu respons
		verifyPw(password, "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
	}
	if !ok {
		s.recordFail(email, ip)
		var uidPtr *string
		if found {
			uidPtr = &uidCred
		}
		authAuditLogin(s, r, uidPtr, email, "login_fail", authStrPtr("denied"), nil)
		return nil, newApiError(http.StatusUnauthorized, "invalid_credentials")
	}

	uid := uidCred
	s.clearFails(email, ip)
	token, err := createSession(r.Context(), s.Pool, uid)
	if err != nil {
		return nil, errDB(err)
	}

	// P1-18: respons login memuat field Telegram lengkap seperti SessionUser UI
	var uID, uName, uEmail, uLocale, uEvents string
	var uRate float64
	var uBot, uChat *string
	var uTgEnabled bool
	err = s.Pool.QueryRow(r.Context(),
		"SELECT id, name, email, rate_rp_per_kwh, locale, bot_token, chat_id, telegram_enabled, telegram_events FROM users WHERE id = $1", uid).
		Scan(&uID, &uName, &uEmail, &uRate, &uLocale, &uBot, &uChat, &uTgEnabled, &uEvents)
	if err != nil {
		return nil, errDB(err)
	}
	role := "client"
	var roleDB string
	if err := s.Pool.QueryRow(r.Context(), "SELECT role FROM users WHERE id = $1", uid).Scan(&roleDB); err == nil && roleDB == "admin" {
		role = "admin"
	}
	locale := "id"
	if uLocale == "en" {
		locale = "en"
	}

	authAuditLogin(s, r, &uid, email, "login_ok", nil, nil)

	res := resOk(Obj{"user": Obj{
		"id": uID, "name": uName, "email": uEmail,
		"role": role, "rateRpPerKwh": uRate,
		"locale":   locale,
		"botToken": uBot, "chatId": uChat,
		"telegramEnabled": uTgEnabled, "telegramEvents": uEvents,
	}})
	res.Header = http.Header{"Set-Cookie": []string{sessionCookieValue(token, s.Cfg.CookieSecure)}}
	return res, nil
}

// POST /api/auth/logout
func logoutHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if getAuth(s, r) != nil {
		if tok := extractSessionToken(r); tok != "" {
			_, _ = s.Pool.Exec(r.Context(), "DELETE FROM sessions WHERE id = $1", tok)
		}
	}
	res := resOk(Obj{"ok": true})
	res.Header = http.Header{"Set-Cookie": []string{clearCookieValue()}}
	return res, nil
}

// GET /api/auth/me — bootstrap sesi + unread (DR-29)
func meHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	unread := authUnreadCount(s, r, user)

	res := resOk(Obj{"user": user, "unread": unread})
	// cookie di-refresh bila sisa masa berlaku > 3.5 hari (v1)
	if tok := extractSessionToken(r); tok != "" {
		var rem *int64
		_ = s.Pool.QueryRow(r.Context(),
			"SELECT EXTRACT(EPOCH FROM (expires_at - now()))::bigint FROM sessions WHERE id = $1", tok).Scan(&rem)
		if rem != nil && float64(*rem) > 3.5*86400.0 {
			res.Header = http.Header{"Set-Cookie": []string{sessionCookieValue(tok, s.Cfg.CookieSecure)}}
		}
	}
	return res, nil
}
