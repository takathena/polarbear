// PATCH /api/me + POST /api/me/password — port dari me_routes.rs (v1 + P1-12).
package main

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// meF64Display: Rust f64 Display `{}` (230.0 -> "230").
func meF64Display(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

type meUpdate struct {
	col   string
	cast  string
	value any // string | float64 | bool | nil (NULL)
}

// PATCH /api/me
func patchMeHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuthWritable(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	ctx := r.Context()

	updates := []meUpdate{}
	if rate, ok := jFloat(b, "rateRpPerKwh"); ok {
		if rate > 0.0 && rate < 100000.0 {
			updates = append(updates, meUpdate{col: "rate_rp_per_kwh", cast: "::double precision", value: rate})
		}
	}
	if locale := jStrPtr(b, "locale"); locale != nil {
		if *locale == "id" || *locale == "en" {
			updates = append(updates, meUpdate{col: "locale", cast: "::text", value: *locale})
		}
	}
	if bot := jStrPtr(b, "botToken"); bot != nil {
		trimmed := strings.TrimSpace(*bot)
		var v any
		if trimmed != "" {
			v = trimmed
		}
		updates = append(updates, meUpdate{col: "bot_token", cast: "::text", value: v})
	}
	if chat := jStrPtr(b, "chatId"); chat != nil {
		trimmed := strings.TrimSpace(*chat)
		var v any
		if trimmed != "" {
			v = trimmed
		}
		updates = append(updates, meUpdate{col: "chat_id", cast: "::text", value: v})
	}
	if en := jBoolPtr(b, "telegramEnabled"); en != nil {
		updates = append(updates, meUpdate{col: "telegram_enabled", cast: "::boolean", value: *en})
	}
	if evs := jStrPtr(b, "telegramEvents"); evs != nil {
		allowed := map[string]bool{"fault": true, "warning": true, "offline": true, "low_soc": true, "high_temp": true, "over_load": true}
		filtered := []string{}
		for _, part := range strings.Split(*evs, ",") {
			t := strings.TrimSpace(part)
			if allowed[t] {
				filtered = append(filtered, t)
			}
		}
		val := "fault,offline"
		if len(filtered) > 0 {
			val = strings.Join(filtered, ",")
		}
		updates = append(updates, meUpdate{col: "telegram_events", cast: "::text", value: val})
	}

	if len(updates) == 0 {
		return nil, errBad("nothing_to_update")
	}

	var beforeRate float64
	var beforeEnabled bool
	if err := s.Pool.QueryRow(ctx, "SELECT rate_rp_per_kwh, telegram_enabled FROM users WHERE id = $1", user.ID).
		Scan(&beforeRate, &beforeEnabled); err != nil {
		return nil, errDB(err)
	}

	// Bangun SET dinamis dengan cast eksplisit (nilai di-bind sebagai tipe native).
	setParts := make([]string, 0, len(updates))
	args := []any{user.ID}
	keys := make([]string, 0, len(updates))
	for i, u := range updates {
		idx := i + 2
		setParts = append(setParts, fmt.Sprintf("%s = $%d%s", u.col, idx, u.cast))
		args = append(args, u.value)
		keys = append(keys, u.col)
	}
	sqlStr := fmt.Sprintf("UPDATE users SET %s WHERE id = $1 RETURNING rate_rp_per_kwh, telegram_enabled", strings.Join(setParts, ", "))
	var afterRate float64
	var afterEnabled bool
	if err := s.Pool.QueryRow(ctx, sqlStr, args...).Scan(&afterRate, &afterEnabled); err != nil {
		return nil, errDB(err)
	}

	targetStr := strings.Join(keys, ",")
	oldStr := fmt.Sprintf("{\"rate\":%s,%s}", meF64Display(beforeRate), strconv.FormatBool(beforeEnabled))
	newStr := fmt.Sprintf("{\"rate\":%s,%s}", meF64Display(afterRate), strconv.FormatBool(afterEnabled))
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: nil,
		UserID:   &user.ID,
		Actor:    fmt.Sprintf("user:%s", user.Email),
		Action:   "update_me",
		Target:   &targetStr,
		OldVal:   &oldStr,
		NewVal:   &newStr,
	})

	// kembalikan user terbaru (bentuk sama seperti v1)
	var uID, uName, uEmail, uRole, uLocale, uEvents string
	var uRate float64
	var uBot, uChat *string
	var uTgEnabled bool
	err := s.Pool.QueryRow(ctx,
		"SELECT id, name, email, role, rate_rp_per_kwh, locale, bot_token, chat_id, telegram_enabled, telegram_events FROM users WHERE id = $1", user.ID).
		Scan(&uID, &uName, &uEmail, &uRole, &uRate, &uLocale, &uBot, &uChat, &uTgEnabled, &uEvents)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	}
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"user": Obj{
		"id": uID, "name": uName, "email": uEmail, "role": uRole,
		"rateRpPerKwh": uRate, "locale": uLocale,
		"botToken": uBot, "chatId": uChat,
		"telegramEnabled": uTgEnabled, "telegramEvents": uEvents,
	}}), nil
}

// POST /api/me/password — ganti password mandiri (perbaikan P1-12).
func changePasswordHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuthWritable(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	oldPassword := jStr(b, "oldPassword")
	newPassword := jStr(b, "newPassword")

	if oldPassword == "" || len(newPassword) < 8 {
		return nil, errBad("password_min").with("detail", "password baru minimum 8 karakter (DR-30)")
	}
	ctx := r.Context()

	var hash string
	err := s.Pool.QueryRow(ctx, "SELECT password_hash FROM users WHERE id = $1", user.ID).Scan(&hash)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	}
	if err != nil {
		return nil, errDB(err)
	}
	if !verifyPw(oldPassword, hash) {
		return nil, newApiError(http.StatusUnauthorized, "invalid_credentials")
	}

	newHash := hashPassword(newPassword)
	if _, err := s.Pool.Exec(ctx, "UPDATE users SET password_hash = $2 WHERE id = $1", user.ID, newHash); err != nil {
		return nil, errDB(err)
	}

	// hapus sesi lain (bukan sesi saat ini) sebagai langkah keamanan
	if currentToken := extractSessionToken(r); currentToken != "" {
		_, _ = s.Pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1 AND id <> $2", user.ID, currentToken)
	}

	detail := "ganti password mandiri via /api/me/password"
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: nil,
		UserID:   &user.ID,
		Actor:    fmt.Sprintf("user:%s", user.Email),
		Action:   "change_password",
		Target:   &user.Email,
		Detail:   &detail,
	})
	return resOk(Obj{"ok": true}), nil
}
