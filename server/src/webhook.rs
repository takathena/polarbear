// C4 API Publik & Webhook (FEATURE-PLAN C4).
// - Enqueue kejadian → webhook_deliveries (dipanggil dari sweep offline, expiry,
//   gamifikasi) — hanya untuk endpoint milik pemilik device/user terkait.
// - Pengirim dengan retry backoff di job: 1m → 5m → 30m → 2h → 8h (maks 5 kali).
// - Tanda tangan HMAC-SHA256 (implementasi manual — tanpa dependensi baru).
// - Otentikasi /api/v1/* dengan X-API-Key (SHA-256 hash), rate limit 60/menit.
use crate::state::AppState;
use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

// ---------- HMAC-SHA256 (RFC 2104) ----------
pub fn hmac_sha256_hex(key: &[u8], data: &[u8]) -> String {
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    let key = if key.len() > BLOCK {
        let mut h = Sha256::new();
        h.update(key);
        h.finalize().as_slice().to_vec()
    } else {
        key.to_vec()
    };
    k[..key.len()].copy_from_slice(&key);
    let ipad: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
    let opad: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
    let mut inner = Sha256::new();
    inner.update(&ipad);
    inner.update(data);
    let inner_res = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(&opad);
    outer.update(&inner_res);
    hex::encode(outer.finalize())
}

// ---------- enqueue ----------
/// Masukkan kejadian ke antrean webhook milik `owner_user_id`.
pub async fn enqueue(state: &AppState, owner_user_id: &str, event: &str, payload: Value) {
    let endpoints: Vec<(String,)> = match sqlx::query_as(
        "SELECT id FROM webhook_endpoints WHERE user_id = $1 AND active = true AND (events LIKE $2 OR events LIKE '%*%')",
    )
    .bind(owner_user_id)
    .bind(format!("%{event}%"))
    .fetch_all(&state.pool)
    .await
    {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!("webhook enqueue gagal: {e}");
            return;
        }
    };
    let body = payload.to_string();
    for (id,) in endpoints {
        let _ = sqlx::query(
            "INSERT INTO webhook_deliveries (id, endpoint_id, event, payload) VALUES ($1,$2,$3,$4)",
        )
        .bind(crate::util::gen_id())
        .bind(&id)
        .bind(event)
        .bind(&body)
        .execute(&state.pool)
        .await;
    }
}

// ---------- pengirim + retry ----------
pub struct DeliverSummary {
    pub tried: usize,
    pub delivered: usize,
    pub failed: usize,
}

const BACKOFF_MIN: [i64; 5] = [1, 5, 30, 120, 480];

pub async fn process_pending(state: &AppState) -> Result<DeliverSummary, sqlx::Error> {
    let rows: Vec<(String, String, String, String, String, i32)> = sqlx::query_as(
        "SELECT wd.id, wd.event, wd.payload, we.url, we.secret, wd.attempts \
         FROM webhook_deliveries wd JOIN webhook_endpoints we ON we.id = wd.endpoint_id \
         WHERE wd.status = 'pending' AND wd.next_attempt_at <= now() ORDER BY wd.created_at ASC LIMIT 25",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut out = DeliverSummary { tried: 0, delivered: 0, failed: 0 };
    for (id, event, payload, url, secret, attempts) in rows {
        out.tried += 1;
        let sig = hmac_sha256_hex(secret.as_bytes(), payload.as_bytes());
        let res = state
            .http
            .post(&url)
            .timeout(std::time::Duration::from_secs(8))
            .header("X-PolarBear-Event", &event)
            .header("X-PolarBear-Signature", &sig)
            .header("Content-Type", "application/json")
            .body(payload.clone())
            .send()
            .await;
        let attempt = attempts + 1;
        match res {
            Ok(r) if r.status().is_success() => {
                sqlx::query("UPDATE webhook_deliveries SET status='delivered', attempts=$2, last_code=$3, last_error=NULL WHERE id=$1")
                    .bind(&id).bind(attempt)
                    .bind(r.status().as_u16() as i32)
                    .execute(&state.pool).await?;
                out.delivered += 1;
            }
            Ok(r) => {
                let code = r.status().as_u16() as i32;
                finish_or_retry(state, &id, attempt, Some(code), &format!("HTTP {code}")).await?;
                out.failed += 1;
            }
            Err(e) => {
                finish_or_retry(state, &id, attempt, None, &e.to_string()).await?;
                out.failed += 1;
            }
        }
    }
    Ok(out)
}

async fn finish_or_retry(
    state: &AppState,
    id: &str,
    attempt: i32,
    code: Option<i32>,
    err: &str,
) -> Result<(), sqlx::Error> {
    if attempt >= 5 {
        sqlx::query(
            "UPDATE webhook_deliveries SET status='failed', attempts=$2, last_code=$3, last_error=$4 WHERE id=$1",
        )
        .bind(id)
        .bind(attempt)
        .bind(code)
        .bind(err)
        .execute(&state.pool)
        .await?;
    } else {
        let mins = BACKOFF_MIN[(attempt as usize).min(BACKOFF_MIN.len() - 1)];
        sqlx::query(
            "UPDATE webhook_deliveries SET attempts=$2, last_code=$3, last_error=$4, \
             next_attempt_at = now() + ($5 || ' minutes')::interval WHERE id=$1",
        )
        .bind(id)
        .bind(attempt)
        .bind(code)
        .bind(err)
        .bind(mins.to_string())
        .execute(&state.pool)
        .await?;
    }
    Ok(())
}

// ---------- otentikasi API key untuk /api/v1/* ----------
pub struct ApiKeyCtx {
    pub key_id: String,
    pub user_id: String,
    pub device_ids: Vec<String>, // kosong = semua device milik user
}

impl ApiKeyCtx {
    pub fn allows_device(&self, device_owner: Option<&str>, device_id: &str) -> bool {
        if !self.device_ids.is_empty() && !self.device_ids.iter().any(|d| d == device_id) {
            return false;
        }
        device_owner == Some(self.user_id.as_str()) || self.device_ids.iter().any(|d| d == device_id)
    }
}

const API_RATE_PER_MIN: u32 = 60;

pub async fn authenticate_api_key(
    state: &AppState,
    headers: &axum::http::HeaderMap,
) -> Result<ApiKeyCtx, crate::error::ApiError> {
    let raw = headers
        .get("x-api-key")
        .or_else(|| headers.get("X-API-Key"))
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim();
    if raw.is_empty() {
        return Err(crate::error::ApiError::unauthorized());
    }
    let hash = crate::crypto::sha256_hex(raw);
    let row: Option<(String, String, String, Option<chrono::DateTime<Utc>>, Option<chrono::DateTime<Utc>>)> =
        sqlx::query_as(
            "SELECT id, user_id, device_ids, expires_at, revoked_at FROM api_keys WHERE key_hash = $1",
        )
        .bind(&hash)
        .fetch_optional(&state.pool)
        .await?;
    let Some((key_id, user_id, device_ids, expires_at, revoked_at)) = row else {
        return Err(crate::error::ApiError::unauthorized());
    };
    if revoked_at.is_some() {
        return Err(crate::error::ApiError::new(axum::http::StatusCode::GONE, "key_revoked"));
    }
    if let Some(exp) = expires_at {
        if exp < Utc::now() {
            return Err(crate::error::ApiError::new(axum::http::StatusCode::GONE, "key_expired"));
        }
    }
    // rate limit per kunci (in-memory, 60/menit)
    {
        let now_min = crate::auth::now_ms() / 60_000;
        let mut map = state.api_rl.lock().unwrap();
        let e = map.entry(key_id.clone()).or_insert((0u32, now_min as u64));
        if e.1 != now_min as u64 {
            *e = (0, now_min as u64);
        }
        e.0 += 1;
        if e.0 > API_RATE_PER_MIN {
            return Err(crate::error::ApiError::new(
                axum::http::StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
            ));
        }
    }
    let _ = sqlx::query("UPDATE api_keys SET last_used_at = now() WHERE id = $1")
        .bind(&key_id)
        .execute(&state.pool)
        .await;
    Ok(ApiKeyCtx {
        key_id,
        user_id,
        device_ids: device_ids
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect(),
    })
}

/// Event standar yang didukung webhook.
pub const EV_DEVICE_OFFLINE: &str = "device_offline";
pub const EV_SUB_EXPIRED: &str = "subscription_expired";
pub const EV_DAILY_GOAL: &str = "daily_goal";

/// Contoh payload baku untuk event device_offline.
pub fn payload_device_offline(device_id: &str, name: &str, last_seen: Option<String>) -> Value {
    json!({
        "event": EV_DEVICE_OFFLINE,
        "time": crate::util::iso(Utc::now()),
        "device": device_id,
        "name": name,
        "lastSeen": last_seen,
    })
}
