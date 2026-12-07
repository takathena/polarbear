// GET /api/meta, GET /api/geocode, POST /api/device-location — port dari v1.
use crate::auth::{device_visible_to, fetch_device, AuditEntry};
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{gen_id, iso, loc_key as mk_loc_key};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};

/// Parser query string minimal (fallback manual; endpoint kini memakai Query extractor).
#[allow(dead_code)]
pub fn parse_query(q: Option<&str>) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    let Some(q) = q else { return out };
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        out.insert(urldecode(k), urldecode(v));
    }
    out
}

fn urldecode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = vec![];
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                let hexs = std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("");
                if let Ok(v) = u8::from_str_radix(hexs, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
                out.push(b[i]);
                i += 1;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

// GET /api/meta
pub async fn get_meta(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth(&state, &headers).await?;
    let is_admin = user.role == "admin";

    let profiles: Vec<(String, String, String, Option<String>, String, String)> = sqlx::query_as(
        "SELECT key, vendor, model, description, writable_json, metrics_json FROM profiles ORDER BY key ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let settings: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM app_settings")
        .fetch_all(&state.pool)
        .await?;
    let settings_map: std::collections::HashMap<String, String> = settings.into_iter().collect();

    let mut users: Vec<Value> = vec![];
    if is_admin {
        let all: Vec<(String, String, String, String, bool, f64, String, bool, bool)> = sqlx::query_as(
            "SELECT id, name, email, role, is_active, rate_rp_per_kwh, locale, telegram_enabled, (bot_token IS NOT NULL) \
             FROM users ORDER BY created_at ASC",
        )
        .fetch_all(&state.pool)
        .await?;
        users = all
            .into_iter()
            .map(|u| {
                json!({
                    "id": u.0, "name": u.1, "email": u.2, "role": u.3, "isActive": u.4,
                    "rateRpPerKwh": u.5, "locale": u.6, "telegramEnabled": u.7, "hasBot": u.8,
                })
            })
            .collect();
    }

    // lokasi device (untuk panel cuaca client)
    let locs: Vec<(String, String, Option<f64>, Option<f64>, Option<String>)> = if is_admin {
        sqlx::query_as("SELECT id, name, lat, lon, location FROM devices")
            .fetch_all(&state.pool)
            .await?
    } else {
        sqlx::query_as("SELECT id, name, lat, lon, location FROM devices WHERE owner_user_id = $1")
            .bind(&user.id)
            .fetch_all(&state.pool)
            .await?
    };

    Ok(Json(json!({
        "user": user,
        "users": users,
        "profiles": profiles.iter().map(|p| json!({
            "key": p.0, "vendor": p.1, "model": p.2, "description": p.3,
            "writable": serde_json::from_str::<Value>(&p.4).unwrap_or(json!([])),
            "metrics": serde_json::from_str::<Value>(&p.5).unwrap_or(json!([])),
        })).collect::<Vec<_>>(),
        "appSettings": {
            "server_url": settings_map.get("server_url").cloned().unwrap_or_default(),
            "weather_thresholds": settings_map.get("weather_thresholds").cloned().unwrap_or_default(),
            "admin_whatsapp": settings_map.get("admin_whatsapp").cloned().unwrap_or_default(),
        },
        "locations": locs.iter().map(|l| json!({
            "id": l.0, "name": l.1, "lat": l.2, "lon": l.3, "location": l.4,
        })).collect::<Vec<_>>(),
    })))
}

// GET /api/geocode?q=
pub async fn geocode_route(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    crate::auth::require_auth(&state, &headers).await?;
    let qp = q;
    let qtext = qp.get("q").cloned().unwrap_or_default();
    if qtext.trim().len() < 2 {
        return Ok(Json(json!({ "results": [] })));
    }
    Ok(Json(crate::weather::geocode(&state, qtext.trim()).await))
}

// POST /api/device-location — pemilik device atau admin (F-8)
pub async fn device_location(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth_writable(&state, &headers).await?;
    let b = body.0;
    let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let label = b.get("label").and_then(|v| v.as_str()).map(|s| s.to_string());
    let lat = b.get("lat").and_then(|v| v.as_f64());
    let lon = b.get("lon").and_then(|v| v.as_f64());
    if device_id.is_empty() || lat.is_none() || lon.is_none() {
        return Err(ApiError::bad("missing_fields"));
    }
    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let device = vis;

    let (lat, lon) = (lat.unwrap(), lon.unwrap());
    let lk = mk_loc_key(lat, lon);
    sqlx::query("UPDATE devices SET location = $2, lat = $3, lon = $4, loc_key = $5 WHERE id = $1")
        .bind(&device_id)
        .bind(label.clone().filter(|s| !s.is_empty()))
        .bind(lat)
        .bind(lon)
        .bind(&lk)
        .execute(&state.pool)
        .await?;

    let ok = crate::weather::refresh_weather(&state, &lk).await;

    let actor_str = if user.role == "admin" {
        "admin".to_string()
    } else {
        format!("client:{}", user.email)
    };
    crate::auth::audit(&state.pool, AuditEntry {
        device_id: Some(&device_id),
        user_id: Some(&user.id),
        actor: &actor_str,
        action: "device_location",
        target: Some(&device.name),
        old_val: None,
        new_val: Some(format!("{label:?} ({lat},{lon})")),
        status: None,
        detail: Some(if ok { "cuaca disinkronkan" } else { "fetch cuaca gagal — pakai data lama" }),
    })
    .await;

    Ok(Json(json!({ "ok": true, "weatherUpdated": ok, "locKey": lk })))
}

// POST /api/device-image {deviceId, imageUrl} — pemilik device atau admin.
// URL kosong menghapus foto (kartu kembali ke ilustrasi bawaan).
pub async fn device_image(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth_writable(&state, &headers).await?;
    let b = body.0;
    let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let raw = b.get("imageUrl").and_then(|v| v.as_str()).unwrap_or("").trim();
    if device_id.is_empty() || raw.len() > 800 {
        return Err(ApiError::bad("missing_fields"));
    }
    let image_url: Option<String> = if raw.is_empty() {
        None
    } else if raw.starts_with("http://") || raw.starts_with("https://") {
        Some(raw.to_string())
    } else {
        return Err(ApiError::bad("invalid_image_url"));
    };
    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let device = vis;

    sqlx::query("UPDATE devices SET image_url = $2 WHERE id = $1")
        .bind(&device_id)
        .bind(&image_url)
        .execute(&state.pool)
        .await?;

    let actor_str = if user.role == "admin" {
        "admin".to_string()
    } else {
        format!("client:{}", user.email)
    };
    crate::auth::audit(&state.pool, AuditEntry {
        device_id: Some(&device_id),
        user_id: Some(&user.id),
        actor: &actor_str,
        action: "device_image",
        target: Some(&device.name),
        old_val: None,
        new_val: Some(image_url.clone().unwrap_or_else(|| "(dihapus)".into())),
        status: None,
        detail: None,
    })
    .await;

    Ok(Json(json!({ "ok": true, "imageUrl": image_url })))
}

// util export dipakai modul lain
pub fn _unused_marker() -> String {
    iso(chrono::Utc::now());
    gen_id()
}
