use crate::alerts::{load_alert_config, validate_webhook_url, AlertConfigDto};
use crate::auth::{extract_cookie, resolve_gateway_role, SessionRole, SESSION_COOKIE};
use crate::influx::HistoryPoint;
use crate::profile::{InverterMapping, PollConfig};
use crate::state::AppState;
use crate::weather::WeatherData;
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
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
        SessionRole::SuperAdmin => Err((
            StatusCode::FORBIDDEN,
            "Akun Super Admin menggunakan Admin Panel (/admin)".to_string(),
        )),
    }
}

#[derive(Deserialize)]
pub struct GatewayQuery {
    pub gateway_id: Uuid,
}

#[derive(Deserialize)]
pub struct SavingsQuery {
    pub gateway_id: Uuid,
    pub days: Option<i64>,
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    pub gateway_id: Uuid,
    pub minutes: Option<i64>,
}

#[derive(Serialize)]
pub struct UserDeviceItem {
    pub id: Uuid,
    pub device_id: String,
    pub name: String,
    pub profile_name: String,
    pub brand: String,
    pub role: String,
    pub online: bool,
    pub drop_mode: bool,
}

pub async fn list_devices(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<UserDeviceItem>>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let rows = sqlx::query(
        r#"
        SELECT DISTINCT ON (g.id) g.id, g.device_id, g.name, g.drop_mode, g.last_seen,
               COALESCE(p.name, 'Default') AS profile_name,
               COALESCE(p.brand, 'Generic') AS brand,
               CASE WHEN g.user_id = $1 THEN 'owner' ELSE COALESCE(m.role, 'viewer') END AS access_role
        FROM gateways g
        LEFT JOIN inverter_profiles p ON p.id = g.profile_id
        LEFT JOIN organizations o ON o.owner_id = g.user_id
        LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = $1
        WHERE g.user_id = $1 OR m.user_id IS NOT NULL
        ORDER BY g.id, g.created_at ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let now = Utc::now();
    let out = rows
        .into_iter()
        .map(|r| {
            let last_seen: Option<DateTime<Utc>> = r.get("last_seen");
            let online = last_seen
                .map(|t| (now - t).num_seconds() < state.cfg.offline_after_s)
                .unwrap_or(false);
            UserDeviceItem {
                id: r.get("id"),
                device_id: r.get("device_id"),
                name: r.get("name"),
                profile_name: r.get("profile_name"),
                brand: r.get("brand"),
                role: r.get("access_role"),
                online,
                drop_mode: r.get("drop_mode"),
            }
        })
        .collect();
    Ok(Json(out))
}

pub async fn get_latest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<GatewayQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let role = resolve_gateway_role(&state.db, user_id, q.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    let row = sqlx::query(
        r#"
        SELECT g.device_id, g.name, g.drop_mode, g.last_seen, g.last_ok, g.last_error, g.last_live, g.last_holding,
               p.mapping_json, COALESCE(p.name, 'Default') AS profile_name
        FROM gateways g
        LEFT JOIN inverter_profiles p ON p.id = g.profile_id
        WHERE g.id = $1
        "#,
    )
    .bind(q.gateway_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    let now = Utc::now();
    let last_seen: Option<DateTime<Utc>> = row.get("last_seen");
    let age_s = last_seen.map(|t| (now - t).num_milliseconds() as f64 / 1000.0);
    let online = age_s
        .map(|a| a < state.cfg.offline_after_s as f64)
        .unwrap_or(false);
    let holding_val: Value = row.get("last_holding");
    let holding_map: HashMap<i32, i32> = holding_val
        .as_object()
        .map(|obj| {
            obj.iter()
                .filter_map(|(k, v)| Some((k.parse::<i32>().ok()?, v.as_i64()? as i32)))
                .collect()
        })
        .unwrap_or_default();

    let mapping_val: Option<Value> = row.get("mapping_json");
    let mapping: InverterMapping = mapping_val
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_else(|| InverterMapping {
            poll: PollConfig::default(),
            live_fields: HashMap::new(),
            settings: Vec::new(),
        });

    let settings: Vec<Value> = mapping
        .settings
        .iter()
        .map(|st| {
            let raw = holding_map.get(&st.reg).copied();
            let display = InverterMapping::fmt_setting_val(st, raw);
            let mut val = serde_json::to_value(st).unwrap();
            if let Some(obj) = val.as_object_mut() {
                obj.insert("raw".into(), serde_json::json!(raw));
                obj.insert("display".into(), serde_json::json!(display));
            }
            val
        })
        .collect();

    Ok(Json(serde_json::json!({
        "online": online,
        "role": role,
        "age_s": age_s.map(|a| (a * 10.0).round() / 10.0),
        "drop_mode": row.get::<bool, _>("drop_mode"),
        "profile_name": row.get::<String, _>("profile_name"),
        "inverter_ok": row.get::<bool, _>("last_ok"),
        "error": row.get::<Option<String>, _>("last_error"),
        "live": row.get::<Option<Value>, _>("last_live"),
        "settings": settings
    })))
}

pub async fn get_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HistoryQuery>,
) -> Result<Json<Vec<HistoryPoint>>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let _ = resolve_gateway_role(&state.db, user_id, q.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    // Tegakkan retensi sesuai paket pemilik gateway
    let ret_row = sqlx::query(
        "SELECT p.retention_days FROM gateways g JOIN users u ON u.id = g.user_id JOIN plans p ON p.id = u.plan_id WHERE g.id = $1",
    )
    .bind(q.gateway_id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    let max_mins = ret_row
        .map(|r| (r.get::<i32, _>("retention_days") as i64) * 1440)
        .unwrap_or(525_600);

    let mins = q.minutes.unwrap_or(60).clamp(1, max_mins);
    let pts = match state.influx.query_history(q.gateway_id, mins).await {
        Ok(p) => p,
        Err(e) => {
            tracing::warn!("InfluxDB query gagal untuk gateway {}: {e}", q.gateway_id);
            Vec::new()
        }
    };
    Ok(Json(pts))
}

#[derive(Deserialize)]
pub struct SettingReq {
    pub gateway_id: Uuid,
    pub reg: i32,
    pub value: f64,
}

pub async fn change_setting(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SettingReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let role = resolve_gateway_role(&state.db, user_id, body.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;
    if role == "viewer" {
        return Err((StatusCode::FORBIDDEN, "Peran Viewer hanya bisa membaca data".to_string()));
    }

    let gw = sqlx::query(
        r#"
        SELECT g.last_seen, g.last_holding, g.drop_mode, p.mapping_json
        FROM gateways g
        LEFT JOIN inverter_profiles p ON p.id = g.profile_id
        WHERE g.id = $1
        "#,
    )
    .bind(body.gateway_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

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
        .find(|s| s.reg == body.reg && s.writable)
        .ok_or((StatusCode::BAD_REQUEST, "Register tidak diizinkan pada model inverter ini".to_string()))?;

    let raw = if st.kind == "enum" {
        let v = body.value as i32;
        if !st
            .options
            .as_ref()
            .map(|o| o.contains_key(&v.to_string()))
            .unwrap_or(false)
        {
            return Err((StatusCode::BAD_REQUEST, "Pilihan invalid".to_string()));
        }
        v
    } else {
        let min = st.min.unwrap_or(0.0);
        let max = st.max.unwrap_or(0.0);
        if body.value < min || body.value > max {
            return Err((StatusCode::BAD_REQUEST, "Di luar batas".to_string()));
        }
        (body.value / st.scale.unwrap_or(1.0)).round() as i32
    };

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

    let pending = sqlx::query(
        "SELECT 1 FROM commands WHERE gateway_id = $1 AND reg = $2 AND status IN ('menunggu','dikirim') LIMIT 1",
    )
    .bind(body.gateway_id)
    .bind(body.reg)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if pending.is_some() {
        return Err((StatusCode::CONFLICT, "Masih ada antrean".to_string()));
    }

    let holding: Value = gw.get("last_holding");
    let old_raw = holding
        .get(body.reg.to_string())
        .and_then(|v| v.as_i64())
        .map(|v| v as i32);
    if old_raw == Some(raw) {
        return Err((
            StatusCode::CONFLICT,
            "Nilai sudah sama dengan nilai aktif di inverter (EEPROM dilindungi)".to_string(),
        ));
    }
    let shown = InverterMapping::fmt_setting_val(st, Some(raw))
        .map(|v| v.to_string().trim_matches('"').to_string());
    let old_shown = InverterMapping::fmt_setting_val(st, old_raw)
        .map(|v| v.to_string().trim_matches('"').to_string());

    let row = sqlx::query(
        r#"
        INSERT INTO commands (gateway_id, reg, label, value, old_raw, shown, old_shown, status, detail)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'menunggu', 'Manual')
        RETURNING id
        "#,
    )
    .bind(body.gateway_id)
    .bind(body.reg)
    .bind(&st.label)
    .bind(raw)
    .bind(old_raw)
    .bind(shown)
    .bind(old_shown)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let cid: i64 = row.get("id");
    Ok(Json(serde_json::json!({ "id": cid })))
}

pub async fn list_commands(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<GatewayQuery>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let _ = resolve_gateway_role(&state.db, user_id, q.gateway_id)
        .await
        .ok_or((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()))?;

    let cur_rows = sqlx::query(
        "SELECT id, reg, label, shown, old_shown, status, detail FROM commands WHERE gateway_id = $1 ORDER BY id DESC LIMIT 15",
    )
    .bind(q.gateway_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let current: Vec<Value> = cur_rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<i64, _>("id"),
                "reg": r.get::<i32, _>("reg"),
                "label": r.get::<String, _>("label"),
                "shown": r.get::<Option<String>, _>("shown"),
                "old_shown": r.get::<Option<String>, _>("old_shown"),
                "status": r.get::<String, _>("status"),
                "detail": r.get::<String, _>("detail"),
            })
        })
        .collect();

    let audit_rows = sqlx::query(
        "SELECT EXTRACT(EPOCH FROM created_at)::BIGINT AS ts, label, old_val, new_val, status, detail FROM audit_logs WHERE gateway_id = $1 ORDER BY created_at DESC LIMIT 30",
    )
    .bind(q.gateway_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let audit: Vec<Value> = audit_rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "ts": r.get::<i64, _>("ts"),
                "label": r.get::<String, _>("label"),
                "old": r.get::<Option<String>, _>("old_val").unwrap_or_default(),
                "new": r.get::<Option<String>, _>("new_val").unwrap_or_default(),
                "status": r.get::<String, _>("status"),
                "detail": r.get::<String, _>("detail"),
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "current": current, "audit": audit })))
}

pub async fn get_weather(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<WeatherData>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let row = sqlx::query("SELECT latitude, longitude, tz_offset_min FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let lat: f64 = row.get("latitude");
    let lon: f64 = row.get("longitude");
    let tz: i32 = row.get("tz_offset_min");
    Ok(Json(state.weather.get_weather(lat, lon, tz).await))
}

#[derive(Serialize)]
pub struct DailySavingItem {
    pub day: NaiveDate,
    pub pv_kwh: f64,
    pub savings_amount: f64,
}

#[derive(Serialize)]
pub struct SavingsSummary {
    pub currency: String,
    pub tariff_per_kwh: f64,
    pub today_kwh: f64,
    pub today_savings: f64,
    pub yesterday_kwh: f64,
    pub yesterday_savings: f64,
    pub this_month_kwh: f64,
    pub this_month_savings: f64,
    pub last_month_kwh: f64,
    pub last_month_savings: f64,
    pub forecast_today_kwh: f64,
    pub forecast_today_savings: f64,
    pub daily_history: Vec<DailySavingItem>,
}

pub async fn get_savings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<SavingsQuery>,
) -> Result<Json<SavingsSummary>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let user_row = sqlx::query(
        "SELECT tariff_per_kwh, currency, latitude, longitude, tz_offset_min FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let tariff: f64 = user_row.get("tariff_per_kwh");
    let currency: String = user_row.get("currency");
    let lat: f64 = user_row.get("latitude");
    let lon: f64 = user_row.get("longitude");
    let tz_offset_min: i32 = user_row.get("tz_offset_min");

    let owns = resolve_gateway_role(&state.db, user_id, q.gateway_id).await;
    if owns.is_none() {
        return Err((StatusCode::NOT_FOUND, "Gateway tidak ditemukan".to_string()));
    }

    let offset = FixedOffset::east_opt(tz_offset_min * 60)
        .unwrap_or_else(|| FixedOffset::east_opt(7 * 3600).unwrap());
    let today = Utc::now().with_timezone(&offset).date_naive();
    let yesterday = today - Duration::days(1);
    let this_month_start = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap();
    let (lm_year, lm_month) = if today.month() == 1 {
        (today.year() - 1, 12)
    } else {
        (today.year(), today.month() - 1)
    };
    let last_month_start = NaiveDate::from_ymd_opt(lm_year, lm_month, 1).unwrap();

    let days = q.days.unwrap_or(14).clamp(1, 365);
    let range_start = today - Duration::days(days - 1);
    let query_since = if range_start < last_month_start {
        range_start
    } else {
        last_month_start
    };

    let rows = sqlx::query(
        r#"
        SELECT day, pv_kwh, savings_amount
        FROM daily_savings
        WHERE gateway_id = $1 AND day >= $2
        ORDER BY day ASC
        "#,
    )
    .bind(q.gateway_id)
    .bind(query_since)
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut today_kwh = 0.0;
    let mut today_sav = 0.0;
    let mut yest_kwh = 0.0;
    let mut yest_sav = 0.0;
    let mut tm_kwh = 0.0;
    let mut tm_sav = 0.0;
    let mut lm_kwh = 0.0;
    let mut lm_sav = 0.0;
    let mut hist_sum_kwh = 0.0;
    let mut hist_days = 0.0;
    let mut daily_history = Vec::new();

    for r in rows {
        let day: NaiveDate = r.get("day");
        let kwh: f64 = r.get("pv_kwh");
        let sav: f64 = r.get("savings_amount");

        if day == today {
            today_kwh = kwh;
            today_sav = sav;
        } else if day == yesterday {
            yest_kwh = kwh;
            yest_sav = sav;
        }
        if day >= this_month_start {
            tm_kwh += kwh;
            tm_sav += sav;
        } else if day >= last_month_start && day < this_month_start {
            lm_kwh += kwh;
            lm_sav += sav;
        }
        if day < today && kwh > 0.0 {
            hist_sum_kwh += kwh;
            hist_days += 1.0;
        }
        if day >= range_start {
            daily_history.push(DailySavingItem {
                day,
                pv_kwh: (kwh * 100.0).round() / 100.0,
                savings_amount: sav.round(),
            });
        }
    }

    // Peramalan / Estimasi penghematan hari ini berdasarkan cuaca + historis
    let weather = state.weather.get_weather(lat, lon, tz_offset_min).await;
    let baseline_kwh = if hist_days > 0.0 {
        (hist_sum_kwh / hist_days).max(3.0)
    } else {
        (today_kwh * 1.4).max(4.0)
    };
    let remaining_est_kwh =
        baseline_kwh * (weather.remaining_sun_hours / 6.0).clamp(0.0, 0.85) * weather.solar_factor;
    let forecast_today_kwh = ((today_kwh + remaining_est_kwh) * 100.0).round() / 100.0;
    let forecast_today_savings = (forecast_today_kwh * tariff).round();

    Ok(Json(SavingsSummary {
        currency,
        tariff_per_kwh: tariff,
        today_kwh: (today_kwh * 100.0).round() / 100.0,
        today_savings: today_sav.round(),
        yesterday_kwh: (yest_kwh * 100.0).round() / 100.0,
        yesterday_savings: yest_sav.round(),
        this_month_kwh: (tm_kwh * 100.0).round() / 100.0,
        this_month_savings: tm_sav.round(),
        last_month_kwh: (lm_kwh * 100.0).round() / 100.0,
        last_month_savings: lm_sav.round(),
        forecast_today_kwh,
        forecast_today_savings,
        daily_history,
    }))
}

#[derive(Deserialize)]
pub struct UpdateTariffReq {
    pub tariff_per_kwh: Option<f64>,
    pub currency: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub dashboard_bg: Option<String>,
    pub tz_offset_min: Option<i32>,
}

pub async fn get_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let row = sqlx::query(
        "SELECT tariff_per_kwh, currency, latitude, longitude, dashboard_bg, tz_offset_min FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({
        "tariff_per_kwh": row.get::<f64, _>("tariff_per_kwh"),
        "currency": row.get::<String, _>("currency"),
        "latitude": row.get::<f64, _>("latitude"),
        "longitude": row.get::<f64, _>("longitude"),
        "dashboard_bg": row.get::<String, _>("dashboard_bg"),
        "tz_offset_min": row.get::<i32, _>("tz_offset_min"),
    })))
}

pub async fn update_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UpdateTariffReq>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    if let Some(t) = body.tariff_per_kwh {
        if t <= 0.0 {
            return Err((StatusCode::BAD_REQUEST, "Tarif harus > 0".to_string()));
        }
    }
    let currency = body
        .currency
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());
    sqlx::query(
        r#"
        UPDATE users
        SET tariff_per_kwh = COALESCE($2, tariff_per_kwh),
            currency = COALESCE($3, currency),
            latitude = COALESCE($4, latitude),
            longitude = COALESCE($5, longitude),
            dashboard_bg = COALESCE($6, dashboard_bg),
            tz_offset_min = COALESCE($7, tz_offset_min)
        WHERE id = $1
        "#,
    )
    .bind(user_id)
    .bind(body.tariff_per_kwh)
    .bind(currency)
    .bind(body.latitude)
    .bind(body.longitude)
    .bind(body.dashboard_bg)
    .bind(body.tz_offset_min)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn get_alerts(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let cfg = load_alert_config(&state.db, user_id).await;
    let rows = sqlx::query(
        r#"
        SELECT a.id, a.gateway_id, g.name AS gateway_name, a.alert_type, a.severity, a.message,
               a.is_active, a.created_at, a.resolved_at
        FROM alert_events a
        JOIN gateways g ON g.id = a.gateway_id
        WHERE a.user_id = $1
        ORDER BY a.created_at DESC
        LIMIT 30
        "#,
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let events: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<i64, _>("id"),
                "gateway_id": r.get::<Uuid, _>("gateway_id"),
                "gateway_name": r.get::<String, _>("gateway_name"),
                "alert_type": r.get::<String, _>("alert_type"),
                "severity": r.get::<String, _>("severity"),
                "message": r.get::<String, _>("message"),
                "is_active": r.get::<bool, _>("is_active"),
                "created_at": r.get::<DateTime<Utc>, _>("created_at"),
                "resolved_at": r.get::<Option<DateTime<Utc>>, _>("resolved_at"),
            })
        })
        .collect();

    Ok(Json(serde_json::json!({ "config": cfg, "events": events })))
}

pub async fn update_alert_config(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<AlertConfigDto>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    if let Err(msg) = validate_webhook_url(&body.webhook_url).await {
        return Err((StatusCode::BAD_REQUEST, msg));
    }
    sqlx::query(
        r#"
        INSERT INTO alert_configs (
            user_id, telegram_chat_id, webhook_url, soc_low_threshold, temp_high_threshold,
            bat_v_low_threshold, cooldown_min, quiet_start_hour, quiet_end_hour, enabled, updated_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
        ON CONFLICT (user_id) DO UPDATE SET
            telegram_chat_id = EXCLUDED.telegram_chat_id,
            webhook_url = EXCLUDED.webhook_url,
            soc_low_threshold = EXCLUDED.soc_low_threshold,
            temp_high_threshold = EXCLUDED.temp_high_threshold,
            bat_v_low_threshold = EXCLUDED.bat_v_low_threshold,
            cooldown_min = EXCLUDED.cooldown_min,
            quiet_start_hour = EXCLUDED.quiet_start_hour,
            quiet_end_hour = EXCLUDED.quiet_end_hour,
            enabled = EXCLUDED.enabled,
            updated_at = NOW()
        "#,
    )
    .bind(user_id)
    .bind(body.telegram_chat_id.trim())
    .bind(body.webhook_url.trim())
    .bind(body.soc_low_threshold)
    .bind(body.temp_high_threshold)
    .bind(body.bat_v_low_threshold)
    .bind(body.cooldown_min.max(1))
    .bind(body.quiet_start_hour.clamp(0, 23))
    .bind(body.quiet_end_hour.clamp(0, 23))
    .bind(body.enabled)
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn list_sessions(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    let list = state.sessions.list_user_sessions(&state.db, user_id).await;
    Ok(Json(serde_json::json!({ "sessions": list })))
}

pub async fn logout_all_sessions(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, String)> {
    let user_id = require_user(&state, &headers).await?;
    state.sessions.logout_all_user(&state.db, user_id).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}
