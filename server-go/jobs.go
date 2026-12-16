// Background jobs — port 1:1 dari server/src/jobs.rs (tick 60 detik).
// Retensi readings & hourly TIDAK di sini — kebijakan TimescaleDB di migrasi.
//
// Cross-module calls assumed (defined in other files, same package):
//
//	notifyDeviceEvent(ctx, s, deviceID, ev, detail string) NotifyResult // NotifyResult.Delivered bool
//	notifyAdmins(ctx, s, ev, deviceLabel, detail string, force bool) (sent, total int)
//	cleanupDedup(s *AppState)
//	webhookEnqueue(ctx, s, ownerUserID, event string, payload Obj)
//	payloadDeviceOffline(deviceID, name string, lastSeen *string) Obj
//	runSmartChecks(ctx, s) (SmartSummary, error)    // .Checked, .Delivered int
//	processPending(ctx, s) (DeliverSummary, error)  // webhook; .Tried, .Delivered int
//	pollAll(ctx, s) (int, error)                     // bot
//	processBroadcast(ctx, s, broadcastID string) (Obj, error)
//	gamifyJob(ctx, s) (Obj, error)
//	sendMonthlyReports(ctx, s) (Obj, error)
//
// Verified against notify.go/smart.go/webhook.go/bot.go/handlers_tahap2.go.
package main

import (
	"context"
	"log"
	"math"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

const jobOfflineAfterMin = 15

// Event strings — values copied from notify.rs/webhook.rs constants.
const (
	jobEvOffline     = "offline"              // notify EV_OFFLINE
	jobEvSubExpired  = "subscription_expired" // notify EV_SUB_EXPIRED / webhook EV_SUB_EXPIRED
	jobEvSubReminder = "subscription_reminder"
	jobEvDevOffline  = "device_offline" // webhook EV_DEVICE_OFFLINE
)

// runJobs starts the background loop once; respects s.Cfg.JobsEnabled.
func runJobs(s *AppState) {
	if s.Cfg == nil || !s.Cfg.JobsEnabled {
		log.Printf("[jobs] DISABLE_JOBS=1 — job latar belakang mati")
		return
	}
	log.Printf("[jobs] background jobs started (60s tick)")
	go func() {
		ctx := context.Background()
		ticker := time.NewTicker(60 * time.Second)
		defer ticker.Stop()
		// Rust discards the immediate first tokio interval tick, so the
		// first run happens after 60s; a slow tick delays the next (Delay).
		for range ticker.C {
			jobTick(ctx, s)
		}
	}()
}

func jobTick(ctx context.Context, s *AppState) {
	s.mu.Lock()
	s.LastJobTickMs = nowMs()
	s.mu.Unlock()
	if err := jobTickInner(ctx, s); err != nil {
		log.Printf("job tick error: %v", err)
	}
}

func jobTickInner(ctx context.Context, s *AppState) error {
	if err := jobSweepOffline(ctx, s); err != nil {
		return err
	}
	if err := jobSweepExpiry(ctx, s); err != nil {
		return err
	}
	if err := jobSweepCommands(ctx, s); err != nil {
		return err
	}
	if err := jobSweepReminders(ctx, s); err != nil {
		return err
	}
	if err := jobSinkDailyWeather(ctx, s); err != nil {
		return err
	}
	if err := jobCleanupTables(ctx, s); err != nil {
		return err
	}

	// cuaca: menit ke-7 setiap jam (seperti v1)
	minute := time.Now().UTC().Minute()
	if minute%60 == 7 {
		ok := refreshAllWeather(s)
		log.Printf("[jobs] cuaca refreshed untuk %d lokasi", ok)
	}

	// B3 notifikasi pintar: menit ke-10 setiap jam (aturan jam-harian di dalam)
	if minute%60 == 10 {
		if sum, err := runSmartChecks(ctx, s); err != nil {
			log.Printf("[jobs][smart] gagal: %v", err)
		} else {
			log.Printf("[jobs][smart] checked=%d delivered=%d", sum.Checked, sum.Delivered)
		}
	}
	// C4 webhook retry: setiap tick
	if sum, err := processPending(ctx, s); err == nil && sum.Tried > 0 {
		log.Printf("[jobs][webhook] tried=%d delivered=%d", sum.Tried, sum.Delivered)
	}
	// A3 broadcast antrean: 1 antrean per tick
	if bid, err := jobNextQueuedBroadcast(ctx, s); err == nil && bid != nil {
		if r, err := processBroadcast(ctx, s, *bid); err == nil {
			log.Printf("[jobs][broadcast] %s: %v", *bid, r)
		}
	}
	// C1 bot polling getUpdates: setiap tick
	if n, err := pollAll(ctx, s); err == nil && n > 0 {
		log.Printf("[jobs][bot] %d pesan ditangani", n)
	}
	// B2 gamifikasi harian jam 21:00 WIB
	wib := time.Now().UTC().Add(7 * time.Hour)
	if wib.Hour() == 21 {
		date := wib.Format("2006-01-02")
		done, err := jobScalarOpt(ctx, s, "SELECT value FROM app_settings WHERE key = 'gamify_done'")
		if err != nil {
			return err
		}
		if done == nil || *done != date {
			if v, err := gamifyJob(ctx, s); err == nil {
				log.Printf("[jobs][gamify] %v", v)
			}
			if _, err := s.Pool.Exec(ctx,
				"INSERT INTO app_settings (key, value) VALUES ('gamify_done', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
				date); err != nil {
				return err
			}
		}
	}
	// B1 laporan bulanan: tanggal 1, jam 08:05 WIB
	if wib.Day() == 1 && wib.Hour() == 8 && wib.Minute() >= 5 {
		date := wib.Format("2006-01-02")
		done, err := jobScalarOpt(ctx, s, "SELECT value FROM app_settings WHERE key = 'report_done'")
		if err != nil {
			return err
		}
		if done == nil || *done != date {
			if v, err := sendMonthlyReports(ctx, s); err == nil {
				log.Printf("[jobs][reports] %v", v)
			}
			if _, err := s.Pool.Exec(ctx,
				"INSERT INTO app_settings (key, value) VALUES ('report_done', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
				date); err != nil {
				return err
			}
		}
	}
	return nil
}

// jobScalarOpt: SELECT text scalar; no row / NULL → (nil, nil).
func jobScalarOpt(ctx context.Context, s *AppState, sql string, args ...any) (*string, error) {
	var v *string
	err := s.Pool.QueryRow(ctx, sql, args...).Scan(&v)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return v, nil
}

func jobCount(ctx context.Context, s *AppState, sql string, args ...any) (int64, error) {
	var n int64
	err := s.Pool.QueryRow(ctx, sql, args...).Scan(&n)
	return n, err
}

func jobNextQueuedBroadcast(ctx context.Context, s *AppState) (*string, error) {
	return jobScalarOpt(ctx, s,
		"SELECT id FROM broadcasts WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1")
}

// jobWebhookOffline mirrors the Rust `if let Ok(Some(owner))` webhook guards:
// any error, missing device, or NULL owner → skip the webhook. The sweep path
// also fetches last_seen (errors → nil); the manual path passes None (Rust).
func jobWebhookOffline(ctx context.Context, s *AppState, id, name string, fetchLastSeen bool) {
	owner, err := jobScalarOpt(ctx, s, "SELECT owner_user_id FROM devices WHERE id = $1", id)
	if err != nil || owner == nil {
		return
	}
	var lastSeen *string
	if fetchLastSeen {
		lastSeen, _ = jobScalarOpt(ctx, s,
			"SELECT to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM devices WHERE id = $1", id)
	}
	webhookEnqueue(ctx, s, *owner, jobEvDevOffline, payloadDeviceOffline(id, name, lastSeen))
}

// Offline sweep: 15 menit tanpa data → offline + alert (dedup 6 jam)
func jobSweepOffline(ctx context.Context, s *AppState) error {
	cutoff := time.Now().UTC().Add(-jobOfflineAfterMin * time.Minute)
	rows, err := s.Pool.Query(ctx,
		"SELECT id, name FROM devices WHERE status = 'online' AND (last_seen_at IS NULL OR last_seen_at < $1)", cutoff)
	if err != nil {
		return err
	}
	defer rows.Close()
	type dev struct{ id, name string }
	var found []dev
	for rows.Next() {
		var d dev
		if err := rows.Scan(&d.id, &d.name); err != nil {
			return err
		}
		found = append(found, d)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	for _, d := range found {
		if _, err := s.Pool.Exec(ctx, "UPDATE devices SET status = 'offline' WHERE id = $1", d.id); err != nil {
			return err
		}
		// C4: kabari webhook pemilik device (jika terdaftar)
		jobWebhookOffline(ctx, s, d.id, d.name, true)
		recent, err := jobCount(ctx, s,
			"SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = 'device_offline' AND ts >= now() - interval '6 hours'", d.id)
		if err != nil {
			return err
		}
		if recent == 0 {
			delivered := notifyDeviceEvent(ctx, s, d.id, jobEvOffline, "tidak ada data > 15 menit").Delivered
			if _, err := s.Pool.Exec(ctx,
				"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'device_offline','critical',$3,$4)",
				genID(), d.id, "Gateway offline — tidak ada data lebih dari 15 menit.", delivered); err != nil {
				return err
			}
		}
	}
	return nil
}

// Expiry sweep: langganan lewat → expired + alert + Telegram admin
func jobSweepExpiry(ctx context.Context, s *AppState) error {
	rows, err := s.Pool.Query(ctx,
		"SELECT s.id, s.device_id, d.name FROM subscriptions s JOIN devices d ON d.id = s.device_id WHERE s.status = 'active' AND s.expires_at < now()")
	if err != nil {
		return err
	}
	defer rows.Close()
	type sub struct{ id, deviceID, name string }
	var found []sub
	for rows.Next() {
		var r sub
		if err := rows.Scan(&r.id, &r.deviceID, &r.name); err != nil {
			return err
		}
		found = append(found, r)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	for _, r := range found {
		if _, err := s.Pool.Exec(ctx,
			"UPDATE subscriptions SET status = 'expired', updated_at = now() WHERE id = $1", r.id); err != nil {
			return err
		}
		// C4: kabari webhook pemilik device
		if owner, err := jobScalarOpt(ctx, s, "SELECT owner_user_id FROM devices WHERE id = $1", r.deviceID); err == nil && owner != nil {
			webhookEnqueue(ctx, s, *owner, jobEvSubExpired, Obj{
				"event":  "subscription_expired",
				"time":   iso(time.Now().UTC()),
				"device": r.deviceID,
				"name":   r.name,
			})
		}
		recent, err := jobCount(ctx, s,
			"SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = 'subscription_expired' AND ts >= now() - interval '12 hours'", r.deviceID)
		if err != nil {
			return err
		}
		if recent == 0 {
			notifyAdmins(ctx, s, jobEvSubExpired, r.name, "HTTP 402 aktif", true)
			if _, err := s.Pool.Exec(ctx,
				"INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'subscription_expired','critical',$3)",
				genID(), r.deviceID, "Langganan kedaluwarsa — ingest ditolak (HTTP 402). Gateway masuk mode buffer offline."); err != nil {
				return err
			}
		}
	}
	return nil
}

// Reminder H-7 / H-1 (DR-19) — jam 08:00 WIB, sekali per hari.
// P1-9: `delivered` diisi dari hasil kirim Telegram, bukan selalu true.
func jobSweepReminders(ctx context.Context, s *AppState) error {
	nowWib := time.Now().UTC().Add(7 * time.Hour)
	if nowWib.Hour() != 8 {
		return nil
	}
	date := jakartaDayString(time.Now().UTC())
	done, err := jobScalarOpt(ctx, s, "SELECT value FROM app_settings WHERE key = 'reminder_done'")
	if err != nil {
		return err
	}
	if done != nil && *done == date {
		return nil
	}
	now := time.Now().UTC()
	in7 := now.Add(7 * 24 * time.Hour)
	rows, err := s.Pool.Query(ctx,
		"SELECT s.device_id, d.name, s.expires_at, COALESCE(s.plan,'custom') FROM subscriptions s JOIN devices d ON d.id = s.device_id WHERE s.status = 'active' AND s.expires_at >= $1 AND s.expires_at <= $2",
		now, in7)
	if err != nil {
		return err
	}
	type rem struct {
		deviceID, name, plan string
		expiresAt            time.Time
	}
	defer rows.Close()
	var found []rem
	for rows.Next() {
		var r rem
		if err := rows.Scan(&r.deviceID, &r.name, &r.expiresAt, &r.plan); err != nil {
			return err
		}
		found = append(found, r)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	for _, r := range found {
		daysLeft := int64(math.Ceil(float64(r.expiresAt.Sub(now).Milliseconds()) / 86400_000.0))
		isTrial := r.plan == "trial"
		wanted := (isTrial && (daysLeft == 3 || daysLeft == 1)) || (!isTrial && (daysLeft == 7 || daysLeft == 1))
		if !wanted {
			continue
		}
		alertType := "subscription_reminder"
		if isTrial {
			alertType = "trial_reminder"
		}
		dupe, err := jobCount(ctx, s,
			"SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = $2 AND ts >= now() - interval '20 hours' AND message LIKE $3",
			r.deviceID, alertType, "%H-"+strconv.FormatInt(daysLeft, 10)+"%")
		if err != nil {
			return err
		}
		if dupe > 0 {
			continue
		}
		var msg string
		switch {
		case isTrial && daysLeft == 3:
			msg = "Masa trial berakhir dalam 3 hari (H-3)."
		case isTrial:
			msg = "Masa trial berakhir BESOK (H-1)."
		case daysLeft == 7:
			msg = "Langganan berakhir dalam 7 hari (H-7)."
		default:
			msg = "Langganan berakhir BESOK (H-1)."
		}
		sent, total := notifyAdmins(ctx, s, jobEvSubReminder, r.name, msg, false)
		nextStep := "Perpanjang dari Panel Admin → Kelola Perangkat."
		if isTrial {
			nextStep = "Aktifkan paket dari halaman Langganan."
		}
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,$3,'warning',$4,$5)",
			genID(), r.deviceID, alertType, msg+" "+nextStep, total > 0 && sent > 0); err != nil {
			return err
		}
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO app_settings (key, value) VALUES ('reminder_done', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
		date); err != nil {
		return err
	}
	return nil
}

// Command sweep: pending/sent > 5 menit → expired + rollback desired (P0-6)
func jobSweepCommands(ctx context.Context, s *AppState) error {
	rows, err := s.Pool.Query(ctx,
		"UPDATE commands SET status = 'expired', result_detail = 'Device tidak mengambil/mengonfirmasi perintah dalam 5 menit.' WHERE status IN ('pending','sent') AND created_at < now() - interval '5 minutes' RETURNING device_id, key")
	if err != nil {
		return err
	}
	type cmd struct {
		deviceID string
		key      *string
	}
	defer rows.Close()
	var found []cmd
	for rows.Next() {
		var c cmd
		if err := rows.Scan(&c.deviceID, &c.key); err != nil {
			return err
		}
		found = append(found, c)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	for _, c := range found {
		if c.key != nil {
			_, _ = s.Pool.Exec(ctx,
				"UPDATE device_settings SET desired = (COALESCE(desired::jsonb,'{}'::jsonb) - $2)::text WHERE device_id = $1",
				c.deviceID, *c.key)
		}
	}
	return nil
}

// Sinkronisasi cuaca harian (P1-1): pastikan weatherCondition terisi utk hari ini & kemarin
// ponytail: korelasi via subquery di SET — target UPDATE (`de`) dilarang direferensikan
// dari klausa FROM/JOIN di Postgres ("invalid reference to FROM-clause entry").
func jobSinkDailyWeather(ctx context.Context, s *AppState) error {
	_, err := s.Pool.Exec(ctx,
		"UPDATE daily_energy de SET weather_condition = COALESCE((SELECT w.condition FROM weather_days w JOIN devices dv ON dv.id = de.device_id WHERE w.loc_key = dv.loc_key AND w.day = to_char(de.day, 'YYYY-MM-DD')), '-'), cloud_pct = COALESCE((SELECT w.cloud_pct FROM weather_days w JOIN devices dv ON dv.id = de.device_id WHERE w.loc_key = dv.loc_key AND w.day = to_char(de.day, 'YYYY-MM-DD')), 50) WHERE de.day IN ((now() + interval '7 hours')::date, (now() + interval '7 hours')::date - 1)")
	return err
}

// Cleanup: dedupe payload > 7 hari + sesi kedaluwarsa + map in-memory basi
func jobCleanupTables(ctx context.Context, s *AppState) error {
	if _, err := s.Pool.Exec(ctx, "DELETE FROM ingest_dedupe WHERE ts < now() - interval '7 days'"); err != nil {
		return err
	}
	if _, err := s.Pool.Exec(ctx, "DELETE FROM sessions WHERE expires_at < now()"); err != nil {
		return err
	}
	cleanupDedup(s)

	// map rate-limit ingest: buang entri window lama
	{
		win := uint64(nowMs() / 60_000)
		var keep uint64
		if win >= 2 {
			keep = win - 2 // Rust saturating_sub(2)
		}
		s.mu.Lock()
		for k, e := range s.ingestRL {
			if e.Window < keep {
				delete(s.ingestRL, k)
			}
		}
		s.mu.Unlock()
	}
	return nil
}

// / Pemicu manual sweep offline (admin jobs/run "offline") — juga dipakai uji e2e.
// / Bila `deviceIDs` diisi, device tersebut DIPAKSA offline (simulasi gateway
// / mati): status, alert, Telegram, dan webhook device_offline dijalankan
// / lewat jalur yang sama dengan sweep otomatis.
func runOfflineSweep(ctx context.Context, s *AppState, deviceIDs []string) error {
	for _, id := range deviceIDs {
		name, err := jobScalarOpt(ctx, s, "SELECT name FROM devices WHERE id = $1", id)
		if err != nil {
			return err
		}
		if name == nil {
			continue
		}
		if err := jobForceOfflineOne(ctx, s, id, *name); err != nil {
			return err
		}
	}
	if len(deviceIDs) == 0 {
		return jobSweepOffline(ctx, s)
	}
	return nil
}

func jobForceOfflineOne(ctx context.Context, s *AppState, id, name string) error {
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET status = 'offline' WHERE id = $1", id); err != nil {
		return err
	}
	// C4: webhook pemilik device (jika terdaftar); manual path: last_seen = nil (Rust)
	jobWebhookOffline(ctx, s, id, name, false)
	delivered := notifyDeviceEvent(ctx, s, id, jobEvOffline, "dipaksa offline (pemicu manual)").Delivered
	_, err := s.Pool.Exec(ctx,
		"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'device_offline','critical',$3,$4)",
		genID(), id, "Gateway offline — pemicu manual admin.", delivered)
	return err
}
