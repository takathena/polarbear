// TAHAP 1 (FEATURE-PLAN):
//   B3 Preferensi Notifikasi  → /api/notification-prefs
//   A1 Dashboard Bisnis       → /api/admin/stats
//   A4 Manajemen User         → /api/admin/users, /api/admin/impersonate(-stop)
//   B4 Halaman Perbandingan   → /api/compare
use crate::auth::{audit, require_admin, require_auth, AuditEntry};
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{iso, round2};
use axum::extract::State;
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Datelike, NaiveDate, Utc};
use serde_json::{json, Value};

// ------------------------------------------------------------------
// B3: preferensi notifikasi (5 saklar per user)
// ------------------------------------------------------------------

// GET /api/notification-prefs
pub async fn get_notification_prefs(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let row = sqlx::query_as::<_, (bool, bool, bool, bool, bool)>(
        "SELECT morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on \
         FROM notification_prefs WHERE user_id = $1",
    )
    .bind(&user.id)
    .fetch_optional(&state.pool)
    .await?;
    let (m, pv, nl, bat, gn) = row.unwrap_or((false, true, true, true, true));
    Ok(Json(json!({
        "morningOn": m, "pvAnomalyOn": pv, "nightLoadOn": nl,
        "batteryOn": bat, "goodNewsOn": gn,
        "linkedTelegram": crate::bot::linked_chat(&state, &user.id).await?.is_some(),
        "rules": ["morning", "pv_anomaly", "night_load", "battery", "good_news"],
    })))
}

// POST /api/notification-prefs
pub async fn post_notification_prefs(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let b = body.0;
    let get = |k: &str| b.get(k).and_then(|v| v.as_bool());
    // upsert dengan default rancangan (semua ON kecuali selamat pagi)
    sqlx::query(
        "INSERT INTO notification_prefs (user_id, morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on) \
         VALUES ($1, COALESCE($2, FALSE), COALESCE($3, TRUE), COALESCE($4, TRUE), COALESCE($5, TRUE), COALESCE($6, TRUE)) \
         ON CONFLICT (user_id) DO UPDATE SET \
           morning_on = COALESCE($2, notification_prefs.morning_on), \
           pv_anomaly_on = COALESCE($3, notification_prefs.pv_anomaly_on), \
           night_load_on = COALESCE($4, notification_prefs.night_load_on), \
           battery_on = COALESCE($5, notification_prefs.battery_on), \
           good_news_on = COALESCE($6, notification_prefs.good_news_on), \
           updated_at = now()",
    )
    .bind(&user.id)
    .bind(get("morningOn"))
    .bind(get("pvAnomalyOn"))
    .bind(get("nightLoadOn"))
    .bind(get("batteryOn"))
    .bind(get("goodNewsOn"))
    .execute(&state.pool)
    .await?;
    crate::auth::audit(&state.pool, AuditEntry {
        device_id: None, user_id: Some(&user.id), actor: &user.email,
        action: "notif_prefs_update", target: None, old_val: None, new_val: None,
        status: None, detail: None,
    }).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------
// A1: Dashboard Bisnis
// ------------------------------------------------------------------

// GET /api/admin/stats
pub async fn admin_stats(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_admin(&state, &headers).await?;
    let now = Utc::now();

    let mrr_now: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(price_rp / GREATEST(EXTRACT(EPOCH FROM (expires_at - starts_at)) / 86400.0, 1.0) * 30.0),0) \
         FROM subscriptions WHERE status = 'active' AND expires_at > now()",
    )
    .fetch_one(&state.pool)
    .await?;

    // akhir bulan lalu (WIB) sebagai instant
    let today = crate::util::jakarta_date(now);
    let first_this = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap();
    let first_prev = if today.month() == 1 {
        NaiveDate::from_ymd_opt(today.year() - 1, 12, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(today.year(), today.month() - 1, 1).unwrap()
    };
    let prev_end = crate::util::start_of_jakarta_day(first_this); // 00:00 WIB hari-1 bulan ini dalam UTC
    let prev_start = crate::util::start_of_jakarta_day(first_prev);
    let mrr_prev: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(price_rp / GREATEST(EXTRACT(EPOCH FROM (expires_at - starts_at)) / 86400.0, 1.0) * 30.0),0) \
         FROM subscriptions \
         WHERE status <> 'revoked' AND starts_at <= $1 AND expires_at >= $2",
    )
    .bind(prev_end)
    .bind(prev_start)
    .fetch_one(&state.pool)
    .await?;

    let revenue_this_month: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount_rp),0) FROM payments WHERE paid_at >= date_trunc('month', now())",
    )
    .fetch_one(&state.pool)
    .await?;

    let active_devices: i64 = sqlx::query_scalar(
        "SELECT COUNT(1) FROM subscriptions WHERE status = 'active' AND expires_at > now()",
    )
    .fetch_one(&state.pool)
    .await?;
    let expired_devices: i64 = sqlx::query_scalar(
        "SELECT COUNT(1) FROM subscriptions WHERE status IN ('expired','revoked')",
    )
    .fetch_one(&state.pool)
    .await?;

    let in7 = now + chrono::Duration::hours(24 * 7);
    let expiring: Vec<(String, String, Option<String>, Option<String>, chrono::DateTime<Utc>, f64)> =
        sqlx::query_as(
            "SELECT s.device_id, d.name, o.name, o.email, s.expires_at, s.price_rp \
             FROM subscriptions s JOIN devices d ON d.id = s.device_id \
             LEFT JOIN users o ON o.id = d.owner_user_id \
             WHERE s.status = 'active' AND s.expires_at >= now() AND s.expires_at <= $1 \
             ORDER BY s.expires_at ASC LIMIT 50",
        )
        .bind(in7)
        .fetch_all(&state.pool)
        .await?;

    // pendapatan 12 bulan terakhir: jumlah price_rp langganan yang hidup pada bulan tsb
    let first12 = if today.month() as i64 - 11 > 0 {
        NaiveDate::from_ymd_opt(today.year(), (today.month() as i64 - 11) as u32, 1).unwrap()
    } else {
        let back = 11 - today.month() as i64;
        NaiveDate::from_ymd_opt(today.year() - 1, (12 - back) as u32, 1).unwrap()
    };
    // pendapatan 12 bulan terakhir: uang yang benar-benar diterima (payments),
    // bukan harga penuh langganan yang diulang tiap bulan.
    let rows: Vec<(String, f64)> = sqlx::query_as(
        "SELECT to_char(m.mon, 'YYYY-MM'), COALESCE(SUM(p.amount_rp),0)::double precision \
         FROM generate_series($1::date, $2::date, INTERVAL '1 month') m(mon) \
         LEFT JOIN payments p ON p.paid_at >= m.mon AND p.paid_at < m.mon + INTERVAL '1 month' \
         GROUP BY m.mon ORDER BY m.mon",
    )
    .bind(first12)
    .bind(first_this)
    .fetch_all(&state.pool)
    .await?;
    let revenue12: Vec<Value> = rows
        .iter()
        .map(|(mon, total)| json!({ "month": mon.clone(), "total": round2(*total) }))
        .collect();

    // Pendaftaran client baru per hari bulan ini (WIB) untuk diagram Dashboard Bisnis.
    let registrations: Vec<(String, i64)> = sqlx::query_as(
        "SELECT to_char(m.mon, 'YYYY-MM-DD'), COUNT(u.id) \
         FROM generate_series($1::date, $2::date, INTERVAL '1 day') m(mon) \
         LEFT JOIN users u ON u.role = 'client' \
           AND u.created_at >= (m.mon::timestamp AT TIME ZONE 'Asia/Jakarta') \
           AND u.created_at < ((m.mon + INTERVAL '1 day')::timestamp AT TIME ZONE 'Asia/Jakarta') \
         GROUP BY m.mon ORDER BY m.mon",
    )
    .bind(first_this)
    .bind(today)
    .fetch_all(&state.pool)
    .await?;

    // Perangkat baru per hari bulan ini (WIB), seri kedua diagram pendaftaran.
    let device_registrations: Vec<(String, i64)> = sqlx::query_as(
        "SELECT to_char(m.mon, 'YYYY-MM-DD'), COUNT(d.id) \
         FROM generate_series($1::date, $2::date, INTERVAL '1 day') m(mon) \
         LEFT JOIN devices d ON \
           d.created_at >= (m.mon::timestamp AT TIME ZONE 'Asia/Jakarta') \
           AND d.created_at < ((m.mon + INTERVAL '1 day')::timestamp AT TIME ZONE 'Asia/Jakarta') \
         GROUP BY m.mon ORDER BY m.mon",
    )
    .bind(first_this)
    .bind(today)
    .fetch_all(&state.pool)
    .await?;

    let payments_this_month_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(1) FROM payments WHERE paid_at >= date_trunc('month', now())",
    )
    .fetch_one(&state.pool)
    .await?;

    let recent_payments: Vec<(String, chrono::DateTime<Utc>, f64, String, String, String)> = sqlx::query_as(
        "SELECT p.id, p.paid_at, p.amount_rp, p.method, COALESCE(p.plan,''), COALESCE(d.name,'—') \
         FROM payments p LEFT JOIN devices d ON d.id = p.device_id \
         ORDER BY p.paid_at DESC LIMIT 10",
    )
    .fetch_all(&state.pool)
    .await?;

    let growth = if mrr_prev > 0.0 {
        Some(round2((mrr_now - mrr_prev) / mrr_prev * 100.0))
    } else {
        None
    };
    Ok(Json(json!({
        "mrrNow": round2(mrr_now),
        "mrrPrev": round2(mrr_prev),
        "revenueThisMonth": round2(revenue_this_month),
        "growthPct": growth,
        "activeDevices": active_devices,
        "expiredDevices": expired_devices,
        "expiring": expiring.iter().map(|s| json!({
            "deviceId": s.0, "deviceName": s.1,
            "ownerName": s.2, "ownerEmail": s.3,
            "expiresAt": iso(s.4),
            "daysLeft": ((s.4 - now).num_milliseconds() as f64 / 86400_000.0).ceil() as i64,
            "priceRp": s.5,
        })).collect::<Vec<_>>(),
        "revenue12": revenue12,
        "paymentsThisMonthCount": payments_this_month_count,
        "registrationsThisMonth": registrations.iter().map(|(d, c)| json!({ "day": d, "count": c })).collect::<Vec<_>>(),
        "deviceRegistrationsThisMonth": device_registrations.iter().map(|(d, c)| json!({ "day": d, "count": c })).collect::<Vec<_>>(),
        "recentPayments": recent_payments.iter().map(|p| json!({
            "id": p.0, "paidAt": iso(p.1), "amountRp": round2(p.2),
            "method": p.3, "plan": p.4, "deviceName": p.5,
        })).collect::<Vec<_>>(),
    })))
}

// ------------------------------------------------------------------
// A4: manajemen user
// ------------------------------------------------------------------

// GET /api/admin/users?search=
pub async fn admin_users(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    require_admin(&state, &headers).await?;
    let search = q.get("search").cloned().unwrap_or_default();
    let rows: Vec<(String, String, String, String, bool, i64, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT u.id, u.name, u.email, u.role, u.is_active, \
                (SELECT COUNT(1) FROM devices d WHERE d.owner_user_id = u.id), u.created_at \
         FROM users u WHERE ($1 = '' OR u.email ILIKE '%' || $1 || '%' OR u.name ILIKE '%' || $1 || '%') \
         ORDER BY u.created_at ASC LIMIT 200",
    )
    .bind(&search)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "users": rows.iter().map(|r| json!({
            "id": r.0, "name": r.1, "email": r.2, "role": r.3, "isActive": r.4,
            "devices": r.5, "createdAt": iso(r.6),
        })).collect::<Vec<_>>()
    })))
}

// POST /api/admin/users {action: "reset-password"|"toggle-active", userId}
pub async fn post_admin_users(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let admin = require_admin(&state, &headers).await?;
    let b = body.0;
    let action = b.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let user_id = b.get("userId").and_then(|v| v.as_str()).unwrap_or("");

    let target: Option<(String, String, String)> = sqlx::query_as(
        "SELECT id, name, email FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((tid, tname, temail)) = target else {
        return Err(ApiError::not_found());
    };

    match action {
        "reset-password" => {
            // password sementara — ditampilkan SEKALI di layar admin
            let temp = crate::util::gen_session_token()[..12].to_string();
            let hash = crate::crypto::hash_password(&temp);
            sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
                .bind(&tid)
                .bind(&hash)
                .execute(&state.pool)
                .await?;
            // cabut semua sesi target agar login ulang wajib
            sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND impersonated_by IS NULL")
                .bind(&tid)
                .execute(&state.pool)
                .await?;
            audit(&state.pool, AuditEntry {
                device_id: None, user_id: Some(&tid), actor: &admin.email,
                action: "admin_reset_password", target: Some(&temail),
                old_val: None, new_val: None, status: None,
                detail: Some("password sementara dibuat oleh admin"),
            }).await;
            Ok(Json(json!({ "ok": true, "tempPassword": temp, "email": temail, "name": tname })))
        }
        "toggle-active" => {
            let active: bool = sqlx::query_scalar("SELECT is_active FROM users WHERE id = $1")
                .bind(&tid)
                .fetch_one(&state.pool)
                .await?;
            if tid == admin.id {
                return Err(ApiError::bad("cannot_deactivate_self"));
            }
            sqlx::query("UPDATE users SET is_active = $2 WHERE id = $1")
                .bind(&tid)
                .bind(!active)
                .execute(&state.pool)
                .await?;
            if active {
                let _ = sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(&tid).execute(&state.pool).await;
            }
            audit(&state.pool, AuditEntry {
                device_id: None, user_id: Some(&tid), actor: &admin.email,
                action: "admin_toggle_active", target: Some(&temail),
                old_val: Some(active.to_string()), new_val: Some((!active).to_string()),
                status: None, detail: None,
            }).await;
            Ok(Json(json!({ "ok": true, "isActive": !active })))
        }
        _ => Err(ApiError::bad("unknown_action")),
    }
}

// POST /api/admin/impersonate {userId} — mulai "mode bantuan"
pub async fn impersonate_start(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Response, ApiError> {
    let admin = require_admin(&state, &headers).await?;
    let admin_token = crate::auth::extract_session_token(&headers).unwrap_or_default();
    let user_id = body.0.get("userId").and_then(|v| v.as_str()).unwrap_or("");
    if user_id == admin.id {
        return Err(ApiError::bad("cannot_impersonate_self"));
    }
    let target: Option<(String, String, String, bool)> = sqlx::query_as(
        "SELECT id, name, email, is_active FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((tid, tname, temail, tactive)) = target else {
        return Err(ApiError::not_found());
    };
    if !tactive {
        return Err(ApiError::bad("user_inactive"));
    }
    // sesi baru milik TARGET dengan penanda sesi admin asal
    let token = crate::auth::create_session(&state.pool, &tid).await?;
    sqlx::query("UPDATE sessions SET impersonated_by = $2 WHERE id = $1")
        .bind(&token)
        .bind(&admin_token)
        .execute(&state.pool)
        .await?;
    audit(&state.pool, AuditEntry {
        device_id: None, user_id: Some(&tid), actor: &admin.email,
        action: "impersonate_start", target: Some(&temail),
        old_val: None, new_val: None, status: None,
        detail: Some("admin masuk mode bantuan (read-only)"),
    }).await;
    let mut res = Json(json!({
        "ok": true,
        "target": { "id": tid, "name": tname, "email": temail },
        "banner": "MODE BANTUAN — akun admin melihat akun user (read-only)",
    }))
    .into_response();
    res.headers_mut().insert(
        header::SET_COOKIE,
        crate::auth::session_cookie_value(&token, state.cfg.cookie_secure)
            .parse()
            .unwrap(),
    );
    Ok(res)
}

// POST /api/admin/impersonate-stop — kembali ke sesi admin
pub async fn impersonate_stop(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let token = crate::auth::extract_session_token(&headers).unwrap_or_default();
    let admin_token: Option<String> = sqlx::query_scalar(
        "SELECT impersonated_by FROM sessions WHERE id = $1",
    )
    .bind(&token)
    .fetch_optional(&state.pool)
    .await?
    .flatten();
    let Some(admin_token) = admin_token else {
        return Err(ApiError::bad("not_impersonating"));
    };
    // verifikasi sesi admin asal masih hidup
    let admin_ok: Option<String> = sqlx::query_scalar(
        "SELECT u.email FROM sessions s JOIN users u ON u.id = s.user_id \
         WHERE s.id = $1 AND s.expires_at > now() AND u.role = 'admin'",
    )
    .bind(&admin_token)
    .fetch_optional(&state.pool)
    .await?
    .flatten();
    let Some(admin_email) = admin_ok else {
        return Err(ApiError::new(axum::http::StatusCode::UNAUTHORIZED, "admin_session_gone"));
    };
    audit(&state.pool, AuditEntry {
        device_id: None, user_id: Some(&user.id), actor: &admin_email,
        action: "impersonate_stop", target: Some(&user.email),
        old_val: None, new_val: None, status: None, detail: None,
    }).await;
    let _ = sqlx::query("DELETE FROM sessions WHERE id = $1")
        .bind(&token)
        .execute(&state.pool)
        .await;
    let mut res = Json(json!({ "ok": true, "restored": admin_email })).into_response();
    res.headers_mut().insert(
        header::SET_COOKIE,
        crate::auth::session_cookie_value(&admin_token, state.cfg.cookie_secure)
            .parse()
            .unwrap(),
    );
    Ok(res)
}

// ------------------------------------------------------------------
// B4: perbandingan dua bulan (adil: bulan berjalan dibatasi s.d. hari ini)
// ------------------------------------------------------------------

fn month_bounds(month: &str) -> (NaiveDate, NaiveDate) {
    let y: i32 = month[0..4].parse().unwrap_or(2026);
    let m: u32 = month[5..7].parse().unwrap_or(1);
    let start = NaiveDate::from_ymd_opt(y, m, 1).unwrap();
    let next = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1).unwrap()
    };
    (start, next)
}

fn prev_month(month: &str) -> String {
    let (start, _) = month_bounds(month);
    let p = if start.month() == 1 {
        NaiveDate::from_ymd_opt(start.year() - 1, 12, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(start.year(), start.month() - 1, 1).unwrap()
    };
    p.format("%Y-%m").to_string()
}

// GET /api/compare?deviceId=&month=YYYY-MM
pub async fn get_compare(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }
    let vis = crate::auth::device_visible_to(
        &user,
        crate::auth::fetch_device(&state.pool, &device_id).await?,
    )
    .await
    .ok_or_else(ApiError::not_found)?;
    let device_name = vis.name;

    // Mode semua bulan: total per metrik untuk 12 bulan terakhir (satu diagram).
    if q.get("range").map(|s| s.as_str()) == Some("all") {
        let today = crate::util::jakarta_date(Utc::now());
        let mut start_m = today.format("%Y-%m").to_string();
        for _ in 0..11 {
            start_m = prev_month(&start_m);
        }
        let (s, _e) = month_bounds(&start_m);
        let (_s2, e) = month_bounds(&today.format("%Y-%m").to_string());
        let rows: Vec<(String, f64, f64, f64)> = sqlx::query_as(
            "SELECT to_char(day, 'YYYY-MM') AS m, COALESCE(sum(pv_kwh), 0), COALESCE(sum(load_kwh), 0), COALESCE(sum(hemat_kwh), 0) \
             FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 \
             GROUP BY m ORDER BY m ASC",
        )
        .bind(&device_id)
        .bind(s)
        .bind(e)
        .fetch_all(&state.pool)
        .await?;
        let months: Vec<Value> = rows
            .iter()
            .map(|r| {
                json!({
                    "month": r.0, "pvKwh": round2(r.1), "loadKwh": round2(r.2), "hematKwh": round2(r.3),
                })
            })
            .collect();
        // 10 hari terbaik dari 12 bulan terakhir, per metrik (untuk card UI mode semua bulan).
        let mut best_days = json!({});
        for (key, col) in [("pvKwh", "pv_kwh"), ("loadKwh", "load_kwh"), ("hematKwh", "hemat_kwh")] {
            let day_rows: Vec<(NaiveDate, f64, f64, f64, String)> = sqlx::query_as(
                &format!(
                    "SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition FROM daily_energy \
                     WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY {col} DESC LIMIT 10"
                ),
            )
            .bind(&device_id)
            .bind(s)
            .bind(e)
            .fetch_all(&state.pool)
            .await?;
            best_days[key] = json!(day_rows
                .iter()
                .map(|r| json!({
                    "day": r.0.to_string(), "pvKwh": round2(r.1), "loadKwh": round2(r.2),
                    "hematKwh": round2(r.3), "weather": r.4,
                }))
                .collect::<Vec<_>>());
        }
        return Ok(Json(json!({
            "device": { "id": device_id, "name": device_name },
            "months": months,
            "bestDays": best_days,
            "generatedAt": iso(Utc::now()),
        })));
    }

    let today = crate::util::jakarta_date(Utc::now());
    let month = match q.get("month") {
        Some(m) if m.len() == 7 && !m.is_empty() => m.clone(),
        _ => today.format("%Y-%m").to_string(),
    };
    // Bulan pembanding bebas via `vs` (default: bulan sebelumnya).
    let prev = match q.get("vs") {
        Some(m) if m.len() == 7 && !m.is_empty() => m.clone(),
        _ => prev_month(&month),
    };
    let cur_str = today.format("%Y-%m").to_string();
    let is_current = month == cur_str || prev == cur_str;

    async fn fetch_month(
        state: &AppState,
        device_id: &str,
        m: &str,
    ) -> Result<Vec<(NaiveDate, f64, f64, f64, String)>, sqlx::Error> {
        let (s, e) = month_bounds(m);
        sqlx::query_as::<_, (NaiveDate, f64, f64, f64, String)>(
            "SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition FROM daily_energy \
             WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
        )
        .bind(device_id)
        .bind(s)
        .bind(e)
        .fetch_all(&state.pool)
        .await
    }
    let cur_rows = fetch_month(&state, &device_id, &month).await?;
    let prev_rows = fetch_month(&state, &device_id, &prev).await?;

    // perbandingan adil: hanya rentang tanggal yang tersedia di kedua bulan
    let cur_len = cur_rows.len();
    let mut align = cur_len.min(prev_rows.len());
    if month == cur_str || prev == cur_str {
        align = align.min(today.day() as usize);
    }
    let sum = |rows: &[(NaiveDate, f64, f64, f64, String)], n: usize| -> (f64, f64, f64) {
        rows.iter().take(n).fold((0.0, 0.0, 0.0), |a, r| (a.0 + r.1, a.1 + r.2, a.2 + r.3))
    };
    let (c_pv, c_load, c_hemat) = sum(&cur_rows, align);
    let (p_pv, p_load, p_hemat) = sum(&prev_rows, align);
    let pct = |c: f64, p: f64| -> Option<f64> {
        if p > 0.0 { Some(round2((c - p) / p * 100.0)) } else { None }
    };

    let series = |rows: &[(NaiveDate, f64, f64, f64, String)]| -> Vec<Value> {
        rows.iter()
            .map(|r| {
                json!({
                    "day": r.0.day(),
                    "pvKwh": round2(r.1), "loadKwh": round2(r.2),
                    "hematKwh": round2(r.3), "weather": r.4,
                })
            })
            .collect()
    };

    // 9 hari terbaik & terlemah dari GABUNGAN kedua bulan yang diadu,
    // masing-masing dibatasi hari yang setara (align) supaya adil.
    let mut ranked: Vec<&(NaiveDate, f64, f64, f64, String)> = cur_rows
        .iter()
        .take(align)
        .chain(prev_rows.iter().take(align))
        .collect();
    ranked.sort_by(|a, b| b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal));
    let best = ranked.iter().take(9).map(|r| json!({
        "day": r.0.to_string(), "hematKwh": round2(r.3), "weather": r.4,
    })).collect::<Vec<_>>();
    let mut asc = ranked.clone();
    asc.sort_by(|a, b| a.3.partial_cmp(&b.3).unwrap_or(std::cmp::Ordering::Equal));
    let worst = asc.iter().take(9).map(|r| json!({
        "day": r.0.to_string(), "hematKwh": round2(r.3), "weather": r.4,
    })).collect::<Vec<_>>();

    Ok(Json(json!({
        "device": { "id": device_id, "name": device_name },
        "month": month,
        "prevMonth": prev,
        "partial": is_current,
        "alignedDays": align,
        "current": series(&cur_rows),
        "prev": series(&prev_rows),
        "summary": {
            "pvPct": pct(c_pv, p_pv),
            "loadPct": pct(c_load, p_load),
            "hematPct": pct(c_hemat, p_hemat),
            "pvNow": round2(c_pv), "pvPrev": round2(p_pv),
            "loadNow": round2(c_load), "loadPrev": round2(p_load),
            "hematNow": round2(c_hemat), "hematPrev": round2(p_hemat),
        },
        "best": best,
        "worst": worst,
        "generatedAt": iso(Utc::now()),
    })))
}
