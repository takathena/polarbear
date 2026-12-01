use crate::auth::{
    constant_time_eq, extract_client_ip, extract_cookie, generate_gateway_token, hash_password,
    hash_token, hmac_sha256_hex, resolve_gateway_role, verify_password, SessionRole,
    SESSION_COOKIE,
};
use crate::state::AppState;
use axum::{
    body::Bytes,
    extract::{ConnectInfo, Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    Form, Json,
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgPool, Row};
use std::net::SocketAddr;
use uuid::Uuid;

const MAIN_PY_BYTES: &[u8] = include_bytes!("../../main.py");

async fn require_user(state: &AppState, headers: &HeaderMap) -> Result<Uuid, (StatusCode, String)> {
    let token = extract_cookie(headers, SESSION_COOKIE)
        .ok_or((StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    let info = state
        .sessions
        .get_db(&state.db, &token)
        .await
        .ok_or((StatusCode::UNAUTHORIZED, "Session expired".to_string()))?;
    match info.role {
        SessionRole::User { user_id, .. } => Ok(user_id),
        SessionRole::SuperAdmin => Err((StatusCode::FORBIDDEN, "Khusus User".to_string())),
    }
}

// --- 1. SELF-SIGNUP (RATE LIMITED) & ACCOUNT MANAGEMENT ---

#[derive(Deserialize)]
pub struct RegisterForm {
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub full_name: String,
}

pub async fn register_page() -> Html<&'static str> {
    Html(
        r#"<!DOCTYPE html><html lang="id" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Daftar — Hyperbola</title>
<style>body{background:#0b0c0e;color:#f3f4f6;font-family:system-ui,-apple-system,sans-serif;display:grid;place-items:center;min-height:100vh;padding:20px;margin:0}
.box{background:#131518;border:1px solid #262a31;border-radius:14px;padding:32px;width:100%;max-width:400px}
h1{font-size:18px;margin:0 0 6px}p{font-size:13px;color:#8c93a0;margin:0 0 20px}
label{display:block;font-size:12px;color:#8c93a0;margin-bottom:6px;font-weight:600}
input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #262a31;background:#1a1d22;color:#f3f4f6;margin-bottom:16px}
button{width:100%;padding:11px;border-radius:8px;border:none;background:#f3f4f6;color:#0b0c0e;font-weight:600;cursor:pointer}
a{color:#f3f4f6;font-size:12px}</style></head><body><div class="box"><h1>Daftar Akun Hyperbola</h1><p>Mulai monitoring inverter gratis (Paket Starter).</p>
<form action="/api/register" method="post"><label>Username</label><input name="username" required><label>Nama / Usaha</label><input name="full_name"><label>Password (min. 8 karakter)</label><input type="password" name="password" minlength="8" required>
<button type="submit">Buat Akun</button></form><p style="margin-top:16px;text-align:center"><a href="/login">Sudah punya akun? Masuk</a> · <a href="/terms">Syarat</a> · <a href="/privacy">Privasi</a></p></div></body></html>"#,
    )
}

pub async fn do_register(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Form(form): Form<RegisterForm>,
) -> Response {
    let ip = extract_client_ip(&headers, peer, state.cfg.trust_proxy);
    if !state.limiter.check_ip(&format!("register:{ip}"), 5) {
        return (StatusCode::TOO_MANY_REQUESTS, "Terlalu banyak percobaan pendaftaran. Coba lagi nanti.").into_response();
    }

    let uname = form.username.trim().to_string();
    if uname.is_empty() || form.password.len() < 8 || uname == state.cfg.admin_user {
        return (StatusCode::BAD_REQUEST, "Username tidak valid atau password minimal 8 karakter").into_response();
    }
    let Ok(pw_hash) = hash_password(&form.password) else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Gagal memproses pendaftaran").into_response();
    };
    let uid = Uuid::new_v4();
    let res = sqlx::query(
        "INSERT INTO users (id, username, password_hash, full_name, plan_id) VALUES ($1,$2,$3,$4,'free')",
    )
    .bind(uid)
    .bind(&uname)
    .bind(&pw_hash)
    .bind(form.full_name.trim())
    .execute(&state.db)
    .await;

    if res.is_err() {
        return (StatusCode::CONFLICT, "Username sudah digunakan").into_response();
    }

    let org_id = Uuid::new_v4();
    let _ = sqlx::query("INSERT INTO organizations (id, owner_id, name) VALUES ($1,$2,$3)")
        .bind(org_id)
        .bind(uid)
        .bind(if form.full_name.trim().is_empty() { uname.clone() } else { form.full_name.trim().to_string() })
        .execute(&state.db)
        .await;
    let _ = sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1,$2,'owner')")
        .bind(org_id)
        .bind(uid)
        .execute(&state.db)
        .await;

    let token = state
        .sessions
        .create_db(&state.db, SessionRole::User { user_id: uid, username: uname }, &ip, "signup")
        .await;
    let sec = if state.cfg.secure_cookies { "; Secure" } else { "" };
    let cookie = format!("{SESSION_COOKIE}={token}; Path=/; Max-Age=604800; HttpOnly; SameSite=Lax{sec}");
    (
        StatusCode::SEE_OTHER,
        [(header::LOCATION, "/"), (header::SET_COOKIE, &cookie)],
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct ChangePassReq {
    pub old_password: String,
    pub new_password: String,
}

pub async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ChangePassReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    if body.new_password.len() < 8 {
        return Err((StatusCode::BAD_REQUEST, "Password baru minimal 8 karakter".to_string()));
    }
    let row = sqlx::query("SELECT password_hash FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let cur_hash: String = row.get("password_hash");
    if !verify_password(&body.old_password, &cur_hash) {
        return Err((StatusCode::UNAUTHORIZED, "Password lama salah".to_string()));
    }
    let new_hash = hash_password(&body.new_password)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(user_id)
        .bind(&new_hash)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct ForgotReq {
    pub username: String,
}

pub async fn forgot_password(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<ForgotReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let ip = extract_client_ip(&headers, peer, state.cfg.trust_proxy);
    if !state.limiter.check_ip(&format!("forgot:{ip}"), 5) {
        return Err((StatusCode::TOO_MANY_REQUESTS, "Terlalu banyak permintaan reset".to_string()));
    }
    let row = sqlx::query("SELECT id FROM users WHERE username = $1")
        .bind(body.username.trim())
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if let Some(r) = row {
        let uid: Uuid = r.get("id");
        let (raw, hash, _) = generate_gateway_token();
        let exp = Utc::now() + Duration::minutes(30);
        let _ = sqlx::query("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2,$3)")
            .bind(&hash)
            .bind(uid)
            .bind(exp)
            .execute(&state.db)
            .await;
        tracing::info!("Password reset dibuat untuk user {uid}: {raw}");
    }
    Ok(Json(serde_json::json!({ "ok": true, "message": "Jika akun terdaftar, token reset telah dibuat oleh sistem." })))
}

#[derive(Deserialize)]
pub struct ResetPassReq {
    pub token: String,
    pub new_password: String,
}

pub async fn reset_password(
    State(state): State<AppState>,
    Json(body): Json<ResetPassReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    if body.new_password.len() < 8 {
        return Err((StatusCode::BAD_REQUEST, "Password baru minimal 8 karakter".to_string()));
    }
    let thash = hash_token(body.token.trim());
    let row = sqlx::query("SELECT user_id FROM password_resets WHERE token_hash = $1 AND expires_at > NOW()")
        .bind(&thash)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::BAD_REQUEST, "Token reset tidak valid atau kedaluwarsa".to_string()))?;

    let uid: Uuid = row.get("user_id");
    let pw_hash = hash_password(&body.new_password)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(uid)
        .bind(&pw_hash)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let _ = sqlx::query("DELETE FROM password_resets WHERE token_hash = $1").bind(&thash).execute(&state.db).await;
    state.sessions.logout_all_user(&state.db, uid).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct DeleteAccountReq {
    pub password: String,
}

pub async fn delete_own_account(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<DeleteAccountReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let row = sqlx::query("SELECT password_hash FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let cur_hash: String = row.get("password_hash");
    if !verify_password(&body.password, &cur_hash) {
        return Err((StatusCode::UNAUTHORIZED, "Konfirmasi password salah".to_string()));
    }

    // Hapus juga seluruh data time-series user di InfluxDB (UU PDP)
    if let Err(e) = state.influx.delete_user_data(user_id).await {
        tracing::warn!("Gagal hapus data InfluxDB user {user_id}: {e}");
    }

    state.sessions.logout_all_user(&state.db, user_id).await;
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(user_id)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// --- 2. PLANS, QUOTA, HMAC BILLING WEBHOOK & USER ONBOARDING ---

#[derive(Serialize)]
pub struct PlanItem {
    pub id: String,
    pub name: String,
    pub max_gateways: i32,
    pub max_req_per_min: i32,
    pub retention_days: i32,
    pub price_idr: i32,
    pub description: String,
}

pub async fn list_plans(State(state): State<AppState>) -> Result<Json<Vec<PlanItem>>, (StatusCode, String)> {
    let rows = sqlx::query("SELECT id, name, max_gateways, max_req_per_min, retention_days, price_idr, description FROM plans ORDER BY price_idr ASC")
        .fetch_all(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(
        rows.into_iter()
            .map(|r| PlanItem {
                id: r.get("id"),
                name: r.get("name"),
                max_gateways: r.get("max_gateways"),
                max_req_per_min: r.get("max_req_per_min"),
                retention_days: r.get("retention_days"),
                price_idr: r.get("price_idr"),
                description: r.get("description"),
            })
            .collect(),
    ))
}

pub async fn get_billing(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let row = sqlx::query(
        r#"
        SELECT u.plan_id, u.plan_expires_at, p.name, p.max_gateways, p.max_req_per_min, p.retention_days, p.price_idr,
               (SELECT COUNT(*) FROM gateways g WHERE g.user_id = u.id) AS used_gateways
        FROM users u
        JOIN plans p ON p.id = u.plan_id
        WHERE u.id = $1
        "#,
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let inv_rows = sqlx::query(
        "SELECT id, plan_id, amount_idr, status, created_at, paid_at FROM invoices WHERE user_id = $1 ORDER BY created_at DESC LIMIT 15",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let invoices: Vec<Value> = inv_rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "plan_id": r.get::<String, _>("plan_id"),
                "amount_idr": r.get::<i32, _>("amount_idr"),
                "status": r.get::<String, _>("status"),
                "created_at": r.get::<DateTime<Utc>, _>("created_at"),
                "paid_at": r.get::<Option<DateTime<Utc>>, _>("paid_at"),
            })
        })
        .collect();

    Ok(Json(serde_json::json!({
        "plan_id": row.get::<String, _>("plan_id"),
        "plan_name": row.get::<String, _>("name"),
        "plan_expires_at": row.get::<Option<DateTime<Utc>>, _>("plan_expires_at"),
        "max_gateways": row.get::<i32, _>("max_gateways"),
        "max_req_per_min": row.get::<i32, _>("max_req_per_min"),
        "retention_days": row.get::<i32, _>("retention_days"),
        "used_gateways": row.get::<i64, _>("used_gateways"),
        "invoices": invoices
    })))
}

#[derive(Deserialize)]
pub struct SubscribeReq {
    pub plan_id: String,
}

pub async fn subscribe_plan(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SubscribeReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let plan = sqlx::query("SELECT id, price_idr, max_req_per_min FROM plans WHERE id = $1")
        .bind(body.plan_id.trim())
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Paket tidak ditemukan".to_string()))?;

    let price: i32 = plan.get("price_idr");
    let max_req: i32 = plan.get("max_req_per_min");
    let inv_id = Uuid::new_v4();
    if price == 0 {
        sqlx::query("UPDATE users SET plan_id = 'free', plan_expires_at = NULL WHERE id = $1")
            .bind(user_id)
            .execute(&state.db)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let _ = sqlx::query("UPDATE gateways SET max_req_per_min = LEAST(max_req_per_min, $2) WHERE user_id = $1")
            .bind(user_id)
            .bind(max_req)
            .execute(&state.db)
            .await;
        return Ok(Json(serde_json::json!({ "activated": true, "plan_id": "free" })));
    }

    sqlx::query("INSERT INTO invoices (id, user_id, plan_id, amount_idr, status) VALUES ($1,$2,$3,$4,'pending')")
        .bind(inv_id)
        .bind(user_id)
        .bind(body.plan_id.trim())
        .bind(price)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({
        "invoice_id": inv_id,
        "amount_idr": price,
        "status": "pending",
        "message": "Invoice dibuat. Menunggu konfirmasi payment gateway atau persetujuan Admin."
    })))
}

pub async fn activate_invoice(db: &PgPool, inv_id: Uuid, payment_ref: &str) -> Result<String, (StatusCode, String)> {
    let inv = sqlx::query("SELECT user_id, plan_id, status FROM invoices WHERE id = $1")
        .bind(inv_id)
        .fetch_optional(db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Invoice tidak ditemukan".to_string()))?;

    let user_id: Uuid = inv.get("user_id");
    let plan_id: String = inv.get("plan_id");
    let status: String = inv.get("status");

    if status != "paid" {
        sqlx::query("UPDATE invoices SET status = 'paid', paid_at = NOW(), payment_ref = $2 WHERE id = $1")
            .bind(inv_id)
            .bind(payment_ref)
            .execute(db)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        let exp = Utc::now() + Duration::days(30);
        sqlx::query("UPDATE users SET plan_id = $2, plan_expires_at = $3 WHERE id = $1")
            .bind(user_id)
            .bind(&plan_id)
            .bind(exp)
            .execute(db)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        // Sinkronkan max_req_per_min semua gateway milik user sesuai paket baru
        let _ = sqlx::query(
            "UPDATE gateways SET max_req_per_min = (SELECT max_req_per_min FROM plans WHERE id = $2) WHERE user_id = $1",
        )
        .bind(user_id)
        .bind(&plan_id)
        .execute(db)
        .await;
    }
    Ok(plan_id)
}

#[derive(Deserialize)]
pub struct WebhookPayload {
    pub invoice_id: Uuid,
    pub status: String,
    #[serde(default)]
    pub payment_ref: String,
}

/// Endpoint webhook resmi untuk Payment Gateway (Midtrans/Xendit) dengan verifikasi HMAC-SHA256.
pub async fn billing_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw_body: Bytes,
) -> Result<Json<Value>, (StatusCode, String)> {
    let sig = headers
        .get("x-hyperbola-signature")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim())
        .unwrap_or("");
    let expected = hmac_sha256_hex(state.cfg.billing_webhook_secret.as_bytes(), &raw_body);
    if !constant_time_eq(sig, &expected) {
        return Err((StatusCode::UNAUTHORIZED, "Signature webhook tidak valid".to_string()));
    }

    let payload: WebhookPayload = serde_json::from_slice(&raw_body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Payload webhook tidak valid".to_string()))?;
    if payload.status != "paid" {
        return Ok(Json(serde_json::json!({ "ok": true, "ignored": true })));
    }
    let plan_id = activate_invoice(&state.db, payload.invoice_id, &payload.payment_ref).await?;
    Ok(Json(serde_json::json!({ "ok": true, "plan_id": plan_id })))
}

/// Job periodik menurunkan paket yang sudah kedaluwarsa ke 'free' dan menyesuaikan kuota gateway.
pub async fn expire_overdue_plans(db: &PgPool) {
    let rows = sqlx::query(
        "UPDATE users SET plan_id = 'free', plan_expires_at = NULL WHERE plan_id != 'free' AND plan_expires_at IS NOT NULL AND plan_expires_at < NOW() RETURNING id",
    )
    .fetch_all(db)
    .await
    .unwrap_or_default();

    for r in rows {
        let uid: Uuid = r.get("id");
        let _ = sqlx::query(
            "UPDATE gateways SET max_req_per_min = LEAST(max_req_per_min, (SELECT max_req_per_min FROM plans WHERE id = 'free')) WHERE user_id = $1",
        )
        .bind(uid)
        .execute(db)
        .await;
        tracing::info!("Paket user {uid} kedaluwarsa -> diturunkan ke Starter Free.");
    }
}

#[derive(Deserialize)]
pub struct SelfGatewayReq {
    pub profile_id: Uuid,
    pub device_id: String,
    pub name: String,
}

pub async fn user_list_profiles(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let _ = require_user(&state, &headers).await?;
    let rows = sqlx::query("SELECT id, slug, name, brand FROM inverter_profiles ORDER BY brand, name")
        .fetch_all(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let list: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "slug": r.get::<String, _>("slug"),
                "name": r.get::<String, _>("name"),
                "brand": r.get::<String, _>("brand"),
            })
        })
        .collect();
    Ok(Json(serde_json::json!(list)))
}

pub async fn user_add_gateway(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SelfGatewayReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let quota = sqlx::query(
        r#"
        SELECT p.max_gateways, p.max_req_per_min,
               (SELECT COUNT(*) FROM gateways g WHERE g.user_id = u.id) AS used
        FROM users u JOIN plans p ON p.id = u.plan_id
        WHERE u.id = $1
        "#,
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let max_gw: i32 = quota.get("max_gateways");
    let max_req: i32 = quota.get("max_req_per_min");
    let used: i64 = quota.get("used");
    if used >= max_gw as i64 {
        return Err((
            StatusCode::PAYMENT_REQUIRED,
            format!("Kuota gateway paket Anda penuh ({used}/{max_gw}). Silakan upgrade paket."),
        ));
    }

    let gw_id = Uuid::new_v4();
    let (raw_token, token_hash, token_prefix) = generate_gateway_token();
    sqlx::query(
        "INSERT INTO gateways (id, user_id, profile_id, device_id, name, token_hash, token_prefix, max_req_per_min) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(gw_id)
    .bind(user_id)
    .bind(body.profile_id)
    .bind(body.device_id.trim())
    .bind(body.name.trim())
    .bind(&token_hash)
    .bind(&token_prefix)
    .bind(max_req)
    .execute(&state.db)
    .await
    .map_err(|_| (StatusCode::CONFLICT, "Device ID sudah terdaftar pada akun Anda.".to_string()))?;

    Ok(Json(serde_json::json!({
        "id": gw_id,
        "token": raw_token,
        "token_prefix": token_prefix,
        "max_req_per_min": max_req
    })))
}

// --- 3. ORGANIZATIONS, ROLES & INVITE FLOW ---

pub async fn get_org(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let org = sqlx::query("SELECT id, name FROM organizations WHERE owner_id = $1 LIMIT 1")
        .bind(user_id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let org_id: Uuid = match org {
        Some(r) => r.get("id"),
        None => {
            let oid = Uuid::new_v4();
            let _ = sqlx::query("INSERT INTO organizations (id, owner_id, name) VALUES ($1,$2,'My Organization')")
                .bind(oid)
                .bind(user_id)
                .execute(&state.db)
                .await;
            let _ = sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING")
                .bind(oid)
                .bind(user_id)
                .execute(&state.db)
                .await;
            oid
        }
    };

    let members = sqlx::query(
        "SELECT u.id, u.username, u.full_name, m.role FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1",
    )
    .bind(org_id)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let list: Vec<Value> = members
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "user_id": r.get::<Uuid, _>("id"),
                "username": r.get::<String, _>("username"),
                "full_name": r.get::<String, _>("full_name"),
                "role": r.get::<String, _>("role"),
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "org_id": org_id, "members": list })))
}

#[derive(Deserialize)]
pub struct CreateInviteReq {
    pub username: String,
    pub role: String,
}

pub async fn create_org_invite(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateInviteReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    if !matches!(body.role.as_str(), "teknisi" | "viewer") {
        return Err((StatusCode::BAD_REQUEST, "Role harus teknisi atau viewer".to_string()));
    }
    let org_row = sqlx::query("SELECT id FROM organizations WHERE owner_id = $1 LIMIT 1")
        .bind(user_id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Organisasi tidak ditemukan".to_string()))?;
    let org_id: Uuid = org_row.get("id");

    let (token, _, _) = generate_gateway_token();
    let exp = Utc::now() + Duration::days(7);
    sqlx::query(
        "INSERT INTO org_invites (token, org_id, invited_username, role, expires_at) VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(&token)
    .bind(org_id)
    .bind(body.username.trim())
    .bind(&body.role)
    .bind(exp)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "invite_token": token, "invited_username": body.username.trim(), "role": body.role })))
}

pub async fn list_my_invites(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let uname: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let rows = sqlx::query(
        "SELECT i.token, o.name AS org_name, i.role, i.expires_at FROM org_invites i JOIN organizations o ON o.id = i.org_id WHERE i.invited_username = $1 AND i.expires_at > NOW()",
    )
    .bind(&uname)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let list: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "token": r.get::<String, _>("token"),
                "org_name": r.get::<String, _>("org_name"),
                "role": r.get::<String, _>("role"),
                "expires_at": r.get::<DateTime<Utc>, _>("expires_at"),
            })
        })
        .collect();
    Ok(Json(serde_json::json!({ "invites": list })))
}

pub async fn accept_org_invite(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let uname: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let inv = sqlx::query(
        "SELECT org_id, role FROM org_invites WHERE token = $1 AND invited_username = $2 AND expires_at > NOW()",
    )
    .bind(&token)
    .bind(&uname)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Undangan tidak valid atau kedaluwarsa".to_string()))?;

    let org_id: Uuid = inv.get("org_id");
    let role: String = inv.get("role");
    sqlx::query(
        "INSERT INTO org_members (org_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role",
    )
    .bind(org_id)
    .bind(user_id)
    .bind(&role)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = sqlx::query("DELETE FROM org_invites WHERE token = $1").bind(&token).execute(&state.db).await;
    Ok(Json(serde_json::json!({ "ok": true, "role": role })))
}

// --- 4. RAW CSV EXPORT, TENANT READ-ONLY API (+REVOKE), REAL OTA & LEGAL ---

#[derive(Deserialize)]
pub struct ExportQuery {
    pub gateway_id: Uuid,
    pub minutes: Option<i64>,
}

pub async fn export_csv(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ExportQuery>,
) -> Result<Response, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let _ = resolve_gateway_role(&state.db, user_id, q.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    let dev_id: String = sqlx::query_scalar("SELECT device_id FROM gateways WHERE id = $1")
        .bind(q.gateway_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mins = q.minutes.unwrap_or(1440).clamp(1, 525_600);
    let pts = state.influx.query_raw(q.gateway_id, mins).await.unwrap_or_default();

    let mut csv = String::from("ts,pv_w,load_w,bat_v,soc,bat_w,grid_v,inv_temp\n");
    for p in pts {
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{}\n",
            p.ts, p.pv_w, p.load_w, p.bat_v, p.soc, p.bat_w, p.grid_v, p.inv_temp
        ));
    }

    let disp = format!("attachment; filename=\"hyperbola_{dev_id}_raw.csv\"");
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (header::CONTENT_DISPOSITION, disp),
        ],
        csv,
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct CreateTenantKeyReq {
    pub name: String,
}

pub async fn list_tenant_keys(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let rows = sqlx::query("SELECT id, name, key_prefix, created_at FROM tenant_api_keys WHERE user_id = $1 ORDER BY created_at DESC")
        .bind(user_id)
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();
    let list: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<Uuid, _>("id"),
                "name": r.get::<String, _>("name"),
                "key_prefix": r.get::<String, _>("key_prefix"),
                "created_at": r.get::<DateTime<Utc>, _>("created_at"),
            })
        })
        .collect();
    Ok(Json(serde_json::json!({ "keys": list })))
}

pub async fn create_tenant_key(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateTenantKeyReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let id = Uuid::new_v4();
    let (raw, _, prefix) = generate_gateway_token();
    let ro_raw = raw.replacen("hyp_live_", "hyp_ro_", 1);
    let ro_hash = hash_token(&ro_raw);

    sqlx::query("INSERT INTO tenant_api_keys (id, user_id, name, key_hash, key_prefix) VALUES ($1,$2,$3,$4,$5)")
        .bind(id)
        .bind(user_id)
        .bind(body.name.trim())
        .bind(&ro_hash)
        .bind(&prefix.replacen("hyp_live_", "hyp_ro_", 1))
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "id": id, "api_key": ro_raw })))
}

pub async fn delete_tenant_key(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(key_id): Path<Uuid>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    sqlx::query("DELETE FROM tenant_api_keys WHERE id = $1 AND user_id = $2")
        .bind(key_id)
        .bind(user_id)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn public_v1_telemetry(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let auth_hdr = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let raw = auth_hdr.strip_prefix("Bearer ").unwrap_or(auth_hdr).trim();
    if raw.is_empty() {
        return Err((StatusCode::UNAUTHORIZED, "Bearer token wajib diisi".to_string()));
    }
    let key_hash = hash_token(raw);
    let row = sqlx::query("SELECT user_id FROM tenant_api_keys WHERE key_hash = $1")
        .bind(&key_hash)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::UNAUTHORIZED, "Tenant API Key tidak valid".to_string()))?;
    let user_id: Uuid = row.get("user_id");

    let gws = sqlx::query("SELECT id, device_id, name, last_seen, last_ok, last_live FROM gateways WHERE user_id = $1")
        .bind(user_id)
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();

    let devices: Vec<Value> = gws
        .into_iter()
        .map(|g| {
            serde_json::json!({
                "id": g.get::<Uuid, _>("id"),
                "device_id": g.get::<String, _>("device_id"),
                "name": g.get::<String, _>("name"),
                "last_seen": g.get::<Option<DateTime<Utc>>, _>("last_seen"),
                "ok": g.get::<bool, _>("last_ok"),
                "live": g.get::<Option<Value>, _>("last_live"),
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "devices": devices })))
}

pub async fn ota_latest(State(state): State<AppState>) -> Json<Value> {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(MAIN_PY_BYTES);
    let real_sha = hex::encode(h.finalize());

    let row = sqlx::query("SELECT version, notes, download_url FROM firmware_releases ORDER BY created_at DESC LIMIT 1")
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
    match row {
        Some(r) => Json(serde_json::json!({
            "version": r.get::<String, _>("version"),
            "notes": r.get::<String, _>("notes"),
            "download_url": r.get::<String, _>("download_url"),
            "sha256": real_sha,
        })),
        None => Json(serde_json::json!({
            "version": "2.0.0",
            "download_url": "/api/ota/firmware/main.py",
            "sha256": real_sha
        })),
    }
}

pub async fn ota_firmware_main_py() -> Response {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/x-python; charset=utf-8")],
        MAIN_PY_BYTES,
    )
        .into_response()
}

pub async fn terms_page() -> Html<&'static str> {
    Html("<!DOCTYPE html><html lang='id'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Syarat Layanan — Hyperbola</title><style>body{background:#0b0c0e;color:#f3f4f6;font-family:system-ui,sans-serif;max-width:740px;margin:40px auto;padding:24px;line-height:1.6}a{color:#f3f4f6}</style></head><body><h1>Syarat Layanan — Hyperbola</h1><p>Hyperbola menyediakan platform monitoring dan kontrol inverter IoT berbasis cloud. Pengguna bertanggung jawab atas keamanan perangkat keras, kabel RS485, serta konfigurasi batas tegangan dan arus inverter masing-masing.</p><p><a href='/login'>Kembali ke Login</a></p></body></html>")
}

pub async fn privacy_page() -> Html<&'static str> {
    Html("<!DOCTYPE html><html lang='id'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Kebijakan Privasi — Hyperbola</title><style>body{background:#0b0c0e;color:#f3f4f6;font-family:system-ui,sans-serif;max-width:740px;margin:40px auto;padding:24px;line-height:1.6}a{color:#f3f4f6}</style></head><body><h1>Kebijakan Privasi (UU PDP) — Hyperbola</h1><p>Data lokasi (latitude/longitude) hanya digunakan untuk mengambil prakiraan cuaca lokal dan menampilkan peta perangkat. Anda dapat mengekspor data mentah CSV atau menghapus akun beserta seluruh data PostgreSQL dan InfluxDB Anda kapan saja melalui tab Akun &amp; SaaS dengan konfirmasi password.</p><p><a href='/login'>Kembali ke Login</a></p></body></html>")
}
