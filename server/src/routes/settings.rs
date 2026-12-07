// POST /api/settings + GET /api/device-settings — port dari v1 (F-5, DR-24)
// dengan perbaikan P0-6: `values` = nilai terlapor (dari inverter), `desired`
// dipisah; write antrean tidak lagi menimpa nilai aktual secara optimistis.
use crate::auth::{device_visible_to, fetch_device, AuditEntry};
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{gen_id, iso, js_round};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

// POST /api/settings
pub async fn queue_setting(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth_writable(&state, &headers).await?;
    let b = body.0;
    let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let key = b.get("key").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let value = b.get("value").cloned().unwrap_or(Value::Null);
    let confirm_danger = b.get("confirmDanger").and_then(|v| v.as_bool()).unwrap_or(false);

    if device_id.is_empty() || key.is_empty() {
        return Err(ApiError::bad("missing_fields"));
    }

    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let device = vis;

    let profile: Option<(String,)> = sqlx::query_as("SELECT writable_json FROM profiles WHERE key = $1")
        .bind(&device.profile_key)
        .fetch_optional(&state.pool)
        .await?;
    let Some((writable_json,)) = profile else {
        return Err(ApiError::bad("no_profile"));
    };
    let writable = crate::contract::parse_writable(&writable_json);
    let Some(spec) = writable.iter().find(|w| w.id == key).cloned() else {
        return Err(ApiError::bad("not_writable"));
    };

    // validasi nilai (port v1)
    let numeric: i64 = if spec.r#type.as_deref() == Some("bool") {
        match &value {
            Value::Bool(true) => 1,
            Value::String(s) if s == "true" => 1,
            Value::Number(n) if n.as_i64() == Some(1) => 1,
            _ => 0,
        }
    } else if let Some(opts) = &spec.options {
        let vs = match &value {
            Value::String(s) => s.clone(),
            other => other.to_string().trim_matches('"').to_string(),
        };
        match opts.iter().position(|o| *o == vs) {
            Some(idx) => idx as i64,
            None => {
                return Err(ApiError::bad("bad_value")
                    .with("detail", "nilai tidak ada di daftar opsi profil"))
            }
        }
    } else if let Some(chs) = &spec.choices {
        // Pilihan dengan nilai register eksplisit. Terima angka atau label.
        let picked = match &value {
            Value::Number(n) => n
                .as_i64()
                .filter(|v| chs.iter().any(|c| c.value == *v)),
            Value::String(s) => chs
                .iter()
                .find(|c| c.label == *s)
                .map(|c| c.value)
                .or_else(|| {
                    s.parse::<i64>()
                        .ok()
                        .filter(|v| chs.iter().any(|c| c.value == *v))
                }),
            _ => None,
        };
        match picked {
            Some(v) => v,
            None => {
                return Err(ApiError::bad("bad_value")
                    .with("detail", "nilai tidak ada di daftar pilihan profil"))
            }
        }
    } else {
        let scale = spec.scale.unwrap_or(1.0);
        let raw = value.as_f64().unwrap_or(f64::NAN) / scale;
        let numeric_f = js_round(raw);
        if !numeric_f.is_finite()
            || spec.min.map(|mn| numeric_f < js_round(mn / scale)).unwrap_or(false)
            || spec.max.map(|mx| numeric_f > js_round(mx / scale)).unwrap_or(false)
        {
            let rentang = format!(
                "rentang aman profil: {}–{}{}",
                spec.min.map(|v| v.to_string()).unwrap_or_else(|| "?".into()),
                spec.max.map(|v| v.to_string()).unwrap_or_else(|| "?".into()),
                if scale != 1.0 { format!(" (skala {scale})") } else { String::new() },
            );
            return Err(ApiError::bad("out_of_range").with("detail", rentang));
        }
        numeric_f as i64
    };

    // danger → wajib konfirmasi eksplisit (DR-24)
    if spec.danger.unwrap_or(false) && !confirm_danger {
        return Err(ApiError::new(axum::http::StatusCode::PRECONDITION_REQUIRED, "danger_confirm_required")
            .with("label", spec.label.clone()));
    }

    // rate limit 1 command/device/10s (DR-24)
    let now_ms = crate::auth::now_ms();
    {
        let mut map = state.cmd_rl.lock().unwrap();
        let last = map.get(&device_id).copied().unwrap_or(0);
        if now_ms - last < 10_000 {
            let retry = ((10_000 - (now_ms - last)) as f64 / 1000.0).ceil() as i64;
            return Err(ApiError::new(axum::http::StatusCode::TOO_MANY_REQUESTS, "rate_limited")
                .with("retryInSec", retry));
        }
    }

    // nilai lama (dari reported; fallback desired) utk audit
    let cur: Option<(String, String)> = sqlx::query_as("SELECT values, desired FROM device_settings WHERE device_id = $1")
        .bind(&device_id)
        .fetch_optional(&state.pool)
        .await?;
    let reported: Value = cur
        .as_ref()
        .and_then(|c| serde_json::from_str::<Value>(&c.0).ok())
        .unwrap_or(Value::Null);
    let old_value = reported.get(&key).cloned().unwrap_or(Value::Null);

    // antrean harus kosong (satu perintah dalam penerbangan)
    let inflight: i64 = sqlx::query_scalar(
        "SELECT COUNT(1) FROM commands WHERE device_id = $1 AND status IN ('pending','sent')",
    )
    .bind(&device_id)
    .fetch_one(&state.pool)
    .await?;
    if inflight > 0 {
        return Err(ApiError::new(axum::http::StatusCode::CONFLICT, "queue_busy")
            .with("detail", "perintah sebelumnya belum dikonfirmasi device"));
    }

    {
        let mut map = state.cmd_rl.lock().unwrap();
        map.insert(device_id.clone(), now_ms);
    }

    let scale = spec.scale.unwrap_or(1.0);
    let shown_new = if let Some(opts) = &spec.options {
        Value::String(opts[numeric as usize % opts.len()].clone())
    } else if spec.r#type.as_deref() == Some("bool") {
        Value::Bool(numeric == 1)
    } else if spec.choices.is_some() {
        Value::from(numeric)
    } else {
        Value::from(numeric as f64 * scale)
    };
    let shown_old: Option<String> = if old_value.is_null() {
        None
    } else if spec.options.is_some() {
        old_value.as_str().map(|s| s.to_string())
    } else if spec.r#type.as_deref() == Some("bool") {
        old_value.as_bool().map(|b| b.to_string())
    } else {
        old_value
            .as_f64()
            .map(|v| (v / scale).to_string())
    };

    let cmd_id = gen_id();
    sqlx::query(
        "INSERT INTO commands (id, device_id, reg, value, label, key, old_shown, detail) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(&cmd_id)
    .bind(&device_id)
    .bind(spec.reg as i32)
    .bind(numeric as i32)
    .bind(&spec.label)
    .bind(&key)
    .bind(shown_old.clone())
    .bind(format!("via UI oleh {}", if user.role == "admin" { "admin" } else { "client" }))
    .execute(&state.pool)
    .await?;

    // P0-6: simpan keinginan di `desired` — `values` (terlapor) tidak disentuh
    // sampai read-back device menyatakan berhasil.
    let desired_merge = json!({ &key: shown_new }).to_string();
    let _ = sqlx::query(
        "INSERT INTO device_settings (device_id, desired) VALUES ($1, $2) \
         ON CONFLICT (device_id) DO UPDATE SET \
           desired = (COALESCE(device_settings.desired::jsonb,'{}'::jsonb) || $2::jsonb)::text",
    )
    .bind(&device_id)
    .bind(&desired_merge)
    .execute(&state.pool)
    .await;

    let plain_new = match &shown_new {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let actor_str = if user.role == "admin" {
        "admin".to_string()
    } else {
        format!("client:{}", user.email)
    };
    crate::auth::audit(&state.pool, AuditEntry {
        device_id: Some(&device_id),
        user_id: Some(&user.id),
        actor: &actor_str,
        action: "write_setting",
        target: Some(&format!("{} (reg {})", spec.label, spec.reg)),
        old_val: shown_old.clone(),
        new_val: Some(plain_new.clone()),
        status: Some("queued"),
        detail: Some(&format!("command {cmd_id} menunggu device (FC6 + read-back)")),
    })
    .await;

    let actor_label = if user.role == "admin" { "admin" } else { "client" };
    let alert_msg = if let Some(old) = &shown_old {
        format!("Pengaturan \"{}\" diubah {} → {} oleh {} — menunggu konfirmasi read-back.",
            spec.label, old, plain_new, actor_label)
    } else {
        format!("Pengaturan \"{}\" diubah ke {} oleh {} — menunggu konfirmasi read-back.",
            spec.label, plain_new, actor_label)
    };
    let _ = sqlx::query(
        "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'setting_changed','info',$3)",
    )
    .bind(gen_id())
    .bind(&device_id)
    .bind(&alert_msg)
    .execute(&state.pool)
    .await;

    Ok(Json(json!({ "ok": true, "commandId": cmd_id, "queued": true, "label": spec.label })))
}

// GET /api/device-settings?deviceId=
pub async fn get_device_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth(&state, &headers).await?;
    let qp = q;
    let device_id = qp.get("deviceId").cloned().unwrap_or_default();
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }
    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let _ = vis;

    let row: Option<(String, String, Option<chrono::DateTime<Utc>>)> = sqlx::query_as(
        "SELECT values, desired, synced_at FROM device_settings WHERE device_id = $1",
    )
    .bind(&device_id)
    .fetch_optional(&state.pool)
    .await?;
    let values: Value = row
        .as_ref()
        .and_then(|r| serde_json::from_str::<Value>(&r.0).ok())
        .unwrap_or(json!({}));
    let desired: Value = row
        .as_ref()
        .and_then(|r| serde_json::from_str::<Value>(&r.1).ok())
        .unwrap_or(json!({}));
    let synced_at = row.as_ref().and_then(|r| r.2);

    let pending: Vec<(String, String, i32, String, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, label, value, status, created_at FROM commands \
         WHERE device_id = $1 AND status IN ('pending','sent') ORDER BY created_at DESC LIMIT 10",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?;

    let recent: Vec<(String, String, i32, String, Option<String>, Option<String>, chrono::DateTime<Utc>, Option<chrono::DateTime<Utc>>)> =
        sqlx::query_as(
            "SELECT id, label, value, status, old_shown, result_detail, created_at, result_at FROM commands \
             WHERE device_id = $1 AND status IN ('ack_ok','ack_fail','expired') ORDER BY created_at DESC LIMIT 10",
        )
        .bind(&device_id)
        .fetch_all(&state.pool)
        .await?;

    Ok(Json(json!({
        "values": values,
        "desired": desired,
        "syncedAt": synced_at.map(iso),
        "pending": pending.iter().map(|c| json!({
            "id": c.0, "label": c.1, "value": c.2, "status": c.3, "createdAt": iso(c.4),
        })).collect::<Vec<_>>(),
        "recent": recent.iter().map(|c| json!({
            "id": c.0, "label": c.1, "value": c.2, "status": c.3,
            "oldShown": c.4, "resultDetail": c.5, "createdAt": iso(c.6), "resultAt": c.7.map(iso),
        })).collect::<Vec<_>>(),
    })))
}
