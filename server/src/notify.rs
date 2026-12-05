// Telegram — port dari src/lib/notify.ts v1 (F-7, DR-27).
// Template dua bahasa dengan placeholder {device}, {detail}, {waktu};
// dedupe per (user+event) 5 menit; delivered=true hanya bila API Telegram OK.
use crate::auth::AuthUser;
use crate::state::AppState;
use std::collections::HashMap;

const DEDUP_MS: i64 = 5 * 60_000;

pub type EventType = &'static str;
pub const EV_FAULT: EventType = "fault";
pub const EV_WARNING: EventType = "warning";
pub const EV_OFFLINE: EventType = "offline";
pub const EV_LOW_SOC: EventType = "low_soc";
pub const EV_HIGH_TEMP: EventType = "high_temp";
pub const EV_OVER_LOAD: EventType = "over_load";
pub const EV_SUB_EXPIRED: EventType = "subscription_expired";
pub const EV_SUB_REMINDER: EventType = "subscription_reminder";
pub const EV_TEST: EventType = "test";
pub const EV_INFO: EventType = "info";

fn template(ev: &str, lang: &str) -> &'static str {
    let en = lang == "en";
    match ev {
        "fault" => if en { "⚠️ FAULT {device}\nCode: {detail}\nTime: {waktu}" } else { "⚠️ FAULT {device}\nKode: {detail}\nWaktu: {waktu}" },
        "warning" => if en { "⚠️ Warning {device}\n{detail}\nTime: {waktu}" } else { "⚠️ Warning {device}\n{detail}\nWaktu: {waktu}" },
        "offline" => if en { "📴 {device} offline\nNo data for > 15 minutes.\nTime: {waktu}" } else { "📴 {device} offline\nTidak ada data > 15 menit.\nWaktu: {waktu}" },
        "low_soc" => if en { "🔋 Low SoC on {device}\n{detail}\nTime: {waktu}" } else { "🔋 SOC rendah di {device}\n{detail}\nWaktu: {waktu}" },
        "high_temp" => if en { "🌡️ High temperature on {device}\n{detail}\nTime: {waktu}" } else { "🌡️ Suhu tinggi di {device}\n{detail}\nWaktu: {waktu}" },
        "over_load" => if en { "⚡ Overload on {device}\n{detail}\nTime: {waktu}" } else { "⚡ Beban berlebih di {device}\n{detail}\nWaktu: {waktu}" },
        "subscription_expired" => if en { "⛔ Subscription for {device} expired.\nIngest rejected (HTTP 402) until renewed." } else { "⛔ Langganan {device} kedaluwarsa.\nIngest ditolak (HTTP 402) sampai diperpanjang." },
        "subscription_reminder" => if en { "⏰ Reminder: {device}\n{detail}\nTime: {waktu}" } else { "⏰ Pengingat: {device}\n{detail}\nWaktu: {waktu}" },
        "test" => if en { "✅ PolarBear Telegram test — {device}\nTime: {waktu}" } else { "✅ Uji Telegram PolarBear — {device}\nWaktu: {waktu}" },
        _ => if en { "ℹ️ {device}: {detail}" } else { "ℹ️ {device}: {detail}" },
    }
}

fn waktu_wib() -> String {
    // Intl.DateTimeFormat("id-ID", dateStyle short, timeStyle short, Asia/Jakarta)
    // contoh: 03/12/2026 08.05 — format mirip cukup untuk tampilan
    let now = chrono::Utc::now() + chrono::Duration::hours(7);
    now.format("%d/%m/%Y %H.%M").to_string()
}

pub async fn send_telegram(
    state: &AppState,
    bot_token: &str,
    chat_id: &str,
    text: &str,
) -> bool {
    if bot_token.is_empty() || chat_id.is_empty() {
        return false;
    }
    let url = format!("https://api.telegram.org/bot{bot_token}/sendMessage");
    let body = serde_json::json!({ "chat_id": chat_id, "text": text, "parse_mode": "" });
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .unwrap_or_else(|_| state.http.clone());
    match http.post(&url).json(&body).send().await {
        Ok(r) => r.status().is_success(),
        Err(_) => false,
    }
}

pub struct NotifyResult {
    pub delivered: bool,
    pub reason: &'static str,
}

pub async fn notify_user(
    state: &AppState,
    user: &AuthUser,
    ev: &str,
    device_label: &str,
    detail: &str,
    force: bool,
) -> NotifyResult {
    let lang = if user.locale == "en" { "en" } else { "id" };
    let text = template(ev, lang)
        .replace("{device}", device_label)
        .replace("{detail}", detail)
        .replace("{waktu}", &waktu_wib());

    if !user.telegramEnabled || user.botToken.is_none() || user.chatId.is_none() {
        return NotifyResult { delivered: false, reason: "no_cfg" };
    }
    let events: Vec<&str> = user
        .telegramEvents
        .split(',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if !force && ev != "test" && !events.contains(&ev) {
        return NotifyResult { delivered: false, reason: "event_off" };
    }
    if !force && ev != "test" {
        let k = format!("{}:{}", user.id, ev);
        let now = crate::auth::now_ms();
        let mut map = state.tg_dedup.lock().unwrap();
        if let Some(last) = map.get(&k) {
            if now - *last < DEDUP_MS {
                return NotifyResult { delivered: false, reason: "dedup" };
            }
        }
        map.insert(k, now);
    }
    let delivered = send_telegram(
        state,
        user.botToken.as_deref().unwrap_or(""),
        user.chatId.as_deref().unwrap_or(""),
        &text,
    )
    .await;
    NotifyResult {
        delivered,
        reason: if delivered { "sent" } else { "send_fail" },
    }
}

/// Event dari device → bot pemilik device (F-7).
pub async fn notify_device_event(
    state: &AppState,
    device_id: &str,
    ev: &str,
    detail: &str,
) -> NotifyResult {
    let row: Option<(Option<String>, Option<String>, Option<String>, Option<bool>, Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT u.id, u.bot_token, u.chat_id, u.telegram_enabled, u.telegram_events, u.locale, d.name \
         FROM devices d LEFT JOIN users u ON u.id = d.owner_user_id WHERE d.id = $1",
    )
    .bind(device_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    let Some((uid, bot, chat, en, evs, locale, device_name)) = row else {
        return NotifyResult { delivered: false, reason: "no_owner" };
    };
    let Some(uid) = uid else {
        return NotifyResult { delivered: false, reason: "no_owner" };
    };
    let device_label = device_name.unwrap_or_else(|| device_id.to_string());

    let user = AuthUser {
        id: uid,
        name: device_label.clone(),
        email: String::new(),
        role: "client".into(),
        rateRpPerKwh: 0.0,
        locale: locale.unwrap_or_else(|| "id".into()),
        botToken: bot,
        chatId: chat,
        telegramEnabled: en.unwrap_or(false),
        telegramEvents: evs.unwrap_or_else(|| "fault,warning,offline,low_soc".into()),
        impersonated: false,
    };
    notify_user(state, &user, ev, &device_label, detail, false).await
}

/// Reminder & expired → semua admin aktif. Mengembalikan (terkirim, total)
/// agar status `delivered` alert tidak bohong (perbaikan P1-9).
pub async fn notify_admins(
    state: &AppState,
    ev: &str,
    device_label: &str,
    detail: &str,
    force: bool,
) -> (usize, usize) {
    let admins: Vec<(String, Option<String>, Option<String>, bool, String, Option<String>)> = match sqlx::query_as(
        "SELECT id, bot_token, chat_id, telegram_enabled, telegram_events, locale \
         FROM users WHERE role = 'admin' AND is_active = true",
    )
    .fetch_all(&state.pool)
    .await
    {
        Ok(v) => v,
        Err(_) => return (0, 0),
    };
    let mut sent = 0usize;
    for (id, bot, chat, en, evs, locale) in &admins {
        let user = AuthUser {
            id: id.clone(),
            name: String::new(),
            email: String::new(),
            role: "admin".into(),
            rateRpPerKwh: 0.0,
            locale: locale.clone().unwrap_or_else(|| "id".into()),
            botToken: bot.clone(),
            chatId: chat.clone(),
            telegramEnabled: *en,
            telegramEvents: evs.clone(),
            impersonated: false,
        };
        let r = notify_user(state, &user, ev, device_label, detail, force).await;
        if r.delivered {
            sent += 1;
        }
    }
    (sent, admins.len())
}

/// Bersihkan map dedup Telegram yang basi (hindari kebocoran memori, P2-11).
pub fn cleanup_dedup(state: &AppState) {
    let now = crate::auth::now_ms();
    let mut map: HashMap<String, i64> = state.tg_dedup.lock().unwrap().clone();
    map.retain(|_, v| now - *v < 60 * 60_000);
    *state.tg_dedup.lock().unwrap() = map;
}
