use crate::auth::{extract_cookie, resolve_gateway_role, SessionRole, SESSION_COOKIE};
use crate::profile::{InverterMapping, PollConfig};
use crate::state::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, Timelike, Utc};
use serde::Deserialize;
use serde_json::Value;
use sqlx::{PgPool, Row};
use std::collections::HashMap;
use uuid::Uuid;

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

pub fn explain_fault(code: i64) -> &'static str {
    match code {
        0 => "Normal (tidak ada gangguan)",
        1 => "Kipas inverter bermasalah / terhalang",
        2 => "Suhu inverter terlalu panas (Overtemperature)",
        3 => "Voltase baterai terlalu tinggi",
        4 => "Voltase baterai terlalu rendah",
        5 => "Korsleting / arus berlebih pada output",
        6 => "Voltase output inverter terlalu tinggi",
        7 => "Beban berlebih (Overload) — kurangi pemakaian",
        8 => "Voltase bus DC terlalu tinggi",
        _ => "Gangguan sistem inverter — periksa panel & baterai",
    }
}

#[derive(Deserialize)]
pub struct GwQuery {
    pub gateway_id: Uuid,
}

pub async fn get_insights(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<GwQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let _ = resolve_gateway_role(&state.db, user_id, q.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    let user_row = sqlx::query(
        "SELECT latitude, longitude, tz_offset_min, currency, tariff_per_kwh FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let lat: f64 = user_row.get("latitude");
    let lon: f64 = user_row.get("longitude");
    let tz: i32 = user_row.get("tz_offset_min");
    let curr: String = user_row.get("currency");
    let tariff: f64 = user_row.get("tariff_per_kwh");

    let gw = sqlx::query(
        "SELECT name, drop_mode, last_seen, last_ok, last_live FROM gateways WHERE id = $1",
    )
    .bind(q.gateway_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    let last_seen: Option<DateTime<Utc>> = gw.get("last_seen");
    let online = last_seen
        .map(|t| (Utc::now() - t).num_seconds() < state.cfg.offline_after_s)
        .unwrap_or(false);
    let drop_mode: bool = gw.get("drop_mode");
    let live: Option<Value> = gw.get("last_live");

    let soc = live.as_ref().and_then(|v| v.get("soc")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let pv_w = live.as_ref().and_then(|v| v.get("pv1_w")).and_then(|v| v.as_f64()).unwrap_or(0.0)
        + live.as_ref().and_then(|v| v.get("pv2_w")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let fault = live.as_ref().and_then(|v| v.get("fault")).and_then(|v| v.as_i64()).unwrap_or(0);

    let offset = FixedOffset::east_opt(tz * 60).unwrap_or_else(|| FixedOffset::east_opt(7 * 3600).unwrap());
    let today = Utc::now().with_timezone(&offset).date_naive();
    let month_start = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap();

    let sav_row = sqlx::query(
        r#"
        SELECT
            COALESCE(SUM(CASE WHEN day = $2 THEN pv_kwh ELSE 0 END), 0) AS today_kwh,
            COALESCE(SUM(CASE WHEN day = $2 THEN savings_amount ELSE 0 END), 0) AS today_sav,
            COALESCE(SUM(pv_kwh), 0) AS month_kwh,
            COALESCE(SUM(savings_amount), 0) AS month_sav
        FROM daily_savings WHERE gateway_id = $1 AND day >= $3
        "#,
    )
    .bind(q.gateway_id)
    .bind(today)
    .bind(month_start)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let today_sav: f64 = sav_row.get("today_sav");
    let month_kwh: f64 = sav_row.get("month_kwh");
    let month_sav: f64 = sav_row.get("month_sav");
    let co2_saved_kg = ((month_kwh * 0.85) * 10.0).round() / 10.0;

    let weather = state.weather.get_weather(lat, lon, tz).await;
    let mut anomaly: Option<String> = None;
    if online && weather.solar_radiation_wm2 > 350.0 && pv_w < 100.0 {
        anomaly = Some(format!(
            "Radiasi matahari cukup tinggi ({:.0} W/m²), namun produksi PV hanya {:.0} W. Periksa kebersihan panel atau bayangan.",
            weather.solar_radiation_wm2, pv_w
        ));
    }

    let headline = if drop_mode {
        "Gateway dinonaktifkan oleh Admin (Drop Mode)".to_string()
    } else if !online {
        let last_txt = last_seen
            .map(|t| t.with_timezone(&offset).format("%H:%M").to_string())
            .unwrap_or_else(|| "-".to_string());
        format!("Offline · Data terakhir pukul {last_txt}")
    } else if fault > 0 {
        format!("Gangguan: {}", explain_fault(fault))
    } else {
        format!(
            "Semua normal · Baterai {:.0}% · Hemat {} {} hari ini",
            soc,
            curr,
            (today_sav.round() as i64)
        )
    };

    Ok(Json(serde_json::json!({
        "headline": headline,
        "fault_code": fault,
        "fault_explanation": explain_fault(fault),
        "anomaly": anomaly,
        "monthly_report": {
            "month_kwh": (month_kwh * 100.0).round() / 100.0,
            "month_savings": month_sav.round(),
            "co2_saved_kg": co2_saved_kg,
            "currency": curr,
            "tariff_per_kwh": tariff
        }
    })))
}

// --- AUTOMATION RULES & PRESET MUSIM ---

pub async fn list_automation_rules(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<GwQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let _ = resolve_gateway_role(&state.db, user_id, q.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    let rows = sqlx::query(
        "SELECT id, name, condition_type, threshold, reg, target_value, enabled, last_triggered_at FROM automation_rules WHERE gateway_id = $1 ORDER BY id DESC",
    )
    .bind(q.gateway_id)
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let rules: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<i64, _>("id"),
                "name": r.get::<String, _>("name"),
                "condition_type": r.get::<String, _>("condition_type"),
                "threshold": r.get::<f64, _>("threshold"),
                "reg": r.get::<i32, _>("reg"),
                "target_value": r.get::<i32, _>("target_value"),
                "enabled": r.get::<bool, _>("enabled"),
                "last_triggered_at": r.get::<Option<DateTime<Utc>>, _>("last_triggered_at"),
            })
        })
        .collect();
    Ok(Json(serde_json::json!({ "rules": rules })))
}

#[derive(Deserialize)]
pub struct CreateRuleReq {
    pub gateway_id: Uuid,
    pub name: String,
    pub condition_type: String,
    pub threshold: f64,
    pub reg: i32,
    pub target_value: f64,
}

pub async fn create_automation_rule(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateRuleReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let role = resolve_gateway_role(&state.db, user_id, body.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;
    if role == "viewer" {
        return Err((StatusCode::FORBIDDEN, "Peran Viewer tidak dapat membuat aturan".to_string()));
    }
    if !matches!(body.condition_type.as_str(), "soc_lt" | "soc_gt" | "hour_eq") {
        return Err((StatusCode::BAD_REQUEST, "condition_type tidak valid".to_string()));
    }

    // Batas maksimal 10 aturan per gateway
    let cnt: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM automation_rules WHERE gateway_id = $1")
        .bind(body.gateway_id)
        .fetch_one(&state.db)
        .await
        .unwrap_or(0);
    if cnt >= 10 {
        return Err((StatusCode::BAD_REQUEST, "Maksimal 10 aturan otomatis per gateway".to_string()));
    }

    // Validasi register & nilai terhadap profil inverter gateway (cegah bypass whitelist!)
    let gw_row = sqlx::query(
        "SELECT p.mapping_json FROM gateways g LEFT JOIN inverter_profiles p ON p.id = g.profile_id WHERE g.id = $1",
    )
    .bind(body.gateway_id)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mapping_val: Option<Value> = gw_row.get("mapping_json");
    let mapping: InverterMapping = mapping_val
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_else(|| InverterMapping {
            poll: PollConfig::default(),
            live_fields: HashMap::new(),
            settings: Vec::new(),
        });

    let st = mapping
        .settings
        .iter()
        .find(|s| s.reg == body.reg && s.writable)
        .ok_or((StatusCode::BAD_REQUEST, "Register tidak diizinkan pada model inverter ini".to_string()))?;

    let raw_target = if st.kind == "enum" {
        let v = body.target_value as i32;
        if !st
            .options
            .as_ref()
            .map(|o| o.contains_key(&v.to_string()))
            .unwrap_or(false)
        {
            return Err((StatusCode::BAD_REQUEST, "Nilai target enum tidak valid".to_string()));
        }
        v
    } else {
        let min = st.min.unwrap_or(0.0);
        let max = st.max.unwrap_or(0.0);
        if body.target_value < min || body.target_value > max {
            return Err((StatusCode::BAD_REQUEST, format!("Nilai target harus antara {min} dan {max}")));
        }
        (body.target_value / st.scale.unwrap_or(1.0)).round() as i32
    };

    let row = sqlx::query(
        "INSERT INTO automation_rules (gateway_id, user_id, name, condition_type, threshold, reg, target_value) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    )
    .bind(body.gateway_id)
    .bind(user_id)
    .bind(body.name.trim())
    .bind(&body.condition_type)
    .bind(body.threshold)
    .bind(body.reg)
    .bind(raw_target)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "id": row.get::<i64, _>("id") })))
}

pub async fn delete_automation_rule(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(rule_id): Path<i64>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let gw_id: Uuid = sqlx::query_scalar("SELECT gateway_id FROM automation_rules WHERE id = $1")
        .bind(rule_id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Aturan tidak ditemukan".to_string()))?;

    let role = resolve_gateway_role(&state.db, user_id, gw_id)
        .await
        .ok_or((StatusCode::FORBIDDEN, "Akses ditolak".to_string()))?;
    if role == "viewer" {
        return Err((StatusCode::FORBIDDEN, "Peran Viewer tidak dapat menghapus aturan".to_string()));
    }

    sqlx::query("DELETE FROM automation_rules WHERE id = $1")
        .bind(rule_id)
        .execute(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct PresetReq {
    pub gateway_id: Uuid,
    pub preset: String, // "hujan" | "kemarau"
}

pub async fn apply_season_preset(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<PresetReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let role = resolve_gateway_role(&state.db, user_id, body.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;
    if role == "viewer" {
        return Err((StatusCode::FORBIDDEN, "Peran Viewer tidak dapat mengubah preset".to_string()));
    }

    let gw = sqlx::query(
        r#"
        SELECT g.last_seen, g.last_holding, g.drop_mode, p.mapping_json
        FROM gateways g LEFT JOIN inverter_profiles p ON p.id = g.profile_id
        WHERE g.id = $1
        "#,
    )
    .bind(body.gateway_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    if gw.get::<bool, _>("drop_mode") {
        return Err((StatusCode::CONFLICT, "Gateway dalam Drop Mode".to_string()));
    }
    let last_seen: Option<DateTime<Utc>> = gw.get("last_seen");
    let is_online = last_seen
        .map(|t| (Utc::now() - t).num_seconds() <= state.cfg.offline_after_s)
        .unwrap_or(false);
    if !is_online {
        return Err((StatusCode::CONFLICT, "Device offline".to_string()));
    }

    let mapping_val: Option<Value> = gw.get("mapping_json");
    let mapping: InverterMapping = mapping_val
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_else(|| InverterMapping {
            poll: PollConfig::default(),
            live_fields: HashMap::new(),
            settings: Vec::new(),
        });

    let st = mapping
        .settings
        .iter()
        .find(|s| s.key == "charge_cfg" && s.writable)
        .ok_or((
            StatusCode::BAD_REQUEST,
            "Model inverter ini belum mendukung preset musim otomatis".to_string(),
        ))?;

    let (charge_val, label) = match body.preset.as_str() {
        "hujan" => (1, "Preset Musim Hujan (Panel + PLN)"),
        "kemarau" => (2, "Preset Musim Kemarau (Panel Saja)"),
        _ => return Err((StatusCode::BAD_REQUEST, "Preset harus hujan atau kemarau".to_string())),
    };

    let holding: Value = gw.get("last_holding");
    let old_raw = holding.get(st.reg.to_string()).and_then(|v| v.as_i64()).map(|v| v as i32);
    if old_raw == Some(charge_val) {
        return Ok(Json(serde_json::json!({ "ok": true, "skipped": true, "message": "Inverter sudah dalam mode ini." })));
    }

    sqlx::query(
        "INSERT INTO commands (gateway_id, reg, label, value, old_raw, shown, old_shown, status, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, 'menunggu', $8)",
    )
    .bind(body.gateway_id)
    .bind(st.reg)
    .bind(&st.label)
    .bind(charge_val)
    .bind(old_raw)
    .bind(if charge_val == 1 { "Panel + PLN" } else { "Panel Saja" })
    .bind(old_raw.map(|v| v.to_string()).unwrap_or_default())
    .bind(label)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "ok": true, "message": format!("{label} dikirim ke antrean inverter.") })))
}

/// Evaluasi scheduler/automation rules secara periodik dengan hysteresis 5 menit + EEPROM guard.
pub async fn run_automation_tick(db: &PgPool) {
    let rows = sqlx::query(
        r#"
        SELECT r.id, r.gateway_id, r.name, r.condition_type, r.threshold, r.reg, r.target_value,
               g.last_live, g.last_holding, u.tz_offset_min
        FROM automation_rules r
        JOIN gateways g ON g.id = r.gateway_id
        JOIN users u ON u.id = r.user_id
        WHERE r.enabled = TRUE AND g.drop_mode = FALSE AND g.last_ok = TRUE
          AND (r.last_triggered_at IS NULL OR r.last_triggered_at < NOW() - INTERVAL '5 minutes')
        "#,
    )
    .fetch_all(db)
    .await
    .unwrap_or_default();

    for r in rows {
        let gw_id: Uuid = r.get("gateway_id");
        let rule_id: i64 = r.get("id");
        let name: String = r.get("name");
        let ctype: String = r.get("condition_type");
        let thresh: f64 = r.get("threshold");
        let reg: i32 = r.get("reg");
        let target: i32 = r.get("target_value");
        let tz: i32 = r.get("tz_offset_min");
        let live: Option<Value> = r.get("last_live");
        let holding: Value = r.get("last_holding");

        let offset = FixedOffset::east_opt(tz * 60).unwrap_or_else(|| FixedOffset::east_opt(7 * 3600).unwrap());
        let now_h = Utc::now().with_timezone(&offset).hour() as f64;
        let soc = live.as_ref().and_then(|v| v.get("soc")).and_then(|v| v.as_f64());

        let matched = match ctype.as_str() {
            "soc_lt" => soc.map(|s| s < thresh).unwrap_or(false),
            "soc_gt" => soc.map(|s| s > thresh).unwrap_or(false),
            "hour_eq" => (now_h - thresh).abs() < 0.1,
            _ => false,
        };
        if !matched {
            continue;
        }

        let old_raw = holding.get(reg.to_string()).and_then(|v| v.as_i64()).map(|v| v as i32);
        if old_raw == Some(target) {
            continue;
        }

        let pending = sqlx::query(
            "SELECT 1 FROM commands WHERE gateway_id = $1 AND reg = $2 AND status IN ('menunggu','dikirim') LIMIT 1",
        )
        .bind(gw_id)
        .bind(reg)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .is_some();
        if pending {
            continue;
        }

        let _ = sqlx::query(
            "INSERT INTO commands (gateway_id, reg, label, value, old_raw, shown, old_shown, status, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,'menunggu',$8)",
        )
        .bind(gw_id)
        .bind(reg)
        .bind(&name)
        .bind(target)
        .bind(old_raw)
        .bind(target.to_string())
        .bind(old_raw.map(|v| v.to_string()).unwrap_or_default())
        .bind(format!("Rule: {name}"))
        .execute(db)
        .await;

        let _ = sqlx::query("UPDATE automation_rules SET last_triggered_at = NOW() WHERE id = $1")
            .bind(rule_id)
            .execute(db)
            .await;
    }
}

// --- ADMIN IMPERSONATE (TERCATAT DI DB) ---

pub async fn admin_impersonate(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(target_user_id): Path<Uuid>,
) -> Result<Response, (StatusCode, String)> {
    require_super_admin(&state, &headers).await?;
    let row = sqlx::query("SELECT username FROM users WHERE id = $1")
        .bind(target_user_id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "User tidak ditemukan".to_string()))?;
    let uname: String = row.get("username");

    let _ = sqlx::query(
        "INSERT INTO admin_audit_logs (action, target_user_id, detail) VALUES ('impersonate', $1, $2)",
    )
    .bind(target_user_id)
    .bind(format!("Super Admin masuk sebagai user {uname}"))
    .execute(&state.db)
    .await;

    let token = state
        .sessions
        .create_db(
            &state.db,
            SessionRole::User { user_id: target_user_id, username: uname },
            "admin-impersonate",
            "impersonate",
        )
        .await;
    let sec = if state.cfg.secure_cookies { "; Secure" } else { "" };
    let cookie = format!("{SESSION_COOKIE}={token}; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax{sec}");
    Ok((
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({ "ok": true, "redirect": "/" })),
    )
        .into_response())
}
