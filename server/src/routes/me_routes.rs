// PATCH /api/me + POST /api/me/password — port dari v1 + fitur baru P1-12.
use crate::auth::{audit, require_auth_writable, verify_pw, AuditEntry};
use crate::crypto;
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};

// PATCH /api/me
pub async fn patch_me(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth_writable(&state, &headers).await?;
    let b = body.0;

    let mut updates: std::collections::HashMap<&str, Value> = Default::default();
    if let Some(rate) = b.get("rateRpPerKwh").and_then(|v| v.as_f64()) {
        if rate > 0.0 && rate < 100000.0 {
            updates.insert("rate_rp_per_kwh", json!(rate));
        }
    }
    if let Some(locale) = b.get("locale").and_then(|v| v.as_str()) {
        if locale == "id" || locale == "en" {
            updates.insert("locale", json!(locale));
        }
    }
    if let Some(bot) = b.get("botToken").and_then(|v| v.as_str()) {
        updates.insert("bot_token", json!(bot.trim()).map_null_if_empty());
    }
    if let Some(chat) = b.get("chatId").and_then(|v| v.as_str()) {
        updates.insert("chat_id", json!(chat.trim()).map_null_if_empty());
    }
    if let Some(en) = b.get("telegramEnabled").and_then(|v| v.as_bool()) {
        updates.insert("telegram_enabled", json!(en));
    }
    if let Some(evs) = b.get("telegramEvents").and_then(|v| v.as_str()) {
        let allowed = ["fault", "warning", "offline", "low_soc", "high_temp", "over_load"];
        let filtered: Vec<&str> = evs
            .split(',')
            .map(|s| s.trim())
            .filter(|s| allowed.contains(s))
            .collect();
        let val = if filtered.is_empty() { "fault,offline".to_string() } else { filtered.join(",") };
        updates.insert("telegram_events", json!(val));
    }

    if updates.is_empty() {
        return Err(ApiError::bad("nothing_to_update"));
    }

    let before: (f64, bool) = sqlx::query_as(
        "SELECT rate_rp_per_kwh, telegram_enabled FROM users WHERE id = $1",
    )
    .bind(&user.id)
    .fetch_one(&state.pool)
    .await?;

    // Bangun SET dinamis dengan cast eksplisit (nilai di-bind sebagai tipe native)
    enum B {
        S(String),
        F(f64),
        Bo(bool),
    }
    let cast_of = |k: &str| match k {
        "rate_rp_per_kwh" => "::double precision",
        "telegram_enabled" => "::boolean",
        _ => "::text",
    };
    let mut set_parts: Vec<String> = vec![];
    let mut binds: Vec<B> = vec![];
    let mut i = 2;
    for (k, v) in &updates {
        set_parts.push(format!("{k} = ${i}{cast}", i = i, cast = cast_of(k)));
        binds.push(match v {
            Value::Number(n) => B::F(n.as_f64().unwrap_or(0.0)),
            Value::Bool(b) => B::Bo(*b),
            Value::String(s) => B::S(s.clone()),
            other => B::S(other.to_string()),
        });
        i += 1;
    }
    let sql = format!(
        "UPDATE users SET {} WHERE id = $1 RETURNING rate_rp_per_kwh, telegram_enabled",
        set_parts.join(", ")
    );
    let mut q = sqlx::query_as::<_, (f64, bool)>(&sql).bind(&user.id);
    for v in &binds {
        q = match v {
            B::S(s) => q.bind(s),
            B::F(f) => q.bind(*f),
            B::Bo(b) => q.bind(*b),
        };
    }
    let after = q.fetch_one(&state.pool).await?;

    let keys: Vec<&str> = updates.keys().copied().collect();
    audit(&state.pool, AuditEntry {
        device_id: None,
        user_id: Some(&user.id),
        actor: &format!("user:{}", user.email),
        action: "update_me",
        target: Some(&keys.join(",")),
        old_val: Some(format!("{{\"rate\":{},{}}}", before.0, before.1)),
        new_val: Some(format!("{{\"rate\":{},{}}}", after.0, after.1)),
        status: None,
        detail: None,
    })
    .await;

    // kembalikan user terbaru (bentuk sama seperti v1)
    let row: Option<(String, String, String, String, f64, String, Option<String>, Option<String>, bool, String)> =
        sqlx::query_as(
            "SELECT id, name, email, role, rate_rp_per_kwh, locale, bot_token, chat_id, telegram_enabled, telegram_events \
             FROM users WHERE id = $1",
        )
        .bind(&user.id)
        .fetch_optional(&state.pool)
        .await?;
    let u = row.ok_or_else(ApiError::not_found)?;
    Ok(Json(json!({ "user": {
        "id": u.0, "name": u.1, "email": u.2, "role": u.3,
        "rateRpPerKwh": u.4, "locale": u.5,
        "botToken": u.6, "chatId": u.7,
        "telegramEnabled": u.8, "telegramEvents": u.9,
    }})))
}

// POST /api/me/password — ganti password mandiri (perbaikan P1-12).
pub async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth_writable(&state, &headers).await?;
    let b = body.0;
    let old_password = b.get("oldPassword").and_then(|v| v.as_str()).unwrap_or("");
    let new_password = b.get("newPassword").and_then(|v| v.as_str()).unwrap_or("");

    if old_password.is_empty() || new_password.len() < 8 {
        return Err(ApiError::bad("password_min")
            .with("detail", "password baru minimum 8 karakter (DR-30)"));
    }

    let current: Option<String> = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(&user.id)
        .fetch_optional(&state.pool)
        .await?
        .flatten();
    let Some(hash) = current else {
        return Err(ApiError::not_found());
    };
    if !verify_pw(old_password, &hash) {
        return Err(ApiError::new(axum::http::StatusCode::UNAUTHORIZED, "invalid_credentials"));
    }

    let new_hash = crypto::hash_password(new_password);
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(&user.id)
        .bind(&new_hash)
        .execute(&state.pool)
        .await?;

    // hapus sesi lain (bukan sesi saat ini) sebagai langkah keamanan
    if let Some(current_token) = crate::auth::extract_session_token(&headers) {
        sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND id <> $2")
            .bind(&user.id)
            .bind(current_token)
            .execute(&state.pool)
            .await?;
    }

    audit(&state.pool, AuditEntry {
        device_id: None,
        user_id: Some(&user.id),
        actor: &format!("user:{}", user.email),
        action: "change_password",
        target: Some(&user.email),
        old_val: None,
        new_val: None,
        status: None,
        detail: Some("ganti password mandiri via /api/me/password"),
    })
    .await;

    Ok(Json(json!({ "ok": true })))
}

// helper trait kecil untuk konversi string kosong → null
trait EmptyToNull {
    fn map_null_if_empty(self) -> Value;
}
impl EmptyToNull for Value {
    fn map_null_if_empty(self) -> Value {
        match &self {
            Value::String(s) if s.is_empty() => Value::Null,
            other => other.clone(),
        }
    }
}
