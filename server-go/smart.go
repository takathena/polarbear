// B3 Notifikasi Pintar — port 1:1 dari smart.rs: lima aturan diperiksa job otomatis.
// Anti-banjir pesan: maksimal 1x per jenis per hari WIB (tabel notification_log,
// persisten antar-restart) + saklar per user (notification_prefs).
// Semua pesan hanya terkirim bila user: (a) punya bot token, (b) punya chat
// terhubung (telegram_links C1, fallback users.chat_id), (c) pref aturan ON.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// SmartSummary — padanan SmartSummary Rust. Attempts berisi pasangan (device, rule)
// yang layak dikirim (termasuk yang gagal/dedupe, sama seperti Rust).
type SmartSummary struct {
	Checked   int
	Attempts  [][2]string
	Delivered int
}

type smTarget struct {
	userID    string
	bot       *string
	chat      *string
	morning   bool
	pvAnomaly bool
	nightLoad bool
	battery   bool
	goodNews  bool
}

func sm_condID(cond string) string {
	switch cond {
	case "clear":
		return "cerah"
	case "partly":
		return "berawan sebagian"
	case "cloudy":
		return "berawan"
	case "rain":
		return "hujan"
	default:
		return "cuaca normal"
	}
}

func sm_fmtKwh(v float64) string {
	return strings.ReplaceAll(fmt.Sprintf("%.1f", v), ".", ",")
}

// Jalankan pemeriksaan semua aturan untuk semua device bercakap Telegram.
// Dipakai jobs (padanan run_smart_checks Rust).
func runSmartChecks(ctx context.Context, s *AppState) (SmartSummary, error) {
	now := time.Now().UTC()
	wib := now.Add(7 * time.Hour)
	day := jakartaDayString(now)

	// device milik user (owner) — sumber target pesan
	type smDevice struct {
		id       string
		name     string
		owner    string
		alertCfg *string
	}
	devices := []smDevice{}
	rows, err := s.Pool.Query(ctx,
		"SELECT d.id, d.name, d.owner_user_id, d.alert_config::text FROM devices d WHERE d.owner_user_id IS NOT NULL")
	if err != nil {
		return SmartSummary{}, err
	}
	for rows.Next() {
		var d smDevice
		if err := rows.Scan(&d.id, &d.name, &d.owner, &d.alertCfg); err != nil {
			rows.Close()
			return SmartSummary{}, err
		}
		devices = append(devices, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return SmartSummary{}, err
	}

	summary := SmartSummary{Checked: 0, Attempts: [][2]string{}, Delivered: 0}

	for _, dev := range devices {
		deviceID, deviceName, alertCfg := dev.id, dev.name, dev.alertCfg
		row, err := sm_targetFor(ctx, s, dev.owner)
		if err != nil {
			return SmartSummary{}, err
		}
		if row == nil {
			continue
		}
		summary.Checked++

		// ---- Aturan 1: selamat pagi (jam 07:30-07:59 WIB) ----
		if row.morning && wib.Hour() == 7 && wib.Minute() >= 30 {
			pred, err := sm_morningPrediction(ctx, s, deviceID)
			if err != nil {
				return SmartSummary{}, err
			}
			if sm_sendOnce(ctx, s, row, "morning", day, deviceName,
				fmt.Sprintf("Selamat pagi! Prediksi produksi hari ini ± %s kWh (%s).", sm_fmtKwh(pred), sm_todayCondition(ctx, s, deviceID))) {
				summary.Delivered++
			}
			summary.Attempts = append(summary.Attempts, [2]string{deviceName, "morning"})
		}

		// ---- Aturan 2: PV aneh-menetek (jam >= 10 WIB, ada pembanding) ----
		if row.pvAnomaly && wib.Hour() >= 10 {
			todayPv, baseline, cond, found, err := sm_pvAnomaly(ctx, s, deviceID)
			if err != nil {
				return SmartSummary{}, err
			}
			if found {
				if baseline >= 1.0 && todayPv < 0.7*baseline {
					if sm_sendOnce(ctx, s, row, "pv_anomaly", day, deviceName,
						fmt.Sprintf(
							"PV hari ini (s.d. jam %02d:%02d) %s kWh — %.0f%% dari biasanya pada cuaca serupa (%s).\nKemungkinan: panel kotor / tertutup awan tebal.\nBila besok masih rendah, cek pembersihan panel.",
							wib.Hour(), wib.Minute(), sm_fmtKwh(todayPv), 100.0*todayPv/baseline, sm_condID(cond),
						)) {
						summary.Delivered++
					}
					summary.Attempts = append(summary.Attempts, [2]string{deviceName, "pv_anomaly"})
				}
			}
		}

		// ---- Aturan 3: beban malam aneh (jam >= 6 WIB) ----
		if row.nightLoad && wib.Hour() >= 6 {
			night, baseline, found, err := sm_nightLoad(ctx, s, deviceID)
			if err != nil {
				return SmartSummary{}, err
			}
			if found {
				if baseline >= 0.3 && night > 1.25*baseline {
					if sm_sendOnce(ctx, s, row, "night_load", day, deviceName,
						fmt.Sprintf(
							"Ada pemakaian tidak biasa malam ini: %s kWh (biasanya %.1f kWh).\nAda alat yang lupa dimatikan?",
							sm_fmtKwh(night), baseline,
						)) {
						summary.Delivered++
					}
					summary.Attempts = append(summary.Attempts, [2]string{deviceName, "night_load"})
				}
			}
		}

		// ---- Aturan 4: baterai sering terkeringkatan (3x/24 jam) ----
		if row.battery {
			lowPct := sm_lowSocPct(alertCfg)
			var hits int64
			err := s.Pool.QueryRow(ctx,
				"SELECT COUNT(1) FROM readings WHERE device_id = $1 AND soc < $2 AND ts >= now() - interval '24 hours'",
				deviceID, lowPct).Scan(&hits)
			if err != nil {
				return SmartSummary{}, err
			}
			if hits >= 3 {
				if sm_sendOnce(ctx, s, row, "battery", day, deviceName,
					fmt.Sprintf(
						"Baterai menembus ambang %.0f%% sebanyak %d kali dalam 24 jam terakhir.\nSaran: cek beban yang menyala terus / kapasitas baterai.",
						lowPct, hits,
					)) {
					summary.Delivered++
				}
				summary.Attempts = append(summary.Attempts, [2]string{deviceName, "battery"})
			}
		}

		// ---- Aturan 5: kabar bagus (target harian tercapai) ----
		if row.goodNews && wib.Hour() >= 11 && wib.Hour() <= 20 {
			goal, _, err := effectiveGoal(ctx, s, deviceID)
			if err != nil {
				return SmartSummary{}, err
			}
			dailyTarget := goal / 30.0
			var todayHemat *float64
			err = s.Pool.QueryRow(ctx,
				"SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 AND day = (now() + interval '7 hours')::date",
				deviceID).Scan(&todayHemat)
			if err != nil && err != pgx.ErrNoRows {
				return SmartSummary{}, err
			}
			if todayHemat != nil {
				h := *todayHemat
				if dailyTarget > 0.0 && h >= dailyTarget {
					if sm_sendOnce(ctx, s, row, "good_news", day, deviceName,
						fmt.Sprintf(
							"Kabar bagus! Target harian (%s) sudah tercapai jam %02d:%02d — hemat %s kWh hari ini.\nMantap, pertahankan!",
							sm_fmtKwh(dailyTarget), wib.Hour(), wib.Minute(), sm_fmtKwh(h),
						)) {
						summary.Delivered++
					}
					summary.Attempts = append(summary.Attempts, [2]string{deviceName, "good_news"})
				}
			}
		}
	}
	return summary, nil
}

func sm_lowSocPct(alertCfg *string) float64 {
	if alertCfg == nil || *alertCfg == "" {
		return 20.0
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(*alertCfg), &m); err != nil {
		return 20.0
	}
	if v, ok := m["low_soc_pct"].(float64); ok {
		return v
	}
	return 20.0
}

func sm_targetFor(ctx context.Context, s *AppState, owner string) (*smTarget, error) {
	var userID, locale string
	var bot, chat *string
	var enabled bool
	err := s.Pool.QueryRow(ctx,
		"SELECT id, locale, bot_token, chat_id, telegram_enabled FROM users WHERE id = $1 AND is_active = true",
		owner).Scan(&userID, &locale, &bot, &chat, &enabled)
	if err == pgx.ErrNoRows {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	_ = locale
	_ = enabled
	// chat prioritas: telegram_links (C1) → users.chat_id
	var linked *string
	err = s.Pool.QueryRow(ctx, "SELECT chat_id FROM telegram_links WHERE user_id = $1", userID).Scan(&linked)
	if err != nil && err != pgx.ErrNoRows {
		return nil, err
	}
	chatFinal := chat
	if linked != nil {
		chatFinal = linked
	}
	if bot == nil || *bot == "" || chatFinal == nil {
		return nil, nil
	}
	var m, pv, nl, bat, gn bool
	err = s.Pool.QueryRow(ctx,
		"SELECT morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on FROM notification_prefs WHERE user_id = $1",
		userID).Scan(&m, &pv, &nl, &bat, &gn)
	if err == pgx.ErrNoRows {
		return &smTarget{
			userID: userID, bot: bot, chat: chatFinal,
			morning: false, pvAnomaly: true, nightLoad: true, battery: true, goodNews: true,
		}, nil
	} else if err != nil {
		return nil, err
	}
	return &smTarget{
		userID: userID, bot: bot, chat: chatFinal,
		morning: m, pvAnomaly: pv, nightLoad: nl, battery: bat, goodNews: gn,
	}, nil
}

// Kirim sekali per (user, rule, hari WIB). Mengembalikan true bila pesan benar
// terkirim (API Telegram OK) — gagal kirim TIDAK dicatat, jadi besok jam sama
// dicoba lagi (tidak ada kabar hilang selamanya).
func sm_sendOnce(ctx context.Context, s *AppState, t *smTarget, rule, day, deviceLabel, text string) bool {
	var already *string
	err := s.Pool.QueryRow(ctx, "SELECT day FROM notification_log WHERE user_id = $1 AND rule = $2", t.userID, rule).Scan(&already)
	// error DB ditelan (.ok() di Rust) → anggap belum terkirim
	if err == nil && already != nil && *already == day {
		return false
	}
	bot := ""
	if t.bot != nil {
		bot = *t.bot
	}
	chat := ""
	if t.chat != nil {
		chat = *t.chat
	}
	full := fmt.Sprintf("[ PolarBear · %s ]\n%s", deviceLabel, text)
	delivered := sendTelegram(ctx, s, bot, chat, full)
	if delivered {
		_, _ = s.Pool.Exec(ctx,
			"INSERT INTO notification_log (user_id, rule, day) VALUES ($1,$2,$3) ON CONFLICT (user_id, rule) DO UPDATE SET day = EXCLUDED.day, sent_at = now()",
			t.userID, rule, day)
	}
	return delivered
}

// Prediksi pagi: rata-rata pv_kwh 7 hari terakhir.
func sm_morningPrediction(ctx context.Context, s *AppState, deviceID string) (float64, error) {
	var v *float64
	err := s.Pool.QueryRow(ctx,
		"SELECT AVG(pv_kwh) FROM daily_energy WHERE device_id = $1 AND day >= (now() + interval '7 hours')::date - interval '7 days' AND day < (now() + interval '7 hours')::date",
		deviceID).Scan(&v)
	if err != nil {
		return 0, err
	}
	if v == nil {
		return 0.0, nil
	}
	return *v, nil
}

func sm_todayCondition(ctx context.Context, s *AppState, deviceID string) string {
	var v *string
	err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(de.weather_condition, '-') FROM daily_energy de WHERE de.device_id = $1 AND de.day = (now() + interval '7 hours')::date",
		deviceID).Scan(&v)
	cond := "-"
	if err == nil && v != nil {
		cond = *v
	}
	return sm_condID(cond)
}

// (pv hari ini, baseline rata-rata hari-berserupa 14 hari, kondisi hari ini)
func sm_pvAnomaly(ctx context.Context, s *AppState, deviceID string) (float64, float64, string, bool, error) {
	var todayPv float64
	var cond string
	err := s.Pool.QueryRow(ctx,
		"SELECT pv_kwh, weather_condition FROM daily_energy WHERE device_id = $1 AND day = (now() + interval '7 hours')::date",
		deviceID).Scan(&todayPv, &cond)
	if err == pgx.ErrNoRows {
		return 0, 0, "", false, nil
	} else if err != nil {
		return 0, 0, "", false, err
	}
	var baseline *float64
	err = s.Pool.QueryRow(ctx,
		"SELECT AVG(pv_kwh) FROM daily_energy WHERE device_id = $1 AND weather_condition = $2 AND pv_kwh > 0 AND day >= (now() + interval '7 hours')::date - interval '14 days' AND day < (now() + interval '7 hours')::date",
		deviceID, cond).Scan(&baseline)
	if err != nil {
		return 0, 0, "", false, err
	}
	if baseline == nil {
		return 0, 0, "", false, nil
	}
	return todayPv, *baseline, cond, true, nil
}

// (beban malam terakhir kWh, baseline rata-rata 7 malam sebelumnya)
// Malam = 22:00 kemarin WIB s.d. 06:00 hari ini WIB.
func sm_nightLoad(ctx context.Context, s *AppState, deviceID string) (float64, float64, bool, error) {
	// Malam terakhir mencakup dua tanggal WIB (kemarin 22:00 - hari ini 06:00)
	var night float64
	err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(load_wh),0)/1000.0 FROM readings WHERE device_id = $1 AND ((ts + interval '7 hours')::time >= TIME '22:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date - INTERVAL '1 day' OR (ts + interval '7 hours')::time < TIME '06:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date)",
		deviceID).Scan(&night)
	if err != nil {
		return 0, 0, false, err
	}
	baselines := []float64{}
	for back := int64(1); back <= 7; back++ {
		var v float64
		err := s.Pool.QueryRow(ctx,
			fmt.Sprintf("SELECT COALESCE(SUM(load_wh),0)/1000.0 FROM readings WHERE device_id = $1 AND ((ts + interval '7 hours')::time >= TIME '22:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date - INTERVAL '%d days' OR (ts + interval '7 hours')::time < TIME '06:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date - INTERVAL '%d days')",
				back, back-1),
			deviceID).Scan(&v)
		if err != nil {
			return 0, 0, false, err
		}
		baselines = append(baselines, v)
	}
	base := []float64{}
	for _, v := range baselines {
		if v > 0.0 {
			base = append(base, v)
		}
	}
	avg := 0.0
	if len(base) > 0 {
		sum := 0.0
		for _, v := range base {
			sum += v
		}
		avg = sum / float64(len(base))
	}
	return night, avg, true, nil
}
