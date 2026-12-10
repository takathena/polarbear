// GET/POST /api/admin — port dari v1 (F-1, DR-13/15/19/25).
use crate::auth::{audit, device_visible_to, fetch_device, require_admin, AuditEntry};
use crate::crypto;
use crate::error::ApiError;
use crate::util::{gen_id, iso, loc_key as mk_loc_key};
use crate::state::AppState;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{Duration, NaiveDate, Timelike, Utc};
use serde_json::{json, Value};

async fn plan_info(state: &AppState, key: &str) -> Option<(i64, f64)> {
    sqlx::query_as::<_, (i64, f64)>(
        "SELECT days::bigint, price_rp FROM plans WHERE key = $1 AND active = true",
    )
    .bind(key)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()
}

fn clean_method(v: Option<&Value>) -> String {
    match v.and_then(|x| x.as_str()).map(str::trim).unwrap_or("") {
        "qris" => "qris".to_string(),
        "tunai" => "tunai".to_string(),
        "lainnya" => "lainnya".to_string(),
        _ => "transfer".to_string(),
    }
}

fn parse_paid_at(v: Option<&Value>) -> Option<chrono::DateTime<Utc>> {
    let s = v.and_then(|x| x.as_str())?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        let naive = d.and_hms_opt(12, 0, 0)?;
        return Some(chrono::DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc));
    }
    None
}

async fn record_payment(
    state: &AppState,
    device_id: &str,
    plan: &str,
    amount: f64,
    method: &str,
    note: Option<&str>,
    recorded_by: &str,
    paid_at: Option<chrono::DateTime<Utc>>,
) -> Result<(), sqlx::Error> {
    if amount <= 0.0 {
        return Ok(());
    }
    let owner: Option<String> = sqlx::query_scalar("SELECT owner_user_id FROM devices WHERE id = $1")
        .bind(device_id)
        .fetch_optional(&state.pool)
        .await?
        .flatten();
    sqlx::query(
        "INSERT INTO payments (id, device_id, user_id, plan, amount_rp, method, note, paid_at, recorded_by) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8, now()),$9)",
    )
    .bind(gen_id())
    .bind(device_id)
    .bind(owner)
    .bind(plan)
    .bind(amount)
    .bind(method)
    .bind(note.map(|s| s.trim()).filter(|s| !s.is_empty()))
    .bind(paid_at)
    .bind(recorded_by)
    .execute(&state.pool)
    .await?;
    Ok(())
}

// GET /api/admin — overview + audit
pub async fn get_admin(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    require_admin(&state, &headers).await?;
    let qp = q;

    if qp.contains_key("audit") {
        let limit: i64 = qp
            .get("limit")
            .and_then(|v| v.parse().ok())
            .unwrap_or(50)
            .clamp(1, 500);
        let mut sql = String::from(
            "SELECT id, device_id, actor, action, target, old_val, new_val, status, detail, ts \
             FROM audits WHERE 1=1",
        );
        let mut binds: Vec<String> = vec![];
        let mut n = 0;
        if let Some(device_id) = qp.get("deviceId").filter(|s| !s.is_empty()) {
            n += 1;
            sql.push_str(&format!(" AND device_id = ${n}"));
            binds.push(device_id.clone());
        }
        if let Some(actor) = qp.get("actor").filter(|s| !s.is_empty()) {
            n += 1;
            sql.push_str(&format!(" AND actor LIKE ${n}"));
            binds.push(format!("%{actor}%"));
            n += 1;
        }
        if let Some(action) = qp.get("action").filter(|s| !s.is_empty()) {
            n += 1;
            sql.push_str(&format!(" AND action = ${n}"));
            binds.push(action.clone());
            n += 1;
        }
        if let Some(q) = qp.get("q").filter(|s| !s.is_empty()) {
            n += 1;
            sql.push_str(&format!(
                " AND (detail ILIKE ${n} OR target ILIKE ${n} OR new_val ILIKE ${n})"
            ));
            binds.push(format!("%{q}%"));
            n += 1;
        }
        sql.push_str(&format!(" ORDER BY ts DESC LIMIT {limit}"));
        let mut q = sqlx::query_as::<
            _,
            (String, Option<String>, String, String, Option<String>, Option<String>, Option<String>, String, Option<String>, chrono::DateTime<Utc>),
        >(&sql);
        for b in &binds {
            q = q.bind(b);
        }
        let rows = q.fetch_all(&state.pool).await?;
        return Ok(Json(json!({
            "audit": rows.iter().map(|r| json!({
                "id": r.0, "deviceId": r.1, "actor": r.2, "action": r.3, "target": r.4,
                "oldVal": r.5, "newVal": r.6, "status": r.7, "detail": r.8, "ts": iso(r.9),
            })).collect::<Vec<_>>(),
        })));
    }

    let users: i64 = sqlx::query_scalar("SELECT COUNT(1) FROM users WHERE is_active = true")
        .fetch_one(&state.pool)
        .await?;
    let devices: i64 = sqlx::query_scalar("SELECT COUNT(1) FROM devices")
        .fetch_one(&state.pool)
        .await?;
    let active_subs: i64 = sqlx::query_scalar(
        "SELECT COUNT(1) FROM subscriptions WHERE status = 'active' AND expires_at > now()",
    )
    .fetch_one(&state.pool)
    .await?;
    let expired_subs: i64 = sqlx::query_scalar(
        "SELECT COUNT(1) FROM subscriptions WHERE status IN ('expired','revoked')",
    )
    .fetch_one(&state.pool)
    .await?;

    let now = Utc::now();
    let in7 = now + Duration::hours(24 * 7);
    let expiring: Vec<(String, String, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT s.device_id, d.name, s.expires_at FROM subscriptions s \
         JOIN devices d ON d.id = s.device_id \
         WHERE s.status = 'active' AND s.expires_at >= $1 AND s.expires_at <= $2 \
         ORDER BY s.expires_at ASC",
    )
    .bind(now)
    .bind(in7)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "counts": { "users": users, "devices": devices, "activeSubs": active_subs, "expiredSubs": expired_subs },
        "expiring": expiring.iter().map(|s| json!({
            "deviceId": s.0, "deviceName": s.1, "expiresAt": iso(s.2),
            "daysLeft": ((s.2 - now).num_milliseconds() as f64 / 86400_000.0).ceil() as i64,
        })).collect::<Vec<_>>(),
    })))
}

// GET /api/admin/profiles — daftar profil inverter lengkap (decoder/writable/metrics) untuk editor admin.
pub async fn get_admin_profiles(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_admin(&state, &headers).await?;
    let rows: Vec<(String, String, String, String, i32, Option<String>, String, String, String, i64)> = sqlx::query_as(
        "SELECT p.key, p.vendor, p.model, p.protocol, p.baudrate, p.description, p.decoder_json, p.writable_json, p.metrics_json, COUNT(d.id) \
         FROM profiles p LEFT JOIN devices d ON d.profile_key = p.key \
         GROUP BY p.key ORDER BY p.key",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({ "profiles": rows.iter().map(|r| json!({
        "key": r.0, "vendor": r.1, "model": r.2, "protocol": r.3, "baudrate": r.4,
        "description": r.5, "decoderJson": r.6, "writableJson": r.7, "metricsJson": r.8,
        "deviceCount": r.9,
    })).collect::<Vec<_>>() })))
}

// POST /api/admin — semua mutasi owner
pub async fn post_admin(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let admin = require_admin(&state, &headers).await?;
    let b = body.0;
    let action = b.get("action").and_then(|v| v.as_str()).unwrap_or("").to_string();

    match action.as_str() {
        // ---------- onboarding wizard (DR-25) ----------
        "onboard" => {
            let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let serial = b
                .get("serial")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let profile_key = b.get("profileKey").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let location = b
                .get("location")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty());
            let lat = b.get("lat").and_then(|v| v.as_f64());
            let lon = b.get("lon").and_then(|v| v.as_f64());
            let owner_user_id = b.get("ownerUserId").and_then(|v| v.as_str()).filter(|s| !s.is_empty());

            if name.is_empty() || profile_key.is_empty() {
                return Err(ApiError::bad("missing_fields"));
            }
            if let Some(s) = &serial {
                let exists: Option<String> = sqlx::query_scalar("SELECT id FROM devices WHERE serial = $1")
                    .bind(s)
                    .fetch_optional(&state.pool)
                    .await?;
                if exists.is_some() {
                    return Err(ApiError::new(axum::http::StatusCode::CONFLICT, "serial_exists"));
                }
            }

            // Jangan isi `values` dengan default profil. `values` HANYA boleh
            // berisi hasil pembacaan inverter (holding_raw). Sebelum device
            // terhubung, biarkan kosong agar dashboard tidak menampilkan angka
            // yang bukan setelan asli inverter.
            let token = crypto::gen_device_token();
            let device_id = gen_id();
            let lk = match (lat, lon) {
                (Some(a), Some(o)) => Some(mk_loc_key(a, o)),
                _ => None,
            };
            sqlx::query(
                "INSERT INTO devices (id, name, serial, token_hash, token_enc, profile_key, location, lat, lon, loc_key, owner_user_id, status) \
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'offline')",
            )
            .bind(&device_id)
            .bind(&name)
            .bind(&serial)
            .bind(crypto::sha256_hex(&token))
            .bind(crypto::encrypt_token(&state.cfg.app_secret, &token))
            .bind(&profile_key)
            .bind(&location)
            .bind(lat)
            .bind(lon)
            .bind(&lk)
            .bind(owner_user_id)
            .execute(&state.pool)
            .await?;

            sqlx::query("INSERT INTO device_settings (device_id, values) VALUES ($1, '{}')")
                .bind(&device_id)
                .execute(&state.pool)
                .await?;

            let _ = sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'info','info',$3)",
            )
            .bind(gen_id())
            .bind(&device_id)
            .bind(format!(
                "Perangkat \"{name}\" dibuat — menunggu provisioning WiFi & aktivasi langganan."
            ))
            .execute(&state.pool)
            .await;

            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "onboard",
                target: Some(&format!("{name}{}", serial.as_ref().map(|s| format!(" ({s})")).unwrap_or_default())),
                old_val: None,
                new_val: Some(profile_key.clone()),
                status: None,
                detail: Some("token digenerate, tampil 1x"),
            })
            .await;

            if let Some(k) = &lk {
                let _ = crate::weather::refresh_weather(&state, k).await;
            }

            return Ok(Json(json!({ "device": { "id": device_id, "name": name }, "token": token })));
        }

        "regenerate-token" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            let name: Option<String> = sqlx::query_scalar("SELECT name FROM devices WHERE id = $1")
                .bind(device_id)
                .fetch_optional(&state.pool)
                .await?;
            let Some(name) = name else {
                return Err(ApiError::not_found());
            };
            let token = crypto::gen_device_token();
            sqlx::query("UPDATE devices SET token_hash = $2, token_enc = $3 WHERE id = $1")
                .bind(device_id)
                .bind(crypto::sha256_hex(&token))
                .bind(crypto::encrypt_token(&state.cfg.app_secret, &token))
                .execute(&state.pool)
                .await?;
            audit(&state.pool, AuditEntry {
                device_id: Some(device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "token_regen",
                target: Some(&name),
                old_val: None,
                new_val: None,
                status: None,
                detail: Some("token lama dicabut, token baru tampil 1x"),
            })
            .await;
            return Ok(Json(json!({ "token": token })));
        }

        "reveal-token" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            let enc: Option<String> = sqlx::query_scalar("SELECT token_enc FROM devices WHERE id = $1")
                .bind(device_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten();
            let Some(enc) = enc else {
                return Err(ApiError::not_found());
            };
            let Some(token) = crypto::decrypt_token(&state.cfg.app_secret, &enc) else {
                return Err(ApiError::new(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "decrypt_failed"));
            };
            let name: Option<String> = sqlx::query_scalar("SELECT name FROM devices WHERE id = $1")
                .bind(device_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten();
            audit(&state.pool, AuditEntry {
                device_id: Some(device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "token_reveal",
                target: name.as_deref(),
                old_val: None,
                new_val: None,
                status: Some("ok"),
                detail: Some("token ditampilkan ulang oleh admin"),
            })
            .await;
            return Ok(Json(json!({ "token": token })));
        }

        // ---------- subscription lifecycle ----------
        "activate-subscription" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let plan = b.get("plan").and_then(|v| v.as_str()).map(|s| s.to_string());
            let days = b.get("days").and_then(|v| v.as_f64()).filter(|v| *v > 0.0).map(|v| v as i64);
            let price_override = b.get("priceRp").and_then(|v| v.as_f64());
            let (d, plan_price) = match plan.as_deref() {
                Some(p) if p != "custom" => plan_info(&state, p)
                    .await
                    .map(|(dd, pp)| (dd, Some(pp)))
                    .unwrap_or((days.unwrap_or(30), None)),
                _ => (days.unwrap_or(30), None),
            };
            let price = price_override.or(plan_price).unwrap_or(0.0);
            let now = Utc::now();
            // Bila device masih dalam trial, sisa hari trial ditambahkan agar
            // pelanggan tidak kehilangan masa yang sudah dibayar/diaktifkan.
            let trial_remaining: i64 = sqlx::query_scalar(
                "SELECT GREATEST(0, CEIL(EXTRACT(EPOCH FROM (expires_at - now()))/86400))::bigint \
                 FROM subscriptions WHERE device_id = $1 AND plan = 'trial' \
                   AND status = 'active' AND expires_at > now()",
            )
            .bind(&device_id)
            .fetch_optional(&state.pool)
            .await?
            .flatten()
            .unwrap_or(0);
            let expires = now + Duration::hours(24 * (d + trial_remaining));
            let plan_val = plan.unwrap_or_else(|| "custom".into());
            sqlx::query(
                "INSERT INTO subscriptions (id, device_id, plan, status, starts_at, expires_at, price_rp, updated_at) \
                 VALUES ($1,$2,$3,'active',$4,$5,$6,now()) \
                 ON CONFLICT (device_id) DO UPDATE SET \
                   plan = EXCLUDED.plan, status = 'active', starts_at = EXCLUDED.starts_at, \
                   expires_at = EXCLUDED.expires_at, price_rp = EXCLUDED.price_rp, paused_days = 0, updated_at = now() \
                 RETURNING id, plan",
            )
            .bind(gen_id())
            .bind(&device_id)
            .bind(&plan_val)
            .bind(now)
            .bind(expires)
            .bind(price)
            .fetch_one(&state.pool)
            .await?;

            let method = clean_method(b.get("method"));
            let note = b.get("note").and_then(|v| v.as_str());
            let record = b.get("recordPayment").and_then(|v| v.as_bool()).unwrap_or(true);
            if record {
                if let Err(e) = record_payment(
                    &state,
                    &device_id,
                    &plan_val,
                    price,
                    &method,
                    note,
                    &admin.email,
                    parse_paid_at(b.get("paidAt")),
                )
                .await
                {
                    tracing::warn!("record payment gagal: {e}");
                }
            }

            let _ = sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'info','info',$3)",
            )
            .bind(gen_id())
            .bind(&device_id)
            .bind(format!(
                "Langganan diaktifkan ({plan_val}, {d} hari) — sampai {}.",
                expires.format("%Y-%m-%d")
            ))
            .execute(&state.pool)
            .await;

            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "subscription_activate",
                target: Some(&plan_val),
                old_val: None,
                new_val: Some(format!("{d} hari")),
                status: None,
                detail: Some(&format!("harga Rp {} · metode {method}", price as i64)),
            })
            .await;

            let sub = json!({
                "deviceId": device_id, "plan": plan_val, "status": "active",
                "startsAt": iso(now), "expiresAt": iso(expires), "priceRp": price,
            });
            return Ok(Json(json!({ "subscription": sub })));
        }

        "update-subscription" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let plan = b.get("plan").and_then(|v| v.as_str()).map(|s| s.to_string());
            let days = b.get("days").and_then(|v| v.as_f64()).filter(|v| *v > 0.0).map(|v| v as i64);
            let price_override = b.get("priceRp").and_then(|v| v.as_f64());
            let (d, plan_price) = match plan.as_deref() {
                Some(p) if p != "custom" => plan_info(&state, p)
                    .await
                    .map(|(dd, pp)| (dd, Some(pp)))
                    .unwrap_or((days.unwrap_or(30), None)),
                _ => (days.unwrap_or(30), None),
            };
            let sub: Option<(String, chrono::DateTime<Utc>, String, f64)> = sqlx::query_as(
                "SELECT id, expires_at, COALESCE(plan,'custom'), price_rp FROM subscriptions WHERE device_id = $1",
            )
            .bind(&device_id)
            .fetch_optional(&state.pool)
            .await?;
            let Some((sub_id, old_expiry, old_plan, old_price)) = sub else {
                return Err(ApiError::new(axum::http::StatusCode::NOT_FOUND, "no_subscription"));
            };
            let base = std::cmp::max(Utc::now(), old_expiry);
            let new_expiry = base + Duration::hours(24 * d);
            let plan_final = plan.clone().unwrap_or(old_plan);
            let price = price_override.or(plan_price);
            sqlx::query(
                "UPDATE subscriptions SET status = 'active', plan = $3, expires_at = $4, \
                 price_rp = COALESCE($5, price_rp), updated_at = now() WHERE id = $2",
            )
            .bind(&device_id)
            .bind(&sub_id)
            .bind(&plan_final)
            .bind(new_expiry)
            .bind(price)
            .execute(&state.pool)
            .await?;

            let method = clean_method(b.get("method"));
            let note = b.get("note").and_then(|v| v.as_str());
            let record = b.get("recordPayment").and_then(|v| v.as_bool()).unwrap_or(true);
            if record {
                if let Err(e) = record_payment(
                    &state,
                    &device_id,
                    &plan_final,
                    price.unwrap_or(old_price),
                    &method,
                    note,
                    &admin.email,
                    parse_paid_at(b.get("paidAt")),
                )
                .await
                {
                    tracing::warn!("record payment gagal: {e}");
                }
            }

            let _ = sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'info','info',$3)",
            )
            .bind(gen_id())
            .bind(&device_id)
            .bind(format!(
                "Langganan diperpanjang +{d} hari — sampai {}.",
                new_expiry.format("%Y-%m-%d")
            ))
            .execute(&state.pool)
            .await;

            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "subscription_renew",
                target: None,
                old_val: Some(old_expiry.format("%Y-%m-%d").to_string()),
                new_val: Some(new_expiry.format("%Y-%m-%d").to_string()),
                status: None,
                detail: Some(&format!("+{d} hari · metode {method}")),
            })
            .await;

            return Ok(Json(json!({ "subscription": {
                "deviceId": device_id, "plan": plan_final, "status": "active", "expiresAt": iso(new_expiry),
            } })));
        }

        "record-payment" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if device_id.is_empty() {
                return Err(ApiError::bad("missing_deviceId"));
            }
            let amount = b.get("amountRp").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if amount <= 0.0 {
                return Err(ApiError::bad("bad_amount").with("detail", "nominal harus > 0"));
            }
            let plan = b.get("plan").and_then(|v| v.as_str()).unwrap_or("custom").to_string();
            let method = clean_method(b.get("method"));
            let note = b.get("note").and_then(|v| v.as_str());
            let exists: Option<String> = sqlx::query_scalar("SELECT id FROM devices WHERE id = $1")
                .bind(&device_id)
                .fetch_optional(&state.pool)
                .await?;
            if exists.is_none() {
                return Err(ApiError::not_found());
            }
            record_payment(&state, &device_id, &plan, amount, &method, note, &admin.email, parse_paid_at(b.get("paidAt"))).await?;
            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "payment_record",
                target: Some(&plan),
                old_val: None,
                new_val: Some(format!("Rp {}", amount as i64)),
                status: None,
                detail: Some(&format!("metode {method}")),
            })
            .await;
            return Ok(Json(json!({ "ok": true })));
        }

        "simulate-expire" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let n = sqlx::query("UPDATE subscriptions SET status = 'expired', expires_at = $2 WHERE device_id = $1")
                .bind(&device_id)
                .bind(Utc::now() - Duration::hours(24))
                .execute(&state.pool)
                .await?
                .rows_affected();
            if n == 0 {
                return Err(ApiError::new(axum::http::StatusCode::NOT_FOUND, "no_subscription"));
            }
            let _ = sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'subscription_expired','critical',$3)",
            )
            .bind(gen_id())
            .bind(&device_id)
            .bind("Langganan KEDALUWARSA — ingest ditolak (HTTP 402). Gateway masuk mode buffer offline.")
            .execute(&state.pool)
            .await;
            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "subscription_expire",
                target: None,
                old_val: None,
                new_val: None,
                status: None,
                detail: Some("disimulasikan utk uji 402"),
            })
            .await;
            return Ok(Json(json!({ "ok": true })));
        }

        "restore-subscription" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            // Sisa hari yang dibekukan saat pencabutan dipulihkan; tanpa data beku (langganan
            // lama yang dicabut sebelum paused_days ada) jatuh ke +30 hari seperti dulu.
            let paused: i64 = sqlx::query_scalar("SELECT paused_days::bigint FROM subscriptions WHERE device_id = $1")
                .bind(&device_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten()
                .unwrap_or(0);
            let days = if paused > 0 { paused } else { 30 };
            let n = sqlx::query(
                "UPDATE subscriptions SET status = 'active', expires_at = $2, paused_days = 0, updated_at = now() WHERE device_id = $1",
            )
            .bind(&device_id)
            .bind(Utc::now() + Duration::hours(24 * days))
            .execute(&state.pool)
            .await?
            .rows_affected();
            if n == 0 {
                return Err(ApiError::new(axum::http::StatusCode::NOT_FOUND, "no_subscription"));
            }
            let _ = sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'info','info',$3)",
            )
            .bind(gen_id())
            .bind(&device_id)
            .bind(format!("Langganan diaktifkan kembali (+{days} hari) — ingest normal, tanpa reboot device."))
            .execute(&state.pool)
            .await;
            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "subscription_restore",
                target: None,
                old_val: None,
                new_val: None,
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "ok": true })));
        }

        "revoke-subscription" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let n = sqlx::query("UPDATE subscriptions SET status = 'revoked', paused_days = GREATEST(0, CEIL(EXTRACT(EPOCH FROM (expires_at - now())) / 86400)::int), updated_at = now() WHERE device_id = $1")
                .bind(&device_id)
                .execute(&state.pool)
                .await?
                .rows_affected();
            if n == 0 {
                return Err(ApiError::new(axum::http::StatusCode::NOT_FOUND, "no_subscription"));
            }
            let _ = sqlx::query(
                "INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'subscription_expired','warning',$3)",
            )
            .bind(gen_id())
            .bind(&device_id)
            .bind("Langganan dicabut oleh admin (revoked).")
            .execute(&state.pool)
            .await;
            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "subscription_revoke",
                target: None,
                old_val: None,
                new_val: None,
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "ok": true })));
        }

        // ---------- profil inverter & peta register ----------
        "profile-create" | "profile-update" => {
            let is_create = action == "profile-create";
            let key = b.get("key").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
            let vendor = b.get("vendor").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let model = b.get("model").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let protocol = b.get("protocol").and_then(|v| v.as_str()).unwrap_or("modbus-rtu").trim().to_string();
            let baudrate = b.get("baudrate").and_then(|v| v.as_i64()).unwrap_or(9600);
            let description = b.get("description").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| s.to_string());
            let decoder = b.get("decoderJson").and_then(|v| v.as_str()).unwrap_or("{\"input\":[],\"holding\":[]}").to_string();
            let writable = b.get("writableJson").and_then(|v| v.as_str()).unwrap_or("[]").to_string();
            let metrics = b.get("metricsJson").and_then(|v| v.as_str()).unwrap_or("[]").to_string();
            if key.len() < 3 || key.len() > 60 || !key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_') {
                return Err(ApiError::bad("invalid_key_format"));
            }
            if vendor.is_empty() || model.is_empty() {
                return Err(ApiError::bad("vendor_model_required"));
            }
            serde_json::from_str::<crate::contract::DecoderSpec>(&decoder)
                .map_err(|e| ApiError::bad(&format!("decoder_json_invalid: {e}")))?;
            serde_json::from_str::<Vec<crate::contract::WritableSpec>>(&writable)
                .map_err(|e| ApiError::bad(&format!("writable_json_invalid: {e}")))?;
            let mv: Value = serde_json::from_str(&metrics)
                .map_err(|e| ApiError::bad(&format!("metrics_json_invalid: {e}")))?;
            if !mv.is_array() {
                return Err(ApiError::bad("metrics_json_invalid: not_an_array"));
            }
            if is_create {
                let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM profiles WHERE key = $1)")
                    .bind(&key).fetch_one(&state.pool).await?;
                if exists {
                    return Err(ApiError::new(axum::http::StatusCode::CONFLICT, "profile_exists"));
                }
                sqlx::query("INSERT INTO profiles (key, vendor, model, protocol, baudrate, description, decoder_json, writable_json, metrics_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
                    .bind(&key).bind(&vendor).bind(&model).bind(&protocol).bind(baudrate as i32).bind(&description).bind(&decoder).bind(&writable).bind(&metrics)
                    .execute(&state.pool).await?;
            } else {
                let n = sqlx::query("UPDATE profiles SET vendor = $2, model = $3, protocol = $4, baudrate = $5, description = $6, decoder_json = $7, writable_json = $8, metrics_json = $9 WHERE key = $1")
                    .bind(&key).bind(&vendor).bind(&model).bind(&protocol).bind(baudrate as i32).bind(&description).bind(&decoder).bind(&writable).bind(&metrics)
                    .execute(&state.pool).await?
                    .rows_affected();
                if n == 0 {
                    return Err(ApiError::not_found());
                }
            }
            audit(&state.pool, AuditEntry {
                device_id: None,
                user_id: Some(&admin.id),
                actor: "admin",
                action: if is_create { "profile_create" } else { "profile_update" },
                target: Some(&key),
                old_val: None,
                new_val: None,
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "ok": true, "key": key })));
        }

        "profile-delete" => {
            let key = b.get("key").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let used: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM devices WHERE profile_key = $1")
                .bind(&key).fetch_one(&state.pool).await?;
            if used > 0 {
                return Err(ApiError::new(axum::http::StatusCode::CONFLICT, &format!("profile_in_use:{used}")));
            }
            let n = sqlx::query("DELETE FROM profiles WHERE key = $1")
                .bind(&key).execute(&state.pool).await?
                .rows_affected();
            if n == 0 {
                return Err(ApiError::not_found());
            }
            audit(&state.pool, AuditEntry {
                device_id: None,
                user_id: Some(&admin.id),
                actor: "admin",
                action: "profile_delete",
                target: Some(&key),
                old_val: None,
                new_val: None,
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "ok": true })));
        }

        "assign-device" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let owner = b.get("ownerUserId").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
            sqlx::query("UPDATE devices SET owner_user_id = $2 WHERE id = $1")
                .bind(&device_id)
                .bind(owner)
                .execute(&state.pool)
                .await?;
            let owner_email: Option<String> = match owner {
                Some(uid) => {
                    sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
                        .bind(uid)
                        .fetch_optional(&state.pool)
                        .await?
                        .flatten()
                }
                None => None,
            };
            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "device_assign",
                target: None,
                old_val: None,
                new_val: Some(owner_email.unwrap_or_else(|| "(tanpa pemilik)".into())),
                status: None,
                detail: None,
            })
            .await;
            let device = fetch_device(&state.pool, &device_id).await?;
            return Ok(Json(json!({ "device": device_to_json(&device) })));
        }

        "update-device" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let name = b
                .get("name")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let location = b
                .get("location")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let lat = b.get("lat").and_then(|v| v.as_f64());
            let lon = b.get("lon").and_then(|v| v.as_f64());
            let lk = match (lat, lon) {
                (Some(a), Some(o)) => Some(mk_loc_key(a, o)),
                _ => None,
            };
            sqlx::query(
                "UPDATE devices SET \
                   name = COALESCE($2, name), \
                   location = COALESCE($3, location), \
                   lat = COALESCE($4, lat), \
                   lon = COALESCE($5, lon), \
                   loc_key = CASE WHEN $4 IS NOT NULL AND $5 IS NOT NULL THEN $6 ELSE loc_key END \
                 WHERE id = $1",
            )
            .bind(&device_id)
            .bind(&name)
            .bind(&location)
            .bind(lat)
            .bind(lon)
            .bind(&lk)
            .execute(&state.pool)
            .await?;
            let device = fetch_device(&state.pool, &device_id).await?;
            if let Some(k) = &lk {
                let _ = crate::weather::refresh_weather(&state, k).await;
            }
            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "device_update",
                target: device.as_ref().map(|d| d.name.as_str()),
                old_val: None,
                new_val: Some(format!(
                    "{{\"name\":{:?},\"location\":{:?},\"lat\":{:?},\"lon\":{:?}}}",
                    name, location, lat, lon
                )),
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "device": device_to_json(&device) })));
        }

        "set-device-location" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let vis = device_visible_to(&admin, fetch_device(&state.pool, &device_id).await?)
                .await
                .ok_or_else(ApiError::not_found)?;
            let device = vis;
            let label = b.get("label").and_then(|v| v.as_str()).map(|s| s.to_string());
            let lat = b.get("lat").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let lon = b.get("lon").and_then(|v| v.as_f64()).unwrap_or(0.0);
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
            audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "device_location",
                target: Some(&device.name),
                old_val: None,
                new_val: Some(format!("{label:?} ({lat},{lon})")),
                status: None,
                detail: Some(if ok { "cuaca diperbarui" } else { "fetch cuaca gagal — pakai data lama" }),
            })
            .await;
            let device = fetch_device(&state.pool, &device_id).await?;
            return Ok(Json(json!({ "device": device_to_json(&device), "weatherUpdated": ok })));
        }

        // ---------- users (DR-15) ----------
        "create-user" => {
            let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let email = b.get("email").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
            let password = b.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let role = b.get("role").and_then(|v| v.as_str()).unwrap_or("client");
            if name.is_empty() || email.is_empty() || password.is_empty() {
                return Err(ApiError::bad("missing_fields"));
            }
            if password.len() < 8 {
                return Err(ApiError::bad("password_min").with("detail", "minimum 8 karakter (DR-30)"));
            }
            let exists: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE email = $1")
                .bind(&email)
                .fetch_optional(&state.pool)
                .await?;
            if exists.is_some() {
                return Err(ApiError::new(axum::http::StatusCode::CONFLICT, "email_exists"));
            }
            let uid = gen_id();
            sqlx::query(
                "INSERT INTO users (id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,$5)",
            )
            .bind(&uid)
            .bind(&name)
            .bind(&email)
            .bind(crypto::hash_password(&password))
            .bind(if role == "admin" { "admin" } else { "client" })
            .execute(&state.pool)
            .await?;
            audit(&state.pool, AuditEntry {
                device_id: None,
                user_id: Some(&uid),
                actor: "admin",
                action: "user_create",
                target: Some(&email),
                old_val: None,
                new_val: Some(if role == "admin" { "admin".to_string() } else { "client".to_string() }),
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "user": { "id": uid, "name": name, "email": email, "role": if role == "admin" { "admin" } else { "client" } } })));
        }

        "reset-password" => {
            let user_id = b.get("userId").and_then(|v| v.as_str()).unwrap_or("");
            let password = b.get("password").and_then(|v| v.as_str()).unwrap_or("");
            if password.len() < 8 {
                return Err(ApiError::bad("password_min").with("detail", "minimum 8 karakter (DR-30)"));
            }
            let email: Option<String> = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
                .bind(user_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten();
            let Some(email) = email else {
                return Err(ApiError::not_found());
            };
            sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
                .bind(user_id)
                .bind(crypto::hash_password(password))
                .execute(&state.pool)
                .await?;
            sqlx::query("DELETE FROM sessions WHERE user_id = $1")
                .bind(user_id)
                .execute(&state.pool)
                .await?;
            audit(&state.pool, AuditEntry {
                device_id: None,
                user_id: Some(user_id),
                actor: "admin",
                action: "user_reset_password",
                target: Some(&email),
                old_val: None,
                new_val: None,
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "ok": true })));
        }

        "set-user-active" => {
            let user_id = b.get("userId").and_then(|v| v.as_str()).unwrap_or("");
            let active = b.get("isActive").and_then(|v| v.as_bool()).unwrap_or(false);
            let email: Option<String> = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
                .bind(user_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten();
            let Some(email) = email else {
                return Err(ApiError::not_found());
            };
            sqlx::query("UPDATE users SET is_active = $2 WHERE id = $1")
                .bind(user_id)
                .bind(active)
                .execute(&state.pool)
                .await?;
            if !active {
                sqlx::query("DELETE FROM sessions WHERE user_id = $1")
                    .bind(user_id)
                    .execute(&state.pool)
                    .await?;
            }
            audit(&state.pool, AuditEntry {
                device_id: None,
                user_id: Some(user_id),
                actor: "admin",
                action: if active { "user_activate" } else { "user_deactivate" },
                target: Some(&email),
                old_val: None,
                new_val: None,
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "ok": true })));
        }

        "update-user" => {
            let user_id = b.get("userId").and_then(|v| v.as_str()).unwrap_or("");
            let rate = b.get("rateRpPerKwh").and_then(|v| v.as_f64()).filter(|v| *v > 0.0);
            let locale = b.get("locale").and_then(|v| v.as_str()).filter(|s| *s == "id" || *s == "en");
            let before: (f64, String) = sqlx::query_as(
                "SELECT rate_rp_per_kwh, locale FROM users WHERE id = $1",
            )
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(ApiError::not_found)?;
            sqlx::query(
                "UPDATE users SET \
                   rate_rp_per_kwh = COALESCE($2, rate_rp_per_kwh), \
                   locale = COALESCE($3, locale) WHERE id = $1",
            )
            .bind(user_id)
            .bind(rate)
            .bind(locale)
            .execute(&state.pool)
            .await?;
            let after: (f64, String, String, String) = sqlx::query_as(
                "SELECT rate_rp_per_kwh, locale, email, role FROM users WHERE id = $1",
            )
            .bind(user_id)
            .fetch_one(&state.pool)
            .await?;
            audit(&state.pool, AuditEntry {
                device_id: None,
                user_id: Some(user_id),
                actor: "admin",
                action: "user_update",
                target: Some(&after.2),
                old_val: Some(format!("{{\"rate\":{},\"locale\":\"{}\"}}", before.0, before.1)),
                new_val: Some(format!("{{\"rate\":{},\"locale\":\"{}\"}}", after.0, after.1)),
                status: None,
                detail: None,
            })
            .await;
            return Ok(Json(json!({ "user": {
                "id": user_id, "name": "", "email": after.2, "role": after.3,
                "rateRpPerKwh": after.0, "locale": after.1,
            } })));
        }

        // ---------- app settings ----------
        "update-settings" => {
            let server_url = b.get("serverUrl").and_then(|v| v.as_str()).map(|s| s.to_string());
            if let Some(url) = &server_url {
                sqlx::query(
                    "INSERT INTO app_settings (key, value) VALUES ('server_url', $1) \
                     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                )
                .bind(url)
                .execute(&state.pool)
                .await?;
            }
            if let Some(wa) = b.get("adminWhatsapp").and_then(|v| v.as_str()) {
                let digits: String = wa.chars().filter(|c| c.is_ascii_digit()).collect();
                sqlx::query(
                    "INSERT INTO app_settings (key, value) VALUES ('admin_whatsapp', $1) \
                     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                )
                .bind(&digits)
                .execute(&state.pool)
                .await?;
            }
            if let Some(wt) = b.get("weatherThresholds") {                sqlx::query(
                    "INSERT INTO app_settings (key, value) VALUES ('weather_thresholds', $1) \
                     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                )
                .bind(wt.to_string())
                .execute(&state.pool)
                .await?;
                audit(&state.pool, AuditEntry {
                    device_id: None,
                    user_id: Some(&admin.id),
                    actor: "admin",
                    action: "settings_weather_thresholds",
                    target: None,
                    old_val: None,
                    new_val: Some(wt.to_string()),
                    status: None,
                    detail: None,
                })
                .await;
            }
            if let Some(tg) = b.get("adminTelegram").filter(|v| v.is_object()) {
                if let (Some(bot), Some(chat)) = (
                    b.get("adminTelegram").and_then(|v| v.get("botToken")).and_then(|v| v.as_str()),
                    b.get("adminTelegram").and_then(|v| v.get("chatId")).and_then(|v| v.as_str()),
                ) {
                    sqlx::query(
                        "UPDATE users SET bot_token = $2, chat_id = $3, telegram_enabled = $4 WHERE id = $1",
                    )
                    .bind(&admin.id)
                    .bind(if bot.is_empty() { None } else { Some(bot) })
                    .bind(if chat.is_empty() { None } else { Some(chat) })
                    .bind(!bot.is_empty() && !chat.is_empty())
                    .execute(&state.pool)
                    .await?;
                    audit(&state.pool, AuditEntry {
                        device_id: None,
                        user_id: Some(&admin.id),
                        actor: "admin",
                        action: "settings_admin_telegram",
                        target: None,
                        old_val: None,
                        new_val: Some(if chat.is_empty() { "(kosong)".into() } else { chat.to_string() }),
                        status: None,
                        detail: None,
                    })
                    .await;
                }
                let _ = tg;
            }
            let _ = server_url;
            return Ok(Json(json!({ "ok": true })));
        }

        "test-admin-telegram" => {
            let res = crate::notify::notify_user(
                &state,
                &crate::auth::AuthUser {
                    id: admin.id.clone(),
                    name: String::new(),
                    email: admin.email.clone(),
                    role: "admin".into(),
                    rateRpPerKwh: 0.0,
                    locale: admin.locale.clone(),
                    botToken: admin.botToken.clone(),
                    chatId: admin.chatId.clone(),
                    telegramEnabled: true,
                    telegramEvents: "*".into(),
                    impersonated: false,
                },
                crate::notify::EV_TEST,
                "PolarBear Admin",
                "pengiriman uji",
                true,
            )
            .await;
            return Ok(Json(json!({ "ok": true, "delivered": res.delivered, "reason": res.reason })));
        }

        // ---------- simulator ingest server-side ----------
        "simulate-ingest" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            let enc: Option<String> = sqlx::query_scalar("SELECT token_enc FROM devices WHERE id = $1")
                .bind(device_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten();
            let Some(enc) = enc else {
                return Err(ApiError::not_found());
            };
            let Some(token) = crypto::decrypt_token(&state.cfg.app_secret, &enc) else {
                return Err(ApiError::new(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "decrypt_failed"));
            };
            let now = Utc::now() + Duration::hours(7); // jam lokal WIB untuk pola simulasi
            let hour = now.hour() as f64 + now.minute() as f64 / 60.0;
            let day_factor = if (6.0..=18.0).contains(&hour) {
                (std::f64::consts::PI * ((hour - 6.0) / 12.0)).sin()
            } else {
                0.0
            };
            let pv_w = (4300.0 * day_factor.max(0.02)) as i64;
            let load_w = (280.0 + 320.0 * ((hour / 3.0).sin().abs())) as i64;
            let body2 = json!({
                "pvW": pv_w,
                "loadW": load_w,
                "battW": if day_factor > 0.4 { -420 } else { 180 },
                "soc": (38.0 + day_factor * 40.0) as i64,
                "gridW": 0,
                "tempC": (29.0 + day_factor * 8.0) as i64,
            });
            let out = crate::ingest::process_ingest(&state, &token, &body2).await;
            audit(&state.pool, AuditEntry {
                device_id: Some(device_id),
                user_id: Some(&admin.id),
                actor: "admin",
                action: "simulate_ingest",
                target: None,
                old_val: None,
                new_val: None,
                status: Some(if out.status == 200 { "ok" } else { "rejected" }),
                detail: Some(&format!("HTTP {}", out.status)),
            })
            .await;
            return Ok(Json(json!({ "status": out.status, "body": body2 })));
        }

        _ => Err(ApiError::bad("unknown_action")),
    }
}

fn device_to_json(d: &Option<crate::auth::DeviceFull>) -> Value {
    match d {
        Some(d) => json!({
            "id": d.id, "name": d.name, "serial": d.serial, "profileKey": d.profile_key,
            "location": d.location, "lat": d.lat, "lon": d.lon, "imageUrl": d.image_url,
            "status": d.status,
            "lastSeenAt": d.last_seen_at.map(iso),
            "createdAt": iso(d.created_at),
            "owner": d.owner.as_ref().map(|o| json!({ "id": o.0, "name": o.1, "email": o.2 })),
            "subscription": crate::auth::sub_json(d),
        }),
        None => Value::Null,
    }
}
