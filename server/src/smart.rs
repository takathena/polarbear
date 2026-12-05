// B3 Notifikasi Pintar — lima aturan diperiksa job otomatis (FEATURE-PLAN B3).
// Anti-banjir pesan: maksimal 1x per jenis per hari WIB (tabel notification_log,
// persisten antar-restart) + saklar per user (notification_prefs).
// Semua pesan hanya terkirim bila user: (a) punya bot token, (b) punya chat
// terhubung (telegram_links C1, fallback users.chat_id), (c) pref aturan ON.
use crate::state::AppState;
use chrono::{Duration, Timelike, Utc};

pub const RULES: [&str; 5] = ["morning", "pv_anomaly", "night_load", "battery", "good_news"];

pub struct SmartSummary {
    pub checked: usize,
    pub attempts: Vec<(String, String)>, // (device, rule) yang layak dikirim
    pub delivered: usize,
}

struct Target {
    user_id: String,
    locale: String,
    bot: Option<String>,
    chat: Option<String>,
    morning: bool,
    pv_anomaly: bool,
    night_load: bool,
    battery: bool,
    good_news: bool,
}

fn cond_id(cond: &str) -> &'static str {
    match cond {
        "clear" => "cerah",
        "partly" => "berawan sebagian",
        "cloudy" => "berawan",
        "rain" => "hujan",
        _ => "cuaca normal",
    }
}

fn fmt_kwh(v: f64) -> String {
    format!("{:.1}", v).replace('.', ",")
}

/// Jalankan pemeriksaan semua aturan untuk semua device bercakap Telegram.
pub async fn run_smart_checks(state: &AppState) -> Result<SmartSummary, sqlx::Error> {
    let now = Utc::now();
    let wib = now + Duration::hours(crate::util::JKT_HOURS);
    let day = crate::util::jakarta_day_str(now);

    // device milik user (owner) — sumber target pesan
    let devices: Vec<(String, String, String, Option<serde_json::Value>)> = sqlx::query_as(
        "SELECT d.id, d.name, d.owner_user_id, d.alert_config FROM devices d \
         WHERE d.owner_user_id IS NOT NULL",
    )
    .fetch_all(&state.pool)
    .await?;

    let mut summary = SmartSummary { checked: 0, attempts: vec![], delivered: 0 };

    for (device_id, device_name, owner, alert_cfg) in &devices {
        let Some(row) = target_for(state, &owner).await? else { continue };
        summary.checked += 1;

        // ---- Aturan 1: selamat pagi (jam 07:30-07:59 WIB) ----
        if row.morning && wib.hour() == 7 && wib.minute() >= 30 {
            let pred = morning_prediction(state, device_id).await?;
            if send_once(
                state, &row, "morning", &day, &device_name,
                &format!("Selamat pagi! Prediksi produksi hari ini ± {} kWh ({}).", fmt_kwh(pred), today_condition(state, device_id).await),
            ).await {
            summary.delivered += 1;
        }
            summary.attempts.push((device_name.clone(), "morning".into()));
        }

        // ---- Aturan 2: PV aneh-menetek (jam >= 10 WIB, ada pembanding) ----
        if row.pv_anomaly && wib.hour() >= 10 {
            if let Some((today_pv, baseline, cond)) = pv_anomaly(state, device_id).await? {
                if baseline >= 1.0 && today_pv < 0.7 * baseline {
                    if send_once(
                        state, &row, "pv_anomaly", &day, &device_name,
                        &format!(
                            "PV hari ini (s.d. jam {:02}:{:02}) {} kWh — {:.0}% dari biasanya pada cuaca serupa ({}).\nKemungkinan: panel kotor / tertutup awan tebal.\nBila besok masih rendah, cek pembersihan panel.",
                            wib.hour(), wib.minute(), fmt_kwh(today_pv), 100.0 * today_pv / baseline, cond_id(&cond),
                        ),
                    ).await {
            summary.delivered += 1;
        }
                    summary.attempts.push((device_name.clone(), "pv_anomaly".into()));
                }
            }
        }

        // ---- Aturan 3: beban malam aneh (jam >= 6 WIB) ----
        if row.night_load && wib.hour() >= 6 {
            if let Some((night, baseline)) = night_load(state, device_id).await? {
                if baseline >= 0.3 && night > 1.25 * baseline {
                    if send_once(
                        state, &row, "night_load", &day, &device_name,
                        &format!(
                            "Ada pemakaian tidak biasa malam ini: {} kWh (biasanya {:.1} kWh).\nAda alat yang lupa dimatikan?",
                            fmt_kwh(night), baseline,
                        ),
                    ).await {
            summary.delivered += 1;
        }
                    summary.attempts.push((device_name.clone(), "night_load".into()));
                }
            }
        }

        // ---- Aturan 4: baterai sering terkeringkatan (3x/24 jam) ----
        if row.battery {
            let low_pct = alert_cfg
                .as_ref()
                .and_then(|v| v.get("low_soc_pct"))
                .and_then(|x| x.as_f64())
                .unwrap_or(20.0);
            let hits: i64 = sqlx::query_scalar(
                "SELECT COUNT(1) FROM readings WHERE device_id = $1 AND soc < $2 AND ts >= now() - interval '24 hours'",
            )
            .bind(device_id)
            .bind(low_pct)
            .fetch_one(&state.pool)
            .await?;
            if hits >= 3 {
                if send_once(
                    state, &row, "battery", &day, &device_name,
                    &format!(
                        "Baterai menembus ambang {:.0}% sebanyak {} kali dalam 24 jam terakhir.\nSaran: cek beban yang menyala terus / kapasitas baterai.",
                        low_pct, hits,
                    ),
                ).await {
            summary.delivered += 1;
        }
                summary.attempts.push((device_name.clone(), "battery".into()));
            }
        }

        // ---- Aturan 5: kabar bagus (target harian tercapai) ----
        if row.good_news && wib.hour() >= 11 && wib.hour() <= 20 {
            let (goal, _) = crate::gamify::effective_goal(state, device_id).await?;
            let daily_target = goal / 30.0;
            let today_hemat: Option<f64> = sqlx::query_scalar(
                "SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 AND day = (now() + interval '7 hours')::date",
            )
            .bind(device_id)
            .fetch_optional(&state.pool)
            .await?
            .flatten();
            if let Some(h) = today_hemat {
                if daily_target > 0.0 && h >= daily_target {
                    if send_once(
                        state, &row, "good_news", &day, &device_name,
                        &format!(
                            "Kabar bagus! Target harian ({}) sudah tercapai jam {:02}:{:02} — hemat {} kWh hari ini.\nMantap, pertahankan!",
                            fmt_kwh(daily_target), wib.hour(), wib.minute(), fmt_kwh(h),
                        ),
                    ).await {
            summary.delivered += 1;
        }
                    summary.attempts.push((device_name.clone(), "good_news".into()));
                }
            }
        }
    }
    Ok(summary)
}

async fn target_for(state: &AppState, owner: &str) -> Result<Option<Target>, sqlx::Error> {
    let u: Option<(String, String, Option<String>, Option<String>, bool)> = sqlx::query_as(
        "SELECT id, locale, bot_token, chat_id, telegram_enabled FROM users WHERE id = $1 AND is_active = true",
    )
    .bind(owner)
    .fetch_optional(&state.pool)
    .await?;
    let Some((user_id, locale, bot, chat, _en)) = u else { return Ok(None) };
    // chat prioritas: telegram_links (C1) → users.chat_id
    let linked: Option<String> =
        sqlx::query_scalar("SELECT chat_id FROM telegram_links WHERE user_id = $1")
            .bind(&user_id)
            .fetch_optional(&state.pool)
            .await?
            .flatten();
    let chat = linked.or(chat);
    if bot.as_deref().map(|b| b.is_empty()).unwrap_or(true) || chat.is_none() {
        return Ok(None);
    }
    let prefs = sqlx::query_as::<_, (bool, bool, bool, bool, bool)>(
        "SELECT morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on \
         FROM notification_prefs WHERE user_id = $1",
    )
    .bind(&user_id)
    .fetch_optional(&state.pool)
    .await?;
    Ok(Some(match prefs {
        Some((m, pv, nl, bat, gn)) => Target {
            user_id, locale, bot, chat,
            morning: m, pv_anomaly: pv, night_load: nl, battery: bat, good_news: gn,
        },
        None => Target {
            user_id, locale, bot, chat,
            morning: false, pv_anomaly: true, night_load: true, battery: true, good_news: true,
        },
    }))
}

/// Kirim sekali per (user, rule, hari WIB). Mengembalikan true bila pesan benar
/// terkirim (API Telegram OK) — gagal kirim TIDAK dicatat, jadi besok jam sama
/// dicoba lagi (tidak ada kabar hilang selamanya).
async fn send_once(
    state: &AppState,
    t: &Target,
    rule: &str,
    day: &str,
    device_label: &str,
    text: &str,
) -> bool {
    let already: Option<String> =
        sqlx::query_scalar("SELECT day FROM notification_log WHERE user_id = $1 AND rule = $2")
            .bind(&t.user_id)
            .bind(rule)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
    if already.as_deref() == Some(day) {
        return false;
    }
    let bot = t.bot.clone().unwrap_or_default();
    let chat = t.chat.clone().unwrap_or_default();
    let full = format!("[ PolarBear · {device_label} ]\n{text}");
    let delivered = crate::notify::send_telegram(state, &bot, &chat, &full).await;
    if delivered {
        let _ = sqlx::query(
            "INSERT INTO notification_log (user_id, rule, day) VALUES ($1,$2,$3) \
             ON CONFLICT (user_id, rule) DO UPDATE SET day = EXCLUDED.day, sent_at = now()",
        )
        .bind(&t.user_id)
        .bind(rule)
        .bind(day)
        .execute(&state.pool)
        .await;
    }
    delivered
}

/// Prediksi pagi: rata-rata pv_kwh 7 hari terakhir.
async fn morning_prediction(state: &AppState, device_id: &str) -> Result<f64, sqlx::Error> {
    let v: Option<f64> = sqlx::query_scalar(
        "SELECT AVG(pv_kwh) FROM daily_energy WHERE device_id = $1 \
         AND day >= (now() + interval '7 hours')::date - interval '7 days' AND day < (now() + interval '7 hours')::date",
    )
    .bind(device_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(v.unwrap_or(0.0))
}

async fn today_condition(state: &AppState, device_id: &str) -> String {
    let v: Option<String> = sqlx::query_scalar(
        "SELECT COALESCE(de.weather_condition, '-') FROM daily_energy de \
         WHERE de.device_id = $1 AND de.day = (now() + interval '7 hours')::date",
    )
    .bind(device_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    cond_id(&v.unwrap_or_else(|| "-".into())).to_string()
}

/// (pv hari ini, baseline rata-rata hari-berserupa 14 hari, kondisi hari ini)
async fn pv_anomaly(state: &AppState, device_id: &str) -> Result<Option<(f64, f64, String)>, sqlx::Error> {
    let today = sqlx::query_as::<_, (f64, String)>(
        "SELECT pv_kwh, weather_condition FROM daily_energy \
         WHERE device_id = $1 AND day = (now() + interval '7 hours')::date",
    )
    .bind(device_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((today_pv, cond)) = today else { return Ok(None) };
    let baseline: Option<f64> = sqlx::query_scalar(
        "SELECT AVG(pv_kwh) FROM daily_energy WHERE device_id = $1 \
         AND weather_condition = $2 AND pv_kwh > 0 \
         AND day >= (now() + interval '7 hours')::date - interval '14 days' \
         AND day < (now() + interval '7 hours')::date",
    )
    .bind(device_id)
    .bind(&cond)
    .fetch_one(&state.pool)
    .await?;
    Ok(baseline.map(|b| (today_pv, b, cond)))
}

/// (beban malam terakhir kWh, baseline rata-rata 7 malam sebelumnya)
/// Malam = 22:00 kemarin WIB s.d. 06:00 hari ini WIB.
async fn night_load(state: &AppState, device_id: &str) -> Result<Option<(f64, f64)>, sqlx::Error> {
    // Malam terakhir mencakup dua tanggal WIB (kemarin 22:00 - hari ini 06:00)
    let night: f64 = sqlx::query_scalar(&format!(
        "SELECT COALESCE(SUM(load_wh),0)/1000.0 FROM readings WHERE device_id = $1 \
         AND ((ts + interval '7 hours')::time >= TIME '22:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date - INTERVAL '1 day' \
           OR (ts + interval '7 hours')::time < TIME '06:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date)"
    ))
    .bind(device_id)
    .fetch_one(&state.pool)
    .await?;
    let mut baselines: Vec<f64> = vec![];
    for back in 1i64..=7 {
        let v: f64 = sqlx::query_scalar(&format!(
            "SELECT COALESCE(SUM(load_wh),0)/1000.0 FROM readings WHERE device_id = $1 \
             AND ((ts + interval '7 hours')::time >= TIME '22:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date - INTERVAL '{} days' \
               OR (ts + interval '7 hours')::time < TIME '06:00' AND (ts + interval '7 hours')::date = (now() + interval '7 hours')::date - INTERVAL '{} days')",
            back, back.saturating_sub(1)
        ))
        .bind(device_id)
        .fetch_one(&state.pool)
        .await?;
        baselines.push(v);
    }
    let base: Vec<f64> = baselines.into_iter().filter(|v| *v > 0.0).collect();
    let avg = if base.is_empty() {
        0.0
    } else {
        base.iter().sum::<f64>() / base.len() as f64
    };
    Ok(Some((night, avg)))
}
