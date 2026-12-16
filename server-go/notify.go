// Telegram — port 1:1 dari notify.rs (F-7, DR-27).
// Template dua bahasa {device}/{detail}/{waktu}; dedupe per (user+event) 5 menit;
// delivered=true hanya bila API Telegram OK.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const ntfDedupMs = 5 * 60_000

// Event types (notify.rs): EV_FAULT, EV_WARNING, ...
const (
	EVFault       = "fault"
	EVWarning     = "warning"
	EVOffline     = "offline"
	EVLowSoc      = "low_soc"
	EVHighTemp    = "high_temp"
	EVOverLoad    = "over_load"
	EVSubExpired  = "subscription_expired"
	EVSubReminder = "subscription_reminder"
	EVTest        = "test"
	EVInfo        = "info"
)

func ntfTemplate(ev, lang string) string {
	en := lang == "en"
	switch ev {
	case "fault":
		if en {
			return "⚠️ FAULT {device}\nCode: {detail}\nTime: {waktu}"
		}
		return "⚠️ FAULT {device}\nKode: {detail}\nWaktu: {waktu}"
	case "warning":
		if en {
			return "⚠️ Warning {device}\n{detail}\nTime: {waktu}"
		}
		return "⚠️ Warning {device}\n{detail}\nWaktu: {waktu}"
	case "offline":
		if en {
			return "📴 {device} offline\nNo data for > 15 minutes.\nTime: {waktu}"
		}
		return "📴 {device} offline\nTidak ada data > 15 menit.\nWaktu: {waktu}"
	case "low_soc":
		if en {
			return "🔋 Low SoC on {device}\n{detail}\nTime: {waktu}"
		}
		return "🔋 SOC rendah di {device}\n{detail}\nWaktu: {waktu}"
	case "high_temp":
		if en {
			return "🌡️ High temperature on {device}\n{detail}\nTime: {waktu}"
		}
		return "🌡️ Suhu tinggi di {device}\n{detail}\nWaktu: {waktu}"
	case "over_load":
		if en {
			return "⚡ Overload on {device}\n{detail}\nTime: {waktu}"
		}
		return "⚡ Beban berlebih di {device}\n{detail}\nWaktu: {waktu}"
	case "subscription_expired":
		if en {
			return "⛔ Subscription for {device} expired.\nIngest rejected (HTTP 402) until renewed."
		}
		return "⛔ Langganan {device} kedaluwarsa.\nIngest ditolak (HTTP 402) sampai diperpanjang."
	case "subscription_reminder":
		if en {
			return "⏰ Reminder: {device}\n{detail}\nTime: {waktu}"
		}
		return "⏰ Pengingat: {device}\n{detail}\nWaktu: {waktu}"
	case "test":
		if en {
			return "✅ PolarBear Telegram test — {device}\nTime: {waktu}"
		}
		return "✅ Uji Telegram PolarBear — {device}\nWaktu: {waktu}"
	default:
		return "ℹ️ {device}: {detail}"
	}
}

func ntfWaktuWIB() string {
	// Intl.DateTimeFormat("id-ID", dateStyle short, timeStyle short, Asia/Jakarta)
	// contoh: 03/12/2026 08.05 — format mirip cukup untuk tampilan
	return time.Now().UTC().Add(7 * time.Hour).Format("02/01/2006 15.04")
}

// sendTelegram — port send_telegram. parse_mode "" dipertahankan persis seperti Rust.
func sendTelegram(ctx context.Context, s *AppState, botToken, chatID, text string) bool {
	if botToken == "" || chatID == "" {
		return false
	}
	url := fmt.Sprintf("https://api.telegram.org/bot%s/sendMessage", botToken)
	payload, err := json.Marshal(map[string]string{
		"chat_id": chatID, "text": text, "parse_mode": "",
	})
	if err != nil {
		return false
	}
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	client := http.DefaultClient
	if s != nil && s.HTTP != nil {
		client = s.HTTP
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

type NotifyResult struct {
	Delivered bool
	Reason    string
}

// notifyUser — port notify_user.
func notifyUser(ctx context.Context, s *AppState, user *AuthUser, ev, deviceLabel, detail string, force bool) NotifyResult {
	lang := "id"
	if user.Locale == "en" {
		lang = "en"
	}
	text := ntfTemplate(ev, lang)
	text = strings.ReplaceAll(text, "{device}", deviceLabel)
	text = strings.ReplaceAll(text, "{detail}", detail)
	text = strings.ReplaceAll(text, "{waktu}", ntfWaktuWIB())

	if !user.TelegramEnabled || user.BotToken == nil || user.ChatID == nil {
		return NotifyResult{Delivered: false, Reason: "no_cfg"}
	}
	var events []string
	for _, p := range strings.Split(user.TelegramEvents, ",") {
		if p = strings.TrimSpace(p); p != "" {
			events = append(events, p)
		}
	}
	contains := false
	for _, e := range events {
		if e == ev {
			contains = true
			break
		}
	}
	if !force && ev != "test" && !contains {
		return NotifyResult{Delivered: false, Reason: "event_off"}
	}
	if !force && ev != "test" {
		k := fmt.Sprintf("%s:%s", user.ID, ev)
		now := nowMs()
		s.mu.Lock()
		if s.TgDedup == nil {
			s.TgDedup = map[string]int64{}
		}
		if last, ok := s.TgDedup[k]; ok && now-last < ntfDedupMs {
			s.mu.Unlock()
			return NotifyResult{Delivered: false, Reason: "dedup"}
		}
		s.TgDedup[k] = now
		s.mu.Unlock()
	}
	delivered := sendTelegram(ctx, s, *user.BotToken, *user.ChatID, text)
	reason := "send_fail"
	if delivered {
		reason = "sent"
	}
	return NotifyResult{Delivered: delivered, Reason: reason}
}

// notifyDeviceEvent — port notify_device_event: event dari device → bot pemilik device (F-7).
func notifyDeviceEvent(ctx context.Context, s *AppState, deviceID, ev, detail string) NotifyResult {
	var uid, bot, chat, evs, locale, deviceName *string
	var en *bool
	err := s.Pool.QueryRow(ctx,
		"SELECT u.id, u.bot_token, u.chat_id, u.telegram_enabled, u.telegram_events, u.locale, d.name "+
			"FROM devices d LEFT JOIN users u ON u.id = d.owner_user_id WHERE d.id = $1", deviceID).
		Scan(&uid, &bot, &chat, &en, &evs, &locale, &deviceName)
	if err != nil || uid == nil {
		return NotifyResult{Delivered: false, Reason: "no_owner"}
	}
	deviceLabel := deviceID
	if deviceName != nil {
		deviceLabel = *deviceName
	}
	loc := "id"
	if locale != nil {
		loc = *locale
	}
	enabled := false
	if en != nil {
		enabled = *en
	}
	events := "fault,warning,offline,low_soc"
	if evs != nil {
		events = *evs
	}
	user := &AuthUser{
		ID: *uid, Name: deviceLabel, Email: "", Role: "client",
		RateRpPerKwh: 0, Locale: loc, BotToken: bot, ChatID: chat,
		TelegramEnabled: enabled, TelegramEvents: events, Impersonated: false,
	}
	return notifyUser(ctx, s, user, ev, deviceLabel, detail, false)
}

// notifyAdmins — port notify_admins: reminder & expired → semua admin aktif.
// Mengembalikan (terkirim, total) agar status `delivered` alert tidak bohong (P1-9).
func notifyAdmins(ctx context.Context, s *AppState, ev, deviceLabel, detail string, force bool) (int, int) {
	type ntfAdmin struct {
		id     string
		bot    *string
		chat   *string
		en     bool
		events string
		locale *string
	}
	rows, err := s.Pool.Query(ctx,
		"SELECT id, bot_token, chat_id, telegram_enabled, telegram_events, locale "+
			"FROM users WHERE role = 'admin' AND is_active = true")
	if err != nil {
		return 0, 0
	}
	defer rows.Close()
	var admins []ntfAdmin
	for rows.Next() {
		var a ntfAdmin
		if err := rows.Scan(&a.id, &a.bot, &a.chat, &a.en, &a.events, &a.locale); err != nil {
			return 0, 0
		}
		admins = append(admins, a)
	}
	if rows.Err() != nil {
		return 0, 0
	}
	sent := 0
	for _, a := range admins {
		loc := "id"
		if a.locale != nil {
			loc = *a.locale
		}
		user := &AuthUser{
			ID: a.id, Name: "", Email: "", Role: "admin",
			RateRpPerKwh: 0, Locale: loc, BotToken: a.bot, ChatID: a.chat,
			TelegramEnabled: a.en, TelegramEvents: a.events, Impersonated: false,
		}
		if notifyUser(ctx, s, user, ev, deviceLabel, detail, force).Delivered {
			sent++
		}
	}
	return sent, len(admins)
}

// cleanupDedup — port cleanup_dedup: bersihkan map dedup Telegram yang basi (P2-11).
func cleanupDedup(s *AppState) {
	now := nowMs()
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range s.TgDedup {
		if now-v >= 60*60_000 {
			delete(s.TgDedup, k)
		}
	}
}
