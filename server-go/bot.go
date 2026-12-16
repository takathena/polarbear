// C1 Bot Telegram interaktif (FEATURE-PLAN C1) — port 1:1 dari bot.rs.
//   - Penghubungan akun via kode sekali-pakai "PB-XXXXXX" (tabel telegram_link_codes)
//   - Perintah teks: hari ini · bulan ini · streak · langganan · status · bantuan
//   - Produksi: polling getUpdates per bot user di job 60 detik (tidak butuh
//     domain HTTPS publik). Sandbox/uji: endpoint /api/telegram/simulate memanggil
//     handler yang sama dan mengembalikan jawaban tanpa mengirim (dry-run).
package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
)

func botFmtKwh(v float64) string {
	return strings.ReplaceAll(fmt.Sprintf("%.1f", v), ".", ",")
}

func botWaktuWIB() string {
	return time.Now().UTC().Add(7 * time.Hour).Format("15:04")
}

// botMakeLinkCode membuat (atau memakai ulang yang masih hidup) kode penghubung user.
func botMakeLinkCode(ctx context.Context, s *AppState, userID string) (string, error) {
	var existing string
	err := s.Pool.QueryRow(ctx,
		"SELECT code FROM telegram_link_codes WHERE user_id = $1 AND used_at IS NULL "+
			"AND expires_at > now() ORDER BY expires_at DESC LIMIT 1", userID).Scan(&existing)
	if err == nil {
		return existing, nil
	}
	if err != pgx.ErrNoRows {
		return "", err
	}
	// coba maksimal 5 kali (tabrakan kode 6 digit sangat jarang)
	for i := 0; i < 5; i++ {
		var b [4]byte
		if _, err := rand.Read(b[:]); err != nil {
			return "", err
		}
		code := fmt.Sprintf("PB-%06d", binary.BigEndian.Uint32(b[:])%1_000_000)
		var inserted string
		err := s.Pool.QueryRow(ctx,
			"INSERT INTO telegram_link_codes (code, user_id, expires_at) VALUES ($1,$2, now() + interval '15 minutes') "+
				"ON CONFLICT (code) DO NOTHING RETURNING code", code, userID).Scan(&inserted)
		if err == nil {
			return code, nil
		}
		if err != pgx.ErrNoRows {
			return "", err
		}
	}
	return "", fmt.Errorf("gagal membuat kode penghubung unik")
}

// makeLinkCode — alias tanpa prefix.
func makeLinkCode(ctx context.Context, s *AppState, userID string) (string, error) {
	return botMakeLinkCode(ctx, s, userID)
}

func botLinkedChat(ctx context.Context, s *AppState, userID string) (*string, error) {
	var chat *string
	err := s.Pool.QueryRow(ctx,
		"SELECT chat_id FROM telegram_links WHERE user_id = $1", userID).Scan(&chat)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return chat, nil
}

// linkedChat — alias yang dipakai handlers_tahap1.go: linkedChat(s, userID) (*string, error).
func linkedChat(s *AppState, userID string) (*string, error) {
	return botLinkedChat(context.Background(), s, userID)
}

func botIsASCIIAlnum(c rune) bool {
	return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
}

// botTrimNonAlnumEnds — padanan trim_matches(|c| !c.is_ascii_alphanumeric()).
func botTrimNonAlnumEnds(s string) string {
	r := []rune(s)
	for len(r) > 0 && !botIsASCIIAlnum(r[0]) {
		r = r[1:]
	}
	for len(r) > 0 && !botIsASCIIAlnum(r[len(r)-1]) {
		r = r[:len(r)-1]
	}
	return string(r)
}

// botHandleMessage adalah inti bot: terima satu pesan chat, balas satu teks.
// senderUserHint dipakai saat dry-run/simulate (pemanggil ter-autentikasi).
func botHandleMessage(ctx context.Context, s *AppState, chatID, text string, senderUserHint *string) (string, error) {
	t := strings.TrimSpace(text)
	lower := strings.ToLower(t)

	// ---------- alur penghubungan ----------
	// "/start PB-123456" atau pesan yang berisi kode PB-XXXXXX
	codeToken := ""
	hasCode := false
	for _, w := range strings.Fields(t) {
		up := strings.ToUpper(w)
		if strings.HasPrefix(up, "PB-") && len(w) >= 6 && len(w) <= 12 {
			codeToken = strings.ToUpper(botTrimNonAlnumEnds(w))
			hasCode = true
			break
		}
	}
	if hasCode {
		var userID string
		var expiresAt time.Time
		var usedAt *time.Time
		err := s.Pool.QueryRow(ctx,
			"SELECT user_id, expires_at, used_at FROM telegram_link_codes WHERE code = $1", codeToken).
			Scan(&userID, &expiresAt, &usedAt)
		if err == nil && usedAt == nil && expiresAt.After(time.Now().UTC()) {
			if _, err := s.Pool.Exec(ctx,
				"INSERT INTO telegram_links (user_id, chat_id) VALUES ($1,$2) "+
					"ON CONFLICT (user_id) DO UPDATE SET chat_id = EXCLUDED.chat_id, linked_at = now()",
				userID, chatID); err != nil {
				return "", err
			}
			if _, err := s.Pool.Exec(ctx,
				"UPDATE telegram_link_codes SET used_at = now() WHERE code = $1", codeToken); err != nil {
				return "", err
			}
			var name string
			_ = s.Pool.QueryRow(ctx, "SELECT name FROM users WHERE id = $1", userID).Scan(&name)
			return fmt.Sprintf(
				"Tersambung, %s!\nChat ini sekarang menerima kabar inverter-mu.\nKetik \"bantuan\" untuk melihat perintah.", name), nil
		}
		if err != nil && err != pgx.ErrNoRows {
			return "", err
		}
		return "Kode tidak dikenal atau sudah kedaluwarsa.\nBuka aplikasi → Pengaturan → Hubungkan Telegram untuk kode baru.", nil
	}

	// pesan biasa: harus dikenali chat-nya
	var uid *string
	if senderUserHint != nil {
		// dry-run: hanya bila chat terhubung milik user itu (atau belum ada)
		var own *string
		err := s.Pool.QueryRow(ctx,
			"SELECT user_id FROM telegram_links WHERE chat_id = $1", chatID).Scan(&own)
		if err != nil && err != pgx.ErrNoRows {
			return "", err
		}
		switch {
		case own != nil && *own == *senderUserHint:
			uid = own
		case own == nil:
			h := *senderUserHint
			uid = &h
		default:
			uid = nil
		}
	} else {
		var own *string
		err := s.Pool.QueryRow(ctx,
			"SELECT user_id FROM telegram_links WHERE chat_id = $1", chatID).Scan(&own)
		if err != nil && err != pgx.ErrNoRows {
			return "", err
		}
		uid = own
	}
	if uid == nil {
		return "Halo! Chat ini belum terhubung ke akun PolarBear.\nBuka aplikasi → Pengaturan → Hubungkan Telegram → kirim kode \"PB-XXXXXX\" ke sini.", nil
	}
	return botAnswerCommand(ctx, s, *uid, lower)
}

// handleMessage — alias tanpa prefix.
func handleMessage(ctx context.Context, s *AppState, chatID, text string, senderUserHint *string) (string, error) {
	return botHandleMessage(ctx, s, chatID, text, senderUserHint)
}

func botDayState(v any) string {
	switch d := v.(type) {
	case Obj: // Obj adalah alias map[string]any
		if st, ok := d["state"].(string); ok {
			return st
		}
	}
	return "gray"
}

func botAnswerCommand(ctx context.Context, s *AppState, userID, lower string) (string, error) {
	rows, err := s.Pool.Query(ctx,
		"SELECT d.id, d.name, d.status FROM devices d WHERE d.owner_user_id = $1 ORDER BY d.created_at ASC", userID)
	if err != nil {
		return "", err
	}
	type devRow struct{ id, name, status string }
	var devices []devRow
	for rows.Next() {
		var d devRow
		if err := rows.Scan(&d.id, &d.name, &d.status); err != nil {
			rows.Close()
			return "", err
		}
		devices = append(devices, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return "", err
	}
	if len(devices) == 0 {
		return "Belum ada inverter terdaftar di akunmu.\nHubungi admin PolarBear untuk pemasangan.", nil
	}

	if strings.Contains(lower, "bantuan") || strings.Contains(lower, "help") || lower == "/start" {
		return "Perintah yang kupahami:\n• hari ini — produksi & hemat hari berjalan\n• bulan ini — total bulan vs target\n• streak — hari beruntun capai target\n• status — online/offline + baterai\n• langganan — sisa masa aktif\n• bantuan — ya, ini dia", nil
	}

	if strings.Contains(lower, "hari ini") {
		out := fmt.Sprintf("Hari ini (s.d. %s WIB)\n", botWaktuWIB())
		for _, d := range devices {
			var pv, load, hemat float64
			err := s.Pool.QueryRow(ctx,
				"SELECT pv_kwh, load_kwh, hemat_kwh FROM daily_energy "+
					"WHERE device_id = $1 AND day = (now() + interval '7 hours')::date", d.id).
				Scan(&pv, &load, &hemat)
			if err != nil && err != pgx.ErrNoRows {
				return "", err
			}
			var soc float64
			// Rust: fetch_one().unwrap_or(0.0) — error apa pun menjadi 0.
			_ = s.Pool.QueryRow(ctx,
				"SELECT COALESCE(soc,0) FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1", d.id).Scan(&soc)
			status := "OFFLINE"
			if d.status == "online" {
				status = "ONLINE"
			}
			out += fmt.Sprintf(
				"\n%s: PV %s · Beban %s · Hemat %s kWh\nStatus %s · Baterai %.0f%%",
				d.name, botFmtKwh(pv), botFmtKwh(load), botFmtKwh(hemat), status, soc)
		}
		return out, nil
	}

	if strings.Contains(lower, "bulan ini") {
		out := "Bulan ini\n"
		for _, d := range devices {
			var tot float64
			if err := s.Pool.QueryRow(ctx,
				"SELECT COALESCE(SUM(hemat_kwh),0) FROM daily_energy "+
					"WHERE device_id = $1 AND to_char(day,'YYYY-MM') = to_char((now() + interval '7 hours')::date,'YYYY-MM')", d.id).
				Scan(&tot); err != nil {
				return "", err
			}
			goal, auto, err := effectiveGoal(ctx, s, d.id)
			if err != nil {
				return "", err
			}
			pct := 0.0
			if goal > 0 {
				pct = 100.0 * tot / goal
			}
			autoTxt := ""
			if auto {
				autoTxt = ", otomatis"
			}
			out += fmt.Sprintf(
				"\n%s: hemat %s kWh (%.0f%% dari target %s%s)",
				d.name, botFmtKwh(tot), math.Min(pct, 999.0), botFmtKwh(goal), autoTxt)
		}
		return out, nil
	}

	if strings.Contains(lower, "streak") {
		out := ""
		for _, d := range devices {
			snap, err := gamifySnapshot(ctx, s, d.id, nil)
			if err != nil {
				return "", err
			}
			// Rust: rev().take(14) → map → rev() — 14 hari terakhir urutan normal.
			start := 0
			if len(snap.Days) > 14 {
				start = len(snap.Days) - 14
			}
			var sb strings.Builder
			for _, dv := range snap.Days[start:] {
				switch botDayState(dv) {
				case "green":
					sb.WriteString("🟩")
				case "yellow":
					sb.WriteString("🟨")
				default:
					sb.WriteString("⬜")
				}
			}
			out += fmt.Sprintf(
				"\n%s: streak %d hari\n14 hari terakhir: %s\n",
				d.name, snap.Streak, sb.String())
		}
		return strings.TrimRightFunc(out, unicode.IsSpace), nil
	}

	if strings.Contains(lower, "langganan") || strings.Contains(lower, "subscription") {
		out := "Masa langganan\n"
		for _, d := range devices {
			var status string
			var exp time.Time
			err := s.Pool.QueryRow(ctx,
				"SELECT status, expires_at FROM subscriptions WHERE device_id = $1", d.id).
				Scan(&status, &exp)
			if err == pgx.ErrNoRows {
				out += fmt.Sprintf("\n%s: tanpa langganan", d.name)
				continue
			}
			if err != nil {
				return "", err
			}
			days := int64(math.Ceil(float64(exp.Sub(time.Now().UTC()).Milliseconds()) / 86400_000.0))
			if days < 0 {
				days = 0
			}
			label := "BERAKHIR"
			if status == "active" {
				label = "AKTIF"
			}
			out += fmt.Sprintf(
				"\n%s: %s — %d hari lagi (s.d. %s)",
				d.name, label, days, exp.Format("02 Jan 2006"))
		}
		return out, nil
	}

	if strings.Contains(lower, "status") {
		out := ""
		for _, d := range devices {
			var soc, pv, load, temp float64
			var ts time.Time
			err := s.Pool.QueryRow(ctx,
				"SELECT soc, pv_w, load_w, temp_c, ts FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1", d.id).
				Scan(&soc, &pv, &load, &temp, &ts)
			if err == pgx.ErrNoRows {
				out += fmt.Sprintf("\n%s: belum ada data", d.name)
				continue
			}
			if err != nil {
				return "", err
			}
			status := "OFFLINE"
			if d.status == "online" {
				status = "ONLINE"
			}
			out += fmt.Sprintf(
				"\n%s: %s · SoC %.0f%% · PV %.0f W · Beban %.0f W · Suhu %.0f°C\nData terakhir %s WIB",
				d.name, status, soc, pv, load, temp,
				ts.Add(7*time.Hour).Format("15:04"))
		}
		return out, nil
	}

	return "Perintah tidak dikenal. Ketik \"bantuan\" untuk daftar perintah.", nil
}

type botChatRef struct {
	ID *int64 `json:"id"`
}

type botMessage struct {
	Text string      `json:"text"`
	Chat *botChatRef `json:"chat"`
}

type botUpdate struct {
	UpdateID int64       `json:"update_id"`
	Message  *botMessage `json:"message"`
}

type botUpdatesPayload struct {
	Result []botUpdate `json:"result"`
}

// botPollAll melakukan polling getUpdates untuk semua user yang bot-nya aktif (job 60 detik).
// Offset disimpan di app_settings per chat agar pesan tidak dobel.
// (Rust: pub async fn poll_all(state) -> usize)
func botPollAll(ctx context.Context, s *AppState) (int, error) {
	rows, err := s.Pool.Query(ctx,
		"SELECT u.id, u.bot_token FROM users u "+
			"JOIN telegram_links tl ON tl.user_id = u.id "+
			"WHERE u.bot_token IS NOT NULL AND u.bot_token <> '' AND u.telegram_enabled = true")
	if err != nil {
		return 0, err
	}
	type botRow struct{ uid, bot string }
	var bots []botRow
	for rows.Next() {
		var r botRow
		if err := rows.Scan(&r.uid, &r.bot); err != nil {
			rows.Close()
			return 0, err
		}
		bots = append(bots, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}

	client := s.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	handled := 0
	for _, row := range bots {
		url := fmt.Sprintf("https://api.telegram.org/bot%s/getUpdates?timeout=0", row.bot)
		reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
		if err != nil {
			cancel()
			continue
		}
		resp, err := client.Do(req)
		if err != nil {
			cancel()
			continue
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			resp.Body.Close()
			cancel()
			continue // token palsu / jaringan mati — diabaikan pelan
		}
		var body botUpdatesPayload
		decErr := json.NewDecoder(resp.Body).Decode(&body)
		resp.Body.Close()
		cancel()
		if decErr != nil {
			continue
		}
		var maxUpdate int64
		for _, u := range body.Result {
			if u.UpdateID > maxUpdate {
				maxUpdate = u.UpdateID
			}
			if u.Message == nil || u.Message.Chat == nil || u.Message.Chat.ID == nil {
				continue
			}
			text := u.Message.Text
			if text == "" {
				continue
			}
			chat := fmt.Sprintf("%d", *u.Message.Chat.ID)
			if reply, err := botHandleMessage(ctx, s, chat, text, nil); err == nil {
				sendTelegram(ctx, s, row.bot, chat, reply)
				handled++
			}
		}
		if maxUpdate > 0 {
			key := fmt.Sprintf("tg_offset_%s", row.bot)
			var last *string
			_ = s.Pool.QueryRow(ctx, "SELECT value FROM app_settings WHERE key = $1", key).Scan(&last)
			var lastI int64
			if last != nil {
				fmt.Sscan(*last, &lastI)
			}
			if maxUpdate > lastI {
				_, _ = s.Pool.Exec(ctx,
					"INSERT INTO app_settings (key, value) VALUES ($1,$2) "+
						"ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
					key, fmt.Sprintf("%d", maxUpdate))
			}
		}
	}
	return handled, nil
}

// pollAll — alias untuk jobs.go (pollAll(ctx, s) (int, error)).
func pollAll(ctx context.Context, s *AppState) (int, error) {
	return botPollAll(ctx, s)
}
