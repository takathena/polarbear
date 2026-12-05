// /api/auth/* — login, logout, me (port dari v1 + perbaikan P1-18).
use crate::auth::{
    audit, check_locked, clear_cookie_value, clear_fails, client_ip, create_session, get_auth,
    record_fail, require_auth, session_cookie_value, verify_pw, AuditEntry, AuthUser,
};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

// POST /api/auth/login
pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Response, ApiError> {
    let b = body.0;
    let email = b
        .get("email")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let password = b
        .get("password")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    let ip = client_ip(&headers);

    if email.is_empty() || password.is_empty() {
        return Err(ApiError::bad("missing_fields"));
    }

    if check_locked(&state, &email, &ip) {
        audit(
            &state.pool,
            AuditEntry {
                device_id: None,
                user_id: None,
                actor: &format!("login:{email}"),
                action: "login_locked",
                target: None,
                old_val: None,
                new_val: None,
                status: Some("denied"),
                detail: Some("lockout aktif"),
            },
        )
        .await;
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "error": "locked",
                "message": "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit."
            })),
        )
            .into_response());
    }

    let cred = crate::auth::user_credentials(&state.pool, &email).await;
    let ok = match &cred {
        Some((_id, pw_hash, _role, active, _name)) => *active && verify_pw(password, pw_hash),
        None => {
            // tetap jalankan verifikasi dummy untuk meratakan waktu respons
            verify_pw(password, "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
            false
        }
    };
    if !ok {
        record_fail(&state, &email, &ip);
        let uid = cred.as_ref().map(|c| c.0.as_str());
        audit(
            &state.pool,
            AuditEntry {
                device_id: None,
                user_id: uid,
                actor: &format!("login:{email}"),
                action: "login_fail",
                target: None,
                old_val: None,
                new_val: None,
                status: Some("denied"),
                detail: None,
            },
        )
        .await;
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "invalid_credentials"));
    }

    let (uid, _, _, _, _) = cred.unwrap();
    clear_fails(&state, &email, &ip);
    let token = create_session(&state.pool, &uid).await?;

    // P1-18: respons login memuat field Telegram lengkap seperti SessionUser UI
    let user: Option<(String, String, String, f64, String, Option<String>, Option<String>, bool, String)> =
        sqlx::query_as(
            "SELECT id, name, email, rate_rp_per_kwh, locale, bot_token, chat_id, telegram_enabled, telegram_events \
             FROM users WHERE id = $1",
        )
        .bind(&uid)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    let u = user.unwrap();
    let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = $1")
        .bind(&uid)
        .fetch_one(&state.pool)
        .await
        .unwrap_or_else(|_| "client".into());

    audit(
        &state.pool,
        AuditEntry {
            device_id: None,
            user_id: Some(&uid),
            actor: &format!("login:{email}"),
            action: "login_ok",
            target: None,
            old_val: None,
            new_val: None,
            status: None,
            detail: None,
        },
    )
    .await;

    let session_user = AuthUser {
        id: u.0,
        name: u.1,
        email: u.2,
        role: if role == "admin" { "admin".into() } else { "client".into() },
        rateRpPerKwh: u.3,
        locale: if u.4 == "en" { "en".into() } else { "id".into() },
        botToken: u.5,
        chatId: u.6,
        telegramEnabled: u.7,
        telegramEvents: u.8,
        impersonated: false,
    };

    let mut res = (
        StatusCode::OK,
        Json(json!({ "user": {
            "id": session_user.id, "name": session_user.name, "email": session_user.email,
            "role": session_user.role, "rateRpPerKwh": session_user.rateRpPerKwh,
            "locale": session_user.locale,
            "botToken": session_user.botToken, "chatId": session_user.chatId,
            "telegramEnabled": session_user.telegramEnabled, "telegramEvents": session_user.telegramEvents,
        }})),
    )
        .into_response();
    res.headers_mut().insert(
        header::SET_COOKIE,
        session_cookie_value(&token, state.cfg.cookie_secure)
            .parse()
            .unwrap(),
    );
    Ok(res)
}

// POST /api/auth/logout
pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if let Some(a) = get_auth(&state, &headers).await {
        if let Some(tok) = crate::auth::extract_session_token(&headers) {
            let _ = sqlx::query("DELETE FROM sessions WHERE id = $1")
                .bind(tok)
                .execute(&state.pool)
                .await;
        }
        let _ = a;
    }
    let mut res = (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, clear_cookie_value().parse().unwrap());
    Ok(res)
}

// GET /api/auth/me — bootstrap sesi + unread (DR-29)
pub async fn me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user = crate::auth::get_auth(&state, &headers).await.ok_or_else(ApiError::unauthorized)?;

    let unread: i64 = if user.role == "admin" {
        sqlx::query_scalar("SELECT COUNT(1) FROM alerts WHERE read_at IS NULL")
            .fetch_one(&state.pool)
            .await
            .unwrap_or(0)
    } else {
        sqlx::query_scalar(
            "SELECT COUNT(1) FROM alerts a JOIN devices d ON d.id = a.device_id \
             WHERE a.read_at IS NULL AND d.owner_user_id = $1",
        )
        .bind(&user.id)
        .fetch_one(&state.pool)
        .await
        .unwrap_or(0)
    };

    let mut res = (StatusCode::OK, Json(json!({ "user": user, "unread": unread }))).into_response();
    // cookie di-refresh bila sisa masa berlaku > 3.5 hari (v1)
    if let Some(tok) = crate::auth::extract_session_token(&headers) {
        let remaining: Option<i64> = sqlx::query_scalar(
            "SELECT EXTRACT(EPOCH FROM (expires_at - now()))::bigint FROM sessions WHERE id = $1",
        )
        .bind(&tok)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
        if let Some(rem) = remaining {
            if (rem as f64) > 3.5 * 86400.0 {
                res.headers_mut().insert(
                    header::SET_COOKIE,
                    session_cookie_value(&tok, state.cfg.cookie_secure)
                        .parse()
                        .unwrap(),
                );
            }
        }
    }
    Ok(res)
}

// Helper publik untuk handler lain: requireAuth versi ringkas.
pub async fn auth_or_err(state: &AppState, headers: &HeaderMap) -> Result<AuthUser, ApiError> {
    require_auth(state, &headers).await
}
