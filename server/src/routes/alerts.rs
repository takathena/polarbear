// GET/POST /api/alerts — port dari v1 (F-2, F-7).
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{gen_id, iso};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

async fn unread_count(state: &AppState, admin: bool, user_id: &str) -> i64 {
    if admin {
        sqlx::query_scalar("SELECT COUNT(1) FROM alerts WHERE read_at IS NULL")
            .fetch_one(&state.pool)
            .await
            .unwrap_or(0)
    } else {
        sqlx::query_scalar(
            "SELECT COUNT(1) FROM alerts a JOIN devices d ON d.id = a.device_id \
             WHERE a.read_at IS NULL AND d.owner_user_id = $1",
        )
        .bind(user_id)
        .fetch_one(&state.pool)
        .await
        .unwrap_or(0)
    }
}

pub async fn list_alerts(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth(&state, &headers).await?;
    let qp = q;
    let admin = user.role == "admin";

    if qp.contains_key("count") {
        let unread = unread_count(&state, admin, &user.id).await;
        return Ok(Json(json!({ "unread": unread })));
    }

    let limit: i64 = qp
        .get("limit")
        .and_then(|v| v.parse().ok())
        .unwrap_or(50)
        .clamp(1, 200);

    let rows: Vec<(String, String, String, String, String, String, chrono::DateTime<Utc>, Option<chrono::DateTime<Utc>>, bool)> =
        if admin {
            sqlx::query_as(
                "SELECT a.id, a.device_id, d.name, a.type, a.severity, a.message, a.ts, a.read_at, a.delivered \
                 FROM alerts a JOIN devices d ON d.id = a.device_id ORDER BY a.ts DESC LIMIT $1",
            )
            .bind(limit)
            .fetch_all(&state.pool)
            .await?
        } else {
            sqlx::query_as(
                "SELECT a.id, a.device_id, d.name, a.type, a.severity, a.message, a.ts, a.read_at, a.delivered \
                 FROM alerts a JOIN devices d ON d.id = a.device_id \
                 WHERE d.owner_user_id = $1 ORDER BY a.ts DESC LIMIT $2",
            )
            .bind(&user.id)
            .bind(limit)
            .fetch_all(&state.pool)
            .await?
        };

    let unread = unread_count(&state, admin, &user.id).await;
    Ok(Json(json!({
        "unread": unread,
        "alerts": rows.iter().map(|r| json!({
            "id": r.0, "deviceId": r.1, "deviceName": r.2, "type": r.3,
            "severity": r.4, "message": r.5, "ts": iso(r.6),
            "readAt": r.7.map(iso), "delivered": r.8,
        })).collect::<Vec<_>>(),
    })))
}

pub async fn post_alerts(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth(&state, &headers).await?;
    let b = body.0;
    let action = b.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let admin = user.role == "admin";

    if action == "read" {
        let id = b.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let owner: Option<Option<String>> = sqlx::query_as::<_, (Option<String>,)>(
            "SELECT d.owner_user_id FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.id = $1",
        )
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .map(|r| r.0);
        let Some(owner) = owner else {
            return Err(ApiError::not_found());
        };
        if !admin && owner.as_deref() != Some(user.id.as_str()) {
            return Err(ApiError::forbidden());
        }
        sqlx::query("UPDATE alerts SET read_at = $2 WHERE id = $1")
            .bind(id)
            .bind(Utc::now())
            .execute(&state.pool)
            .await?;
        return Ok(Json(json!({ "ok": true })));
    }

    if action == "readAll" {
        if admin {
            sqlx::query("UPDATE alerts SET read_at = $1 WHERE read_at IS NULL")
                .bind(Utc::now())
                .execute(&state.pool)
                .await?;
        } else {
            sqlx::query(
                "UPDATE alerts SET read_at = $1 WHERE read_at IS NULL AND device_id IN \
                 (SELECT id FROM devices WHERE owner_user_id = $2)",
            )
            .bind(Utc::now())
            .bind(&user.id)
            .execute(&state.pool)
            .await?;
        }
        return Ok(Json(json!({ "ok": true })));
    }

    if action == "test" {
        // Uji kirim ke bot milik user ini (F-7 "Uji Kirim")
        let res = crate::notify::notify_user(
            &state,
            &crate::auth::AuthUser {
                id: user.id.clone(),
                name: String::new(),
                email: user.email.clone(),
                role: user.role.clone(),
                rateRpPerKwh: 0.0,
                locale: user.locale.clone(),
                botToken: user.botToken.clone(),
                chatId: user.chatId.clone(),
                telegramEnabled: true,
                telegramEvents: "*".into(),
                impersonated: false,
            },
            crate::notify::EV_TEST,
            "PolarBear",
            "pengiriman uji",
            true,
        )
        .await;

        let device_id: Option<String> = if admin {
            sqlx::query_scalar("SELECT id FROM devices ORDER BY created_at ASC LIMIT 1")
                .fetch_optional(&state.pool)
                .await?
        } else {
            match sqlx::query_scalar(
                "SELECT id FROM devices WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1",
            )
            .bind(&user.id)
            .fetch_optional(&state.pool)
            .await?
            {
                Some(v) => Some(v),
                None => {
                    // fallback seperti v1: device pertama apa pun (alert test masih perlu device)
                    sqlx::query_scalar("SELECT id FROM devices ORDER BY created_at ASC LIMIT 1")
                        .fetch_optional(&state.pool)
                        .await?
                }
            }
        };
        if let Some(dev) = device_id {
            let message = if res.delivered {
                "Alert uji TERKIRIM ke Telegram Anda. Konfigurasi bot valid."
            } else {
                "Alert uji dibuat di dashboard, tapi pengiriman Telegram GAGAL — periksa bot token & chat id di Pengaturan."
            };
            let _ = sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'test','info',$3,$4)",
            )
            .bind(gen_id())
            .bind(&dev)
            .bind(message)
            .bind(res.delivered)
            .execute(&state.pool)
            .await;
        }
        return Ok(Json(json!({ "ok": true, "delivered": res.delivered, "reason": res.reason })));
    }

    Err(ApiError::bad("unknown_action"))
}
