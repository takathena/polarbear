// Background jobs — port dari src/instrumentation.ts v1, tick tiap 60 detik.
// Retensi readings & hourly TIDAK di sini — ditangani kebijakan TimescaleDB
// (add_retention_policy) di migrasi.
use crate::state::AppState;
use chrono::{Datelike, Timelike, Utc};
use std::sync::Arc;

const OFFLINE_AFTER_MIN: i64 = 15;

pub async fn run_jobs(state: Arc<AppState>) {
    if !state.cfg.jobs_enabled {
        tracing::info!("[jobs] DISABLE_JOBS=1 — job latar belakang mati");
        return;
    }
    tracing::info!("[jobs] background jobs started (60s tick)");
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        interval.tick().await; // tick pertama langsung
        loop {
            interval.tick().await;
            tick(&state).await;
        }
    });
}

async fn tick(state: &AppState) {
    *state.last_job_tick.lock().unwrap() = crate::auth::now_ms();
    if let Err(e) = tick_inner(state).await {
        tracing::error!("job tick error: {e}");
    }
}

async fn tick_inner(state: &AppState) -> Result<(), sqlx::Error> {
    sweep_offline(state).await?;
    sweep_expiry(state).await?;
    sweep_commands(state).await?;
    sweep_reminders(state).await?;
    sink_daily_weather(state).await?;
    cleanup_tables(state).await?;

    // cuaca: menit ke-7 setiap jam (seperti v1)
    let minute = Utc::now().minute();
    if minute % 60 == 7 {
        let ok = crate::weather::refresh_all_weather(state).await;
        tracing::info!("[jobs] cuaca refreshed untuk {ok} lokasi");
    }

    // ---------- fitur baru v1.1 ----------
    // B3 notifikasi pintar: menit ke-10 setiap jam (aturan jam-harian di dalam)
    if minute % 60 == 10 {
        match crate::smart::run_smart_checks(state).await {
            Ok(s) => tracing::info!("[jobs][smart] checked={} delivered={}", s.checked, s.delivered),
            Err(e) => tracing::warn!("[jobs][smart] gagal: {e}"),
        }
    }
    // C4 webhook retry: setiap tick
    if let Ok(s) = crate::webhook::process_pending(state).await {
        if s.tried > 0 {
            tracing::info!("[jobs][webhook] tried={} delivered={}", s.tried, s.delivered);
        }
    }
    // A3 broadcast antrean: 1 antrean per tick
    if let Ok(Some(bid)) = next_queued_broadcast(state).await {
        if let Ok(r) = crate::routes::x_tahap2::process_broadcast(state, &bid).await {
            tracing::info!("[jobs][broadcast] {bid}: {r}");
        }
    }
    // C1 bot polling getUpdates: setiap tick
    if let Ok(n) = crate::bot::poll_all(state).await {
        if n > 0 {
            tracing::info!("[jobs][bot] {n} pesan ditangani");
        }
    }
    // B2 gamifikasi harian jam 21:00 WIB
    let wib = Utc::now() + chrono::Duration::hours(crate::util::JKT_HOURS);
    if wib.hour() == 21 {
        let date = wib.format("%Y-%m-%d").to_string();
        let done: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'gamify_done'")
            .fetch_optional(&state.pool).await?.flatten();
        if done.as_deref() != Some(date.as_str()) {
            if let Ok(v) = crate::routes::x_tahap2::gamify_job(state).await {
                tracing::info!("[jobs][gamify] {v}");
            }
            sqlx::query("INSERT INTO app_settings (key, value) VALUES ('gamify_done', $1) \
                         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value")
                .bind(&date).execute(&state.pool).await?;
        }
    }
    // B1 laporan bulanan: tanggal 1, jam 08:05 WIB
    if wib.day() == 1 && wib.hour() == 8 && wib.minute() >= 5 {
        let date = wib.format("%Y-%m-%d").to_string();
        let done: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'report_done'")
            .fetch_optional(&state.pool).await?.flatten();
        if done.as_deref() != Some(date.as_str()) {
            if let Ok(v) = crate::routes::x_tahap2::send_monthly_reports(state).await {
                tracing::info!("[jobs][reports] {v}");
            }
            sqlx::query("INSERT INTO app_settings (key, value) VALUES ('report_done', $1) \
                         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value")
                .bind(&date).execute(&state.pool).await?;
        }
    }
    Ok(())
}

async fn next_queued_broadcast(state: &AppState) -> Result<Option<String>, sqlx::Error> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM broadcasts WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1",
    )
    .fetch_optional(&state.pool)
    .await?
    .flatten())
}

// Offline sweep: 15 menit tanpa data → offline + alert (dedup 6 jam)
async fn sweep_offline(state: &AppState) -> Result<(), sqlx::Error> {
    let cutoff = Utc::now() - chrono::Duration::minutes(OFFLINE_AFTER_MIN);
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, name FROM devices WHERE status = 'online' AND (last_seen_at IS NULL OR last_seen_at < $1)",
    )
    .bind(cutoff)
    .fetch_all(&state.pool)
    .await?;
    for (id, name) in rows {
        sqlx::query("UPDATE devices SET status = 'offline' WHERE id = $1")
            .bind(&id)
            .execute(&state.pool)
            .await?;
        // C4: kabari webhook pemilik device (jika terdaftar)
        if let Ok(Some(owner)) = sqlx::query_scalar::<_, Option<String>>(
            "SELECT owner_user_id FROM devices WHERE id = $1",
        )
        .bind(&id)
        .fetch_optional(&state.pool)
        .await
        .map(|v| v.flatten())
        {
            let last_seen: Option<String> = sqlx::query_scalar(
                "SELECT to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM devices WHERE id = $1",
            )
            .bind(&id)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten()
            .flatten();
            crate::webhook::enqueue(
                state,
                &owner,
                crate::webhook::EV_DEVICE_OFFLINE,
                crate::webhook::payload_device_offline(&id, &name, last_seen),
            )
            .await;
        }
        let recent: i64 = sqlx::query_scalar(
            "SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = 'device_offline' AND ts >= now() - interval '6 hours'",
        )
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
        if recent == 0 {
            let delivered = crate::notify::notify_device_event(state, &id, crate::notify::EV_OFFLINE, "tidak ada data > 15 menit").await.delivered;
            sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'device_offline','critical',$3,$4)",
            )
            .bind(crate::util::gen_id())
            .bind(&id)
            .bind("Gateway offline — tidak ada data lebih dari 15 menit.")
            .bind(delivered)
            .execute(&state.pool)
            .await?;
        }
        let _ = name;
    }
    Ok(())
}

// Expiry sweep: langganan lewat → expired + alert + Telegram admin
async fn sweep_expiry(state: &AppState) -> Result<(), sqlx::Error> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT s.id, s.device_id, d.name FROM subscriptions s JOIN devices d ON d.id = s.device_id \
         WHERE s.status = 'active' AND s.expires_at < now()",
    )
    .fetch_all(&state.pool)
    .await?;
    for (sub_id, device_id, device_name) in rows {
        sqlx::query("UPDATE subscriptions SET status = 'expired', updated_at = now() WHERE id = $1")
            .bind(&sub_id)
            .execute(&state.pool)
            .await?;
        // C4: kabari webhook pemilik device
        if let Ok(Some(owner)) = sqlx::query_scalar::<_, Option<String>>(
            "SELECT owner_user_id FROM devices WHERE id = $1",
        )
        .bind(&device_id)
        .fetch_optional(&state.pool)
        .await
        .map(|v| v.flatten())
        {
            crate::webhook::enqueue(
                state,
                &owner,
                crate::webhook::EV_SUB_EXPIRED,
                serde_json::json!({
                    "event": "subscription_expired",
                    "time": crate::util::iso(Utc::now()),
                    "device": device_id,
                    "name": device_name,
                }),
            )
            .await;
        }
        let recent: i64 = sqlx::query_scalar(
            "SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = 'subscription_expired' AND ts >= now() - interval '12 hours'",
        )
        .bind(&device_id)
        .fetch_one(&state.pool)
        .await?;
        if recent == 0 {
            crate::notify::notify_admins(state, crate::notify::EV_SUB_EXPIRED, &device_name, "HTTP 402 aktif", true).await;
            sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'subscription_expired','critical',$3)",
            )
            .bind(crate::util::gen_id())
            .bind(&device_id)
            .bind("Langganan kedaluwarsa — ingest ditolak (HTTP 402). Gateway masuk mode buffer offline.")
            .execute(&state.pool)
            .await?;
        }
    }
    Ok(())
}

// Reminder H-7 / H-1 (DR-19) — jam 08:00 WIB, sekali per hari.
// P1-9: `delivered` diisi dari hasil kirim Telegram, bukan selalu true.
async fn sweep_reminders(state: &AppState) -> Result<(), sqlx::Error> {
    let now_wib = Utc::now() + chrono::Duration::hours(7);
    if now_wib.hour() != 8 {
        return Ok(());
    }
    let date = now_wib.format("%Y-%m-%d").to_string();
    let done: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'reminder_done'")
        .fetch_optional(&state.pool)
        .await?;
    if done.as_deref() == Some(date.as_str()) {
        return Ok(());
    }
    let now = Utc::now();
    let in7 = now + chrono::Duration::hours(24 * 7);
    let rows: Vec<(String, String, chrono::DateTime<Utc>, String)> = sqlx::query_as(
        "SELECT s.device_id, d.name, s.expires_at, COALESCE(s.plan,'custom') \
         FROM subscriptions s JOIN devices d ON d.id = s.device_id \
         WHERE s.status = 'active' AND s.expires_at >= $1 AND s.expires_at <= $2",
    )
    .bind(now)
    .bind(in7)
    .fetch_all(&state.pool)
    .await?;
    for (device_id, device_name, expires_at, plan) in rows {
        let days_left = ((expires_at - now).num_milliseconds() as f64 / 86400_000.0).ceil() as i64;
        let is_trial = plan == "trial";
        let wanted = if is_trial {
            days_left == 3 || days_left == 1
        } else {
            days_left == 7 || days_left == 1
        };
        if !wanted {
            continue;
        }
        let alert_type = if is_trial { "trial_reminder" } else { "subscription_reminder" };
        let dupe: i64 = sqlx::query_scalar(
            "SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = $2 \
             AND ts >= now() - interval '20 hours' AND message LIKE $3",
        )
        .bind(&device_id)
        .bind(alert_type)
        .bind(format!("%H-{days_left}%"))
        .fetch_one(&state.pool)
        .await?;
        if dupe > 0 {
            continue;
        }
        let msg = if is_trial {
            if days_left == 3 {
                "Masa trial berakhir dalam 3 hari (H-3).".to_string()
            } else {
                "Masa trial berakhir BESOK (H-1).".to_string()
            }
        } else if days_left == 7 {
            "Langganan berakhir dalam 7 hari (H-7).".to_string()
        } else {
            "Langganan berakhir BESOK (H-1).".to_string()
        };
        let (sent, total) = crate::notify::notify_admins(state, crate::notify::EV_SUB_REMINDER, &device_name, &msg, false).await;
        let next_step = if is_trial {
            "Aktifkan paket dari halaman Langganan."
        } else {
            "Perpanjang dari Panel Admin → Kelola Perangkat."
        };
        sqlx::query(
            "INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,$3,'warning',$4,$5)",
        )
        .bind(crate::util::gen_id())
        .bind(&device_id)
        .bind(alert_type)
        .bind(format!("{msg} {next_step}"))
        .bind(total > 0 && sent > 0)
        .execute(&state.pool)
        .await?;
    }
    sqlx::query(
        "INSERT INTO app_settings (key, value) VALUES ('reminder_done', $1) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .bind(&date)
    .execute(&state.pool)
    .await?;
    Ok(())
}

// Command sweep: pending/sent > 5 menit → expired + rollback desired (P0-6)
async fn sweep_commands(state: &AppState) -> Result<(), sqlx::Error> {
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "UPDATE commands SET status = 'expired', \
           result_detail = 'Device tidak mengambil/mengonfirmasi perintah dalam 5 menit.' \
         WHERE status IN ('pending','sent') AND created_at < now() - interval '5 minutes' \
         RETURNING device_id, key",
    )
    .fetch_all(&state.pool)
    .await?;
    for (device_id, key) in rows {
        if let Some(k) = key {
            let _ = sqlx::query(
                "UPDATE device_settings SET desired = (COALESCE(desired::jsonb,'{}'::jsonb) - $2)::text WHERE device_id = $1",
            )
            .bind(&device_id)
            .bind(&k)
            .execute(&state.pool)
            .await;
        }
    }
    Ok(())
}

// Sinkronisasi cuaca harian (P1-1): pastikan weatherCondition terisi utk hari ini & kemarin
// ponytail: korelasi via subquery di SET — target UPDATE (`de`) dilarang direferensikan
// dari klausa FROM/JOIN di Postgres ("invalid reference to FROM-clause entry").
async fn sink_daily_weather(state: &AppState) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE daily_energy de SET \
           weather_condition = COALESCE((SELECT w.condition FROM weather_days w JOIN devices dv ON dv.id = de.device_id \
             WHERE w.loc_key = dv.loc_key AND w.day = to_char(de.day, 'YYYY-MM-DD')), '-'), \
           cloud_pct = COALESCE((SELECT w.cloud_pct FROM weather_days w JOIN devices dv ON dv.id = de.device_id \
             WHERE w.loc_key = dv.loc_key AND w.day = to_char(de.day, 'YYYY-MM-DD')), 50) \
         WHERE de.day IN ((now() + interval '7 hours')::date, (now() + interval '7 hours')::date - 1)",
    )
    .execute(&state.pool)
    .await?;
    Ok(())
}

// Cleanup: dedupe payload > 7 hari + sesi kedaluwarsa + map in-memory basi
async fn cleanup_tables(state: &AppState) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM ingest_dedupe WHERE ts < now() - interval '7 days'")
        .execute(&state.pool)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE expires_at < now()")
        .execute(&state.pool)
        .await?;
    crate::notify::cleanup_dedup(state);

    // map rate-limit ingest: buang entri window lama
    {
        let now = crate::auth::now_ms();
        let win = (now / 60_000) as u64;
        let mut map = state.ingest_rl.lock().unwrap();
        map.retain(|_, (_, w)| *w >= win.saturating_sub(2));
    }
    Ok(())
}

/// Pemicu manual sweep offline (admin jobs/run "offline") — juga dipakai uji e2e.
/// Bila `device_ids` diisi, device tersebut DIPAKSA offline (simulasi gateway
/// mati): status, alert, Telegram, dan webhook device_offline dijalankan
/// lewat jalur yang sama dengan sweep otomatis.
pub async fn run_offline_sweep(state: &AppState, device_ids: &[String]) -> Result<(), sqlx::Error> {
    for id in device_ids {
        let name: Option<String> = sqlx::query_scalar("SELECT name FROM devices WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?
            .flatten();
        let Some(name) = name else { continue };
        force_offline_one(state, id, &name).await?;
    }
    if device_ids.is_empty() {
        sweep_offline(state).await?;
    }
    Ok(())
}

async fn force_offline_one(state: &AppState, id: &str, name: &str) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE devices SET status = 'offline' WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    // C4: webhook pemilik device (jika terdaftar)
    if let Ok(Some(owner)) = sqlx::query_scalar::<_, Option<String>>(
        "SELECT owner_user_id FROM devices WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await
    .map(|v| v.flatten())
    {
        crate::webhook::enqueue(
            state,
            &owner,
            crate::webhook::EV_DEVICE_OFFLINE,
            crate::webhook::payload_device_offline(id, name, None),
        )
        .await;
    }
    let delivered = crate::notify::notify_device_event(state, id, crate::notify::EV_OFFLINE, "dipaksa offline (pemicu manual)").await.delivered;
    sqlx::query(
        "INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'device_offline','critical',$3,$4)",
    )
    .bind(crate::util::gen_id())
    .bind(id)
    .bind("Gateway offline — pemicu manual admin.")
    .bind(delivered)
    .execute(&state.pool)
    .await?;
    Ok(())
}
