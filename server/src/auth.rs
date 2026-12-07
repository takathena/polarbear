// Auth & sesi — port dari src/lib/auth.ts v1.
// - Sesi cookie httpOnly + tabel sessions, 7 hari sliding (DR-29)
// - Lockout login 5 gagal/5 menit per (email+IP) → lock 15 menit (DR-30)
// - Audit insert-only
// - Scoping device (F-2): client hanya device miliknya; P1-10: device expired
//   tetap terlihat (dengan status) agar client tahu harus menghubungi owner.
use crate::crypto;
use crate::error::ApiError;
use crate::state::{AppState, LockEntry};
use crate::util::{gen_session_token, iso};
use axum::http::HeaderMap;
use chrono::{Duration, Utc};
use serde::Serialize;
use sqlx::PgPool;
use std::time::{SystemTime, UNIX_EPOCH};

pub const SESSION_COOKIE: &str = "pb_session";
pub const SESSION_DAYS: i64 = 7;
const LOCK_WINDOW_MS: i64 = 5 * 60_000;
const LOCK_MAX_FAILS: u32 = 5;
const LOCK_MS: i64 = 15 * 60_000;

#[derive(Serialize, Clone, Debug)]
#[allow(non_snake_case)]
pub struct AuthUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub role: String,
    pub rateRpPerKwh: f64,
    pub locale: String,
    pub botToken: Option<String>,
    pub chatId: Option<String>,
    pub telegramEnabled: bool,
    pub telegramEvents: String,
    /// true = sesi ini adalah "mode bantuan" oleh admin (read-only untuk user target)
    pub impersonated: bool,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------------- lockout ----------------

fn lock_key(email: &str, ip: &str) -> String {
    format!("{}|{}", email.to_lowercase(), ip)
}

pub fn check_locked(state: &AppState, email: &str, ip: &str) -> bool {
    let map = state.login_fails.lock().unwrap();
    match map.get(&lock_key(email, ip)) {
        Some(e) => e.locked_until_ms > now_ms(),
        None => false,
    }
}

pub fn record_fail(state: &AppState, email: &str, ip: &str) {
    let mut map = state.login_fails.lock().unwrap();
    let k = lock_key(email, ip);
    let now = now_ms();
    let e = map.entry(k).or_insert(LockEntry {
        count: 0,
        first_ms: now,
        locked_until_ms: 0,
    });
    if now - e.first_ms > LOCK_WINDOW_MS {
        e.count = 1;
        e.first_ms = now;
        e.locked_until_ms = 0;
    } else {
        e.count += 1;
        if e.count >= LOCK_MAX_FAILS {
            e.locked_until_ms = now + LOCK_MS;
        }
    }
}

pub fn clear_fails(state: &AppState, email: &str, ip: &str) {
    state.login_fails.lock().unwrap().remove(&lock_key(email, ip));
}

// ---------------- cookie helpers ----------------

pub fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "local".into())
}

pub fn session_cookie_value(token: &str, secure: bool) -> String {
    let max_age = SESSION_DAYS * 86400;
    format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{}",
        if secure { "; Secure" } else { "" }
    )
}

pub fn clear_cookie_value() -> String {
    format!("{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")
}

pub fn extract_session_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get("cookie")?.to_str().ok()?;
    for part in raw.split(';') {
        let p = part.trim();
        if let Some(v) = p.strip_prefix(&format!("{SESSION_COOKIE}=")) {
            return Some(v.trim().to_string());
        }
    }
    None
}

// ---------------- sessions ----------------

pub async fn create_session(pool: &PgPool, user_id: &str) -> Result<String, sqlx::Error> {
    let token = gen_session_token();
    let expires_at = Utc::now() + Duration::hours(SESSION_DAYS * 24);
    sqlx::query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)")
        .bind(&token)
        .bind(user_id)
        .bind(expires_at)
        .execute(pool)
        .await?;
    Ok(token)
}

pub async fn get_auth(state: &AppState, headers: &HeaderMap) -> Option<AuthUser> {
    let token = extract_session_token(headers)?;
    let row = sqlx::query_as::<_, (String, String, String, bool, String, String, f64, Option<String>, Option<String>, bool, String, chrono::DateTime<Utc>, String, Option<String>)>(
        "SELECT u.id, u.name, u.email, u.is_active, u.role, u.locale, u.rate_rp_per_kwh, \
                u.bot_token, u.chat_id, u.telegram_enabled, u.telegram_events, \
                s.expires_at, s.id, s.impersonated_by \
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()?;

    let (uid, name, email, is_active, role, locale, rate, bot, chat, tg_en, tg_ev, expires_at, sid, imp_by) = row;
    if !is_active || expires_at < Utc::now() {
        let _ = sqlx::query("DELETE FROM sessions WHERE id = $1")
            .bind(&token)
            .execute(&state.pool)
            .await;
        return None;
    }
    // Sliding window: perpanjang bila lebih dari setengah masa berlaku terpakai (DR-29)
    let remaining = (expires_at - Utc::now()).num_milliseconds();
    if remaining < SESSION_DAYS * 86400_000 / 2 {
        let _ = sqlx::query(
            "UPDATE sessions SET expires_at = $2, last_seen_at = now() WHERE id = $1",
        )
        .bind(&sid)
        .bind(Utc::now() + Duration::hours(SESSION_DAYS * 24))
        .execute(&state.pool)
        .await;
    }
    Some(AuthUser {
        id: uid,
        name,
        email,
        role: if role == "admin" { "admin".into() } else { "client".into() },
        rateRpPerKwh: rate,
        locale: if locale == "en" { "en".into() } else { "id".into() },
        botToken: bot,
        chatId: chat,
        telegramEnabled: tg_en,
        telegramEvents: tg_ev,
        impersonated: imp_by.is_some(),
    })
}

/// requireAuth sebagai helper handler.
pub async fn require_auth(state: &AppState, headers: &HeaderMap) -> Result<AuthUser, ApiError> {
    get_auth(state, headers).await.ok_or_else(ApiError::unauthorized)
}

pub async fn require_admin(state: &AppState, headers: &HeaderMap) -> Result<AuthUser, ApiError> {
    let u = require_auth(state, headers).await?;
    if u.role != "admin" {
        return Err(ApiError::forbidden());
    }
    Ok(u)
}

/// requireAuth + tolak sesi impersonasi (mode bantuan bersifat read-only).
/// Dipakai semua endpoint yang MENULIS data milik user.
pub async fn require_auth_writable(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<AuthUser, ApiError> {
    let u = require_auth(state, headers).await?;
    if u.impersonated {
        return Err(ApiError::new(
            axum::http::StatusCode::FORBIDDEN,
            "impersonation_read_only",
        ));
    }
    Ok(u)
}

// ---------------- audit (insert-only, PRD §9) ----------------

pub struct AuditEntry<'a> {
    pub device_id: Option<&'a str>,
    pub user_id: Option<&'a str>,
    pub actor: &'a str,
    pub action: &'a str,
    pub target: Option<&'a str>,
    pub old_val: Option<String>,
    pub new_val: Option<String>,
    pub status: Option<&'a str>,
    pub detail: Option<&'a str>,
}

pub async fn audit(pool: &PgPool, e: AuditEntry<'_>) {
    let res = sqlx::query(
        "INSERT INTO audits (id, device_id, user_id, actor, action, target, old_val, new_val, status, detail) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    )
    .bind(crate::util::gen_id())
    .bind(e.device_id)
    .bind(e.user_id)
    .bind(e.actor)
    .bind(e.action)
    .bind(e.target)
    .bind(e.old_val)
    .bind(e.new_val)
    .bind(e.status.unwrap_or("ok"))
    .bind(e.detail)
    .execute(pool)
    .await;
    if let Err(err) = res {
        tracing::error!("audit failed: {err}");
    }
}

// ---------------- scoping device (F-2) ----------------

#[derive(Debug, Clone)]
pub struct SubRow {
    pub plan: String,
    pub status: String,
    pub starts_at: chrono::DateTime<Utc>,
    pub expires_at: chrono::DateTime<Utc>,
    pub price_rp: f64,
}

#[derive(Debug, Clone)]
pub struct DeviceFull {
    pub id: String,
    pub name: String,
    pub serial: Option<String>,
    pub profile_key: String,
    pub location: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub loc_key: Option<String>,
    pub image_url: Option<String>,
    pub owner_user_id: Option<String>,
    pub status: String,
    pub last_seen_at: Option<chrono::DateTime<Utc>>,
    pub created_at: chrono::DateTime<Utc>,
    pub owner: Option<(String, String, String)>, // id, name, email
    pub subscription: Option<SubRow>,
    pub sub_active: bool,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct DeviceRowRaw {
    pub d_id: String,
    pub d_name: String,
    pub d_serial: Option<String>,
    pub d_profile_key: String,
    pub d_location: Option<String>,
    pub d_lat: Option<f64>,
    pub d_lon: Option<f64>,
    pub d_loc_key: Option<String>,
    pub d_image_url: Option<String>,
    pub d_owner_user_id: Option<String>,
    pub d_status: String,
    pub d_last_seen_at: Option<chrono::DateTime<Utc>>,
    pub d_created_at: chrono::DateTime<Utc>,
    pub o_id: Option<String>,
    pub o_name: Option<String>,
    pub o_email: Option<String>,
    pub s_id: Option<String>,
    pub s_plan: Option<String>,
    pub s_status: Option<String>,
    pub s_starts_at: Option<chrono::DateTime<Utc>>,
    pub s_expires_at: Option<chrono::DateTime<Utc>>,
    pub s_price_rp: Option<f64>,
}

pub const DEVICE_SELECT: &str = "SELECT \
     d.id AS d_id, d.name AS d_name, d.serial AS d_serial, d.profile_key AS d_profile_key, \
     d.location AS d_location, d.lat AS d_lat, d.lon AS d_lon, d.loc_key AS d_loc_key, d.image_url AS d_image_url, \
     d.owner_user_id AS d_owner_user_id, d.status AS d_status, d.last_seen_at AS d_last_seen_at, \
     d.created_at AS d_created_at, \
     o.id AS o_id, o.name AS o_name, o.email AS o_email, \
     s.id AS s_id, s.plan AS s_plan, s.status AS s_status, s.starts_at AS s_starts_at, \
     s.expires_at AS s_expires_at, s.price_rp AS s_price_rp \
   FROM devices d \
   LEFT JOIN users o ON o.id = d.owner_user_id \
   LEFT JOIN subscriptions s ON s.device_id = d.id ";

pub fn map_device(r: DeviceRowRaw) -> DeviceFull {
    let sub = match (r.s_id, r.s_status.clone(), r.s_starts_at, r.s_expires_at, r.s_plan.clone(), r.s_price_rp) {
        (Some(_), Some(status), Some(starts), Some(expires), Some(plan), Some(price)) => Some(SubRow {
            plan, status, starts_at: starts, expires_at: expires, price_rp: price,
        }),
        _ => None,
    };
    let sub_active = match &sub {
        Some(s) => s.status == "active" && s.expires_at > Utc::now(),
        None => false,
    };
    DeviceFull {
        id: r.d_id,
        name: r.d_name,
        serial: r.d_serial,
        profile_key: r.d_profile_key,
        location: r.d_location,
        lat: r.d_lat,
        lon: r.d_lon,
        loc_key: r.d_loc_key,
        image_url: r.d_image_url,
        owner_user_id: r.d_owner_user_id,
        status: r.d_status,
        last_seen_at: r.d_last_seen_at,
        created_at: r.d_created_at,
        owner: match (r.o_id, r.o_name, r.o_email) {
            (Some(id), Some(name), Some(email)) => Some((id, name, email)),
            _ => None,
        },
        subscription: sub,
        sub_active,
    }
}

pub async fn fetch_device(pool: &PgPool, device_id: &str) -> Result<Option<DeviceFull>, sqlx::Error> {
    let q = format!("{DEVICE_SELECT} WHERE d.id = $1");
    let row = sqlx::query_as::<_, DeviceRowRaw>(&q)
        .bind(device_id)
        .fetch_optional(pool)
        .await?;
    Ok(row.map(map_device))
}

/// Gerbang scoping satu-satunya untuk endpoint device-scoped.
/// P1-10: client tetap dapat melihat device miliknya yang expired (dengan flag),
/// sehingga UI bisa menampilkan banner "hubungi owner" alih-alih 404.
pub async fn device_visible_to(
    user: &AuthUser,
    device: Option<DeviceFull>,
) -> Option<DeviceFull> {
    let device = device?;
    if user.role == "admin" {
        return Some(device);
    }
    if device.owner_user_id.as_deref() != Some(user.id.as_str()) {
        return None;
    }
    Some(device)
}

pub fn sub_json(d: &DeviceFull) -> serde_json::Value {
    match &d.subscription {
        Some(s) => serde_json::json!({
            "plan": s.plan, "status": s.status,
            "startsAt": iso(s.starts_at), "expiresAt": iso(s.expires_at),
            "priceRp": s.price_rp,
        }),
        None => serde_json::Value::Null,
    }
}

pub fn latest_json(r: &(chrono::DateTime<Utc>, f64, f64, f64, f64, f64, f64)) -> serde_json::Value {
    serde_json::json!({
        "ts": iso(r.0), "pvW": r.1, "loadW": r.2, "battW": r.3,
        "soc": r.4, "gridW": r.5, "tempC": r.6,
    })
}

/// Helper kecil: ambil hash password user aktif (dipakai login & ganti password).
pub async fn user_credentials(
    pool: &PgPool,
    email: &str,
) -> Option<(String, String, String, bool, String)> {
    sqlx::query_as::<_, (String, String, String, bool, String)>(
        "SELECT id, password_hash, role, is_active, name FROM users WHERE email = $1",
    )
    .bind(email)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
}

/// Verifikasi password berasal dari crypto — diekspos ulang agar modul lain ringkas.
pub fn verify_pw(pw: &str, stored: &str) -> bool {
    crypto::verify_password(pw, stored)
}
