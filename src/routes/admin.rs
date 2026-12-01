use crate::auth::{
    extract_cookie, generate_gateway_token, hash_password, SessionRole, SESSION_COOKIE,
};
use crate::profile::InverterMapping;
use crate::rate_limit::GatewayTrafficStats;
use crate::state::AppState;
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use uuid::Uuid;

async fn require_super_admin(state: &AppState, headers: &HeaderMap) -> Result<(), (StatusCode, String)> {
    let token = extract_cookie(headers, SESSION_COOKIE)
        .ok_or((StatusCode::UNAUTHORIZED, "Unauthorized".to_string()))?;
    let info = state
        .sessions
        .get_db(&state.db, &token)
        .await
        .ok_or((StatusCode::UNAUTHORIZED, "Session expired".to_string()))?;
    match info.role {
        SessionRole::SuperAdmin => Ok(()),
        _ => Err((StatusCode::FORBIDDEN, "Khusus Super Admin".to_string())),
    }
}

#[derive(Serialize)]
pub struct AdminUserItem {
    pub id: Uuid,
    pub username: String,
    pub full_name: String,
    pub latitude: f64,
    pub longitude: f64,
    pub tariff_per_kwh: f64,
    pub currency: String,
    pub is_active: bool,
    pub gateway_count: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct AdminGatewayItem {
    pub id: Uuid,
    pub user_id: Uuid,
    pub owner_username: String,
    pub latitude: f64,
    pub longitude: f64,
    pub profile_id: Option<Uuid>,
    pub profile_name: String,
    pub device_id: String,
    pub name: String,
    pub token_prefix: String,
    pub max_req_per_min: i32,
    pub drop_mode: bool,
    pub online: bool,
    pub last_seen: Option<DateTime<Utc>>,
    pub stats: GatewayTrafficStats,
}

#[derive(Serialize)]
pub struct AdminProfileItem {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub brand: String,
    pub mapping_json: Value,
    pub updated_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct AdminInvoiceItem {
    pub id: Uuid,
    pub username: String,
    pub plan_id: String,
    pub amount_idr: i32,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct AdminOverview {
    pub users: Vec<AdminUserItem>,
    pub gateways: Vec<AdminGatewayItem>,
    pub profiles: Vec<AdminProfileItem>,
    pub pending_invoices: Vec<AdminInvoiceItem>,
}

pub async fn get_overview(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AdminOverview>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;

    let user_rows = sqlx::query(
        r#"
        SELECT u.id, u.username, u.full_name, u.latitude, u.longitude,
               u.tariff_per_kwh, u.currency, u.is_active, u.created_at,
               COUNT(g.id) AS gateway_count
        FROM users u
        LEFT JOIN gateways g ON g.user_id = u.id
        GROUP BY u.id
        ORDER BY u.created_at DESC
        "#,
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let users = user_rows
        .into_iter()
        .map(|r| AdminUserItem {
            id: r.get("id"),
            username: r.get("username"),
            full_name: r.get("full_name"),
            latitude: r.get("latitude"),
            longitude: r.get("longitude"),
            tariff_per_kwh: r.get("tariff_per_kwh"),
            currency: r.get("currency"),
            is_active: r.get("is_active"),
            gateway_count: r.get("gateway_count"),
            created_at: r.get("created_at"),
        })
        .collect();

    let gw_rows = sqlx::query(
        r#"
        SELECT g.id, g.user_id, u.username AS owner_username, u.latitude, u.longitude, g.profile_id,
               COALESCE(p.name, 'Belum dipilih') AS profile_name,
               g.device_id, g.name, g.token_prefix, g.max_req_per_min, g.drop_mode, g.last_seen
        FROM gateways g
        JOIN users u ON u.id = g.user_id
        LEFT JOIN inverter_profiles p ON p.id = g.profile_id
        ORDER BY g.created_at DESC
        "#,
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let now = Utc::now();
    let gateways = gw_rows
        .into_iter()
        .map(|r| {
            let id: Uuid = r.get("id");
            let last_seen: Option<DateTime<Utc>> = r.get("last_seen");
            let online = last_seen
                .map(|t| (now - t).num_seconds() < state.cfg.offline_after_s)
                .unwrap_or(false);
            AdminGatewayItem {
                id,
                user_id: r.get("user_id"),
                owner_username: r.get("owner_username"),
                latitude: r.get("latitude"),
                longitude: r.get("longitude"),
                profile_id: r.get("profile_id"),
                profile_name: r.get("profile_name"),
                device_id: r.get("device_id"),
                name: r.get("name"),
                token_prefix: r.get("token_prefix"),
                max_req_per_min: r.get("max_req_per_min"),
                drop_mode: r.get("drop_mode"),
                online,
                last_seen,
                stats: state.limiter.get_stats(id),
            }
        })
        .collect();

    let prof_rows = sqlx::query(
        "SELECT id, slug, name, brand, mapping_json, updated_at FROM inverter_profiles ORDER BY brand ASC, name ASC",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let profiles = prof_rows
        .into_iter()
        .map(|r| AdminProfileItem {
            id: r.get("id"),
            slug: r.get("slug"),
            name: r.get("name"),
            brand: r.get("brand"),
            mapping_json: r.get("mapping_json"),
            updated_at: r.get("updated_at"),
        })
        .collect();

    let inv_rows = sqlx::query(
        r#"
        SELECT i.id, u.username, i.plan_id, i.amount_idr, i.status, i.created_at
        FROM invoices i
        JOIN users u ON u.id = i.user_id
        WHERE i.status = 'pending'
        ORDER BY i.created_at DESC
        LIMIT 50
        "#,
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let pending_invoices = inv_rows
        .into_iter()
        .map(|r| AdminInvoiceItem {
            id: r.get("id"),
            username: r.get("username"),
            plan_id: r.get("plan_id"),
            amount_idr: r.get("amount_idr"),
            status: r.get("status"),
            created_at: r.get("created_at"),
        })
        .collect();

    Ok(Json(AdminOverview { users, gateways, profiles, pending_invoices }))
}

#[derive(Deserialize)]
pub struct CreateUserReq {
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub full_name: String,
}

pub async fn create_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateUserReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    let username = body.username.trim().to_string();
    if username.is_empty() || body.password.len() < 4 {
        return Err((
            StatusCode::BAD_REQUEST,
            "Username wajib diisi dan password minimal 4 karakter".to_string(),
        ));
    }
    if username == state.cfg.admin_user {
        return Err((
            StatusCode::BAD_REQUEST,
            "Username tidak boleh sama dengan Super Admin".to_string(),
        ));
    }

    let pw_hash = hash_password(&body.password)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let user_id = Uuid::new_v4();

    sqlx::query(
        r#"
        INSERT INTO users (id, username, password_hash, full_name)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(user_id)
    .bind(&username)
    .bind(&pw_hash)
    .bind(body.full_name.trim())
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::CONFLICT, format!("Gagal buat user: {e}")))?;

    Ok(Json(serde_json::json!({ "id": user_id, "username": username })))
}

#[derive(Deserialize)]
pub struct UpdateUserReq {
    pub is_active: Option<bool>,
    pub tariff_per_kwh: Option<f64>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

pub async fn update_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(user_id): Path<Uuid>,
    Json(body): Json<UpdateUserReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    sqlx::query(
        r#"
        UPDATE users
        SET is_active = COALESCE($2, is_active),
            tariff_per_kwh = COALESCE($3, tariff_per_kwh),
            latitude = COALESCE($4, latitude),
            longitude = COALESCE($5, longitude)
        WHERE id = $1
        "#,
    )
    .bind(user_id)
    .bind(body.is_active)
    .bind(body.tariff_per_kwh)
    .bind(body.latitude)
    .bind(body.longitude)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn delete_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(user_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(user_id)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct CreateGatewayReq {
    pub user_id: Uuid,
    pub profile_id: Uuid,
    pub device_id: String,
    pub name: String,
    pub max_req_per_min: Option<i32>,
}

pub async fn create_gateway(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateGatewayReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    let dev_id = body.device_id.trim().to_string();
    let name = body.name.trim().to_string();
    if dev_id.is_empty() || name.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            "device_id dan nama gateway wajib diisi".to_string(),
        ));
    }

    let gw_id = Uuid::new_v4();
    let (raw_token, token_hash, token_prefix) = generate_gateway_token();
    let limit = body.max_req_per_min.unwrap_or(15).max(0);

    sqlx::query(
        r#"
        INSERT INTO gateways (id, user_id, profile_id, device_id, name, token_hash, token_prefix, max_req_per_min)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(gw_id)
    .bind(body.user_id)
    .bind(body.profile_id)
    .bind(&dev_id)
    .bind(&name)
    .bind(&token_hash)
    .bind(&token_prefix)
    .bind(limit)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::CONFLICT, format!("Gagal buat gateway: {e}")))?;

    Ok(Json(serde_json::json!({
        "id": gw_id,
        "device_id": dev_id,
        "token": raw_token,
        "token_prefix": token_prefix,
        "max_req_per_min": limit
    })))
}

#[derive(Deserialize)]
pub struct UpdateGatewayReq {
    pub profile_id: Option<Uuid>,
    pub max_req_per_min: Option<i32>,
    pub drop_mode: Option<bool>,
    pub name: Option<String>,
}

pub async fn update_gateway(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(gw_id): Path<Uuid>,
    Json(body): Json<UpdateGatewayReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    sqlx::query(
        r#"
        UPDATE gateways
        SET profile_id = COALESCE($2, profile_id),
            max_req_per_min = COALESCE($3, max_req_per_min),
            drop_mode = COALESCE($4, drop_mode),
            name = COALESCE($5, name)
        WHERE id = $1
        "#,
    )
    .bind(gw_id)
    .bind(body.profile_id)
    .bind(body.max_req_per_min)
    .bind(body.drop_mode)
    .bind(body.name)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn regenerate_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(gw_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    let (raw_token, token_hash, token_prefix) = generate_gateway_token();
    sqlx::query("UPDATE gateways SET token_hash = $2, token_prefix = $3 WHERE id = $1")
        .bind(gw_id)
        .bind(&token_hash)
        .bind(&token_prefix)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({
        "token": raw_token,
        "token_prefix": token_prefix
    })))
}

pub async fn delete_gateway(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(gw_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    sqlx::query("DELETE FROM gateways WHERE id = $1")
        .bind(gw_id)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct CreateProfileReq {
    pub slug: String,
    pub name: String,
    pub brand: String,
    pub mapping_json: Value,
}

pub async fn create_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateProfileReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    let _: InverterMapping = serde_json::from_value(body.mapping_json.clone())
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("Format mapping_json salah: {e}")))?;

    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO inverter_profiles (id, slug, name, brand, mapping_json) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(id)
    .bind(body.slug.trim())
    .bind(body.name.trim())
    .bind(body.brand.trim())
    .bind(&body.mapping_json)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::CONFLICT, format!("Gagal buat profile: {e}")))?;

    Ok(Json(serde_json::json!({ "id": id })))
}

#[derive(Deserialize)]
pub struct UpdateProfileReq {
    pub name: Option<String>,
    pub brand: Option<String>,
    pub mapping_json: Option<Value>,
}

pub async fn update_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(prof_id): Path<Uuid>,
    Json(body): Json<UpdateProfileReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    if let Some(ref mj) = body.mapping_json {
        let _: InverterMapping = serde_json::from_value(mj.clone())
            .map_err(|e| (StatusCode::BAD_REQUEST, format!("Format mapping_json salah: {e}")))?;
    }
    sqlx::query(
        r#"
        UPDATE inverter_profiles
        SET name = COALESCE($2, name),
            brand = COALESCE($3, brand),
            mapping_json = COALESCE($4, mapping_json),
            updated_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(prof_id)
    .bind(body.name)
    .bind(body.brand)
    .bind(body.mapping_json)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn delete_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(prof_id): Path<Uuid>,
) -> Result<Json<Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    sqlx::query("DELETE FROM inverter_profiles WHERE id = $1")
        .bind(prof_id)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn admin_approve_invoice(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(inv_id): Path<Uuid>,
) -> Result<Json<Value>, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    let plan_id = crate::routes::saas::activate_invoice(&state.db, inv_id, "ADMIN_APPROVED").await?;
    let _ = sqlx::query(
        "INSERT INTO admin_audit_logs (action, detail) VALUES ('approve_invoice', $1)",
    )
    .bind(format!("invoice={inv_id} plan={plan_id}"))
    .execute(&state.db)
    .await;
    Ok(Json(serde_json::json!({ "ok": true, "plan_id": plan_id })))
}
