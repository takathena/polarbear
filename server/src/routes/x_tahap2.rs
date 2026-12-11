// TAHAP 2 (FEATURE-PLAN):
//   B2 Gamifikasi        → /api/goals, /api/achievements
//   A2 Kupon & Promo     → /api/admin/coupons
//   A3 Broadcast         → /api/admin/broadcast
//   B1 Laporan Bulanan   → /api/report, /api/report/send + job tanggal-1
use crate::auth::{audit, device_visible_to, fetch_device, require_admin, require_auth, AuditEntry};
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{iso, js_round, round2};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{Datelike, NaiveDate, Utc};
use serde_json::{json, Value};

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

fn last_month_str() -> String {
    let today = crate::util::jakarta_date(Utc::now());
    let first = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap();
    let prev = if today.month() == 1 {
        NaiveDate::from_ymd_opt(today.year() - 1, 12, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(today.year(), today.month() - 1, 1).unwrap()
    };
    let _ = first;
    prev.format("%Y-%m").to_string()
}

// ------------------------------------------------------------------
// B2: target & lencana
// ------------------------------------------------------------------

// GET /api/goals?deviceId=&month=
pub async fn get_goals(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }
    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let snap = crate::gamify::snapshot(&state, &device_id, q.get("month").map(|s| s.as_str())).await?;
    let badges = crate::gamify::list_badges(&state, &device_id).await?;
    Ok(Json(json!({
        "device": { "id": device_id, "name": vis.name },
        "goalKwh": snap.goal_kwh,
        "goalAuto": snap.goal_auto,
        "dailyTargetKwh": snap.daily_target,
        "monthTotalKwh": snap.month_total,
        "todayHematKwh": snap.today_hemat,
        "streak": snap.streak,
        "bestStreak": snap.best_streak,
        "totalHematKwh": snap.total_hemat_kwh,
        "totalPvKwh": snap.total_pv_kwh,
        "totalBattKwh": snap.total_batt_kwh,
        "offgridDays": snap.offgrid_days,
        "hematRpTotal": crate::util::round2(snap.total_hemat_kwh * if user.rateRpPerKwh > 0.0 { user.rateRpPerKwh } else { 1444.7 }),
        "days": snap.days,
        "badges": badges,
        "badgeCatalog": crate::gamify::BADGE_LABELS.iter().map(|(c, l)| json!({"code": c, "label": l})).collect::<Vec<_>>(),
    })))
}

// GET /api/goals/year?deviceId=&year= — ringkasan 12 bulan untuk kalender tahunan.
// Tiap bulan: total hemat + string status harian ('g' tercapai, 'y' ≥80%, 'm' ada data
// di bawah target, '.' belum ada data / masa depan). Target memakai goal efektif saat ini.
pub async fn get_goals_year(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }
    let _vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;

    let today = crate::util::jakarta_date(Utc::now());
    let year: i32 = q.get("year").and_then(|s| s.parse().ok()).unwrap_or(today.year());
    let (goal_kwh, _auto) = crate::gamify::effective_goal(&state, &device_id).await?;
    let daily_target = goal_kwh / 30.0;

    let start = NaiveDate::from_ymd_opt(year, 1, 1).unwrap_or(today);
    let end = NaiveDate::from_ymd_opt(year + 1, 1, 1).unwrap_or(today);
    let rows: Vec<(NaiveDate, f64)> = sqlx::query_as(
        "SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
    )
    .bind(&device_id)
    .bind(start)
    .bind(end)
    .fetch_all(&state.pool)
    .await?;

    let mut months: Vec<Value> = vec![];
    for m in 1..=12u32 {
        let (ms, me) = month_bounds(&format!("{year}-{m:02}"));
        let dim = (me - ms).num_days();
        let mut chars: Vec<char> = vec!['.'; dim as usize];
        let mut total = 0.0f64;
        for (day, hemat) in rows.iter().filter(|(d, _)| *d >= ms && *d < me) {
            total += hemat;
            let idx = (*day - ms).num_days() as usize;
            if idx < chars.len() {
                let ratio = if daily_target > 0.0 { hemat / daily_target } else { 0.0 };
                chars[idx] = if ratio >= 1.0 { 'g' } else if ratio >= 0.8 { 'y' } else { 'm' };
            }
        }
        months.push(json!({
            "month": format!("{year}-{m:02}"),
            "totalKwh": round2(total),
            "days": chars.iter().collect::<String>(),
        }));
    }

    Ok(Json(json!({
        "year": year,
        "goalKwh": goal_kwh,
        "dailyTargetKwh": round2(daily_target),
        "months": months,
    })))
}

// POST /api/goals {deviceId, monthlyKwh} | {deviceId, action:"reset"}
pub async fn post_goals(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let b = body.0;
    let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
    let vis = device_visible_to(&user, fetch_device(&state.pool, device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    if b.get("action").and_then(|v| v.as_str()) == Some("reset") {
        sqlx::query("DELETE FROM device_goals WHERE device_id = $1")
            .bind(device_id)
            .execute(&state.pool)
            .await?;
        return Ok(Json(json!({ "ok": true, "reset": true })));
    }
    let goal = b
        .get("monthlyKwh")
        .and_then(|v| v.as_f64())
        .ok_or_else(|| ApiError::bad("missing_monthlyKwh"))?;
    if !(5.0..=10000.0).contains(&goal) {
        return Err(ApiError::bad("goal_out_of_range"));
    }
    sqlx::query(
        "INSERT INTO device_goals (device_id, monthly_kwh) VALUES ($1,$2) \
         ON CONFLICT (device_id) DO UPDATE SET monthly_kwh = EXCLUDED.monthly_kwh, updated_at = now()",
    )
    .bind(device_id)
    .bind(goal)
    .execute(&state.pool)
    .await?;
    audit(&state.pool, AuditEntry {
        device_id: Some(device_id), user_id: Some(&user.id), actor: &user.email,
        action: "goal_set", target: Some(&vis.name),
        old_val: None, new_val: Some(format!("{goal} kWh/bulan")),
        status: None, detail: None,
    }).await;
    Ok(Json(json!({ "ok": true, "monthlyKwh": goal })))
}

// GET /api/achievements?deviceId=
pub async fn get_achievements(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }
    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    // pengecekan lencana on-demand: user membuka halaman → lencana baru langsung tercatat
    let new_badges = crate::gamify::check_badges(&state, &device_id).await?;
    let badges = crate::gamify::list_badges(&state, &device_id).await?;
    Ok(Json(json!({
        "device": { "id": device_id, "name": vis.name },
        "badges": badges,
        "new": new_badges,
        "badgeCatalog": crate::gamify::BADGE_LABELS.iter().map(|(c, l)| json!({"code": c, "label": l})).collect::<Vec<_>>(),
    })))
}

/// Dipanggil job harian: cek lencana semua device + kirim Telegram selamat +
/// kabar "target bulan tercapai". Mengembalikan ringkasan.
pub async fn gamify_job(state: &AppState) -> Result<Value, sqlx::Error> {
    let devices: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT d.id, d.name, d.owner_user_id FROM devices d WHERE d.owner_user_id IS NOT NULL",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut unlocked = 0usize;
    for (id, name, owner) in &devices {
        let new = crate::gamify::check_badges(state, id).await?;
        if new.is_empty() {
            continue;
        }
        unlocked += new.len();
        // C4: event daily_goal ke webhook pemilik (lencana goal_month = target bulan tercapai)
        if let Some(owner_id) = owner {
            if new.iter().any(|b| b["code"] == "goal_month") {
                crate::webhook::enqueue(
                    state,
                    owner_id,
                    crate::webhook::EV_DAILY_GOAL,
                    serde_json::json!({
                        "event": "daily_goal",
                        "time": crate::util::iso(Utc::now()),
                        "device": id,
                        "name": name,
                        "message": "Target bulan tercapai",
                    }),
                )
                .await;
            }
        }
        if let Some(owner) = owner {
            let target = smart_target_chat(state, owner).await;
            if let Some((bot, chat)) = target {
                let lines: Vec<String> = new.iter().map(|b| format!("Lencana baru: '{}'", b["label"].as_str().unwrap_or(""))).collect();
                let text = format!(
                    "[ PolarBear · {name} ]\nSelamat! {}\nLanjutkan menjaga streak-mu!",
                    lines.join("\n")
                );
                crate::notify::send_telegram(state, &bot, &chat, &text).await;
            }
        }
    }
    Ok(json!({ "ok": true, "devices": devices.len(), "unlocked": unlocked }))
}

/// (bot_token, chat_id) untuk owner — prioritas telegram_links (C1).
pub async fn smart_target_chat(state: &AppState, user_id: &str) -> Option<(String, String)> {
    let row = sqlx::query_as::<_, (Option<String>, Option<String>, bool)>(
        "SELECT bot_token, chat_id, telegram_enabled FROM users WHERE id = $1 AND is_active = true",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()?;
    let (bot, chat, _en) = row;
    let bot = bot.filter(|b| !b.is_empty())?;
    let linked: Option<String> = sqlx::query_scalar("SELECT chat_id FROM telegram_links WHERE user_id = $1")
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    let chat = linked.or(chat).filter(|c| !c.is_empty())?;
    Some((bot, chat))
}

// ------------------------------------------------------------------
// A2: kupon & promo
// ------------------------------------------------------------------

// GET /api/admin/coupons
pub async fn get_coupons(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_admin(&state, &headers).await?;
    let rows: Vec<(String, String, String, i32, i32, i32, bool, Option<chrono::DateTime<Utc>>, Option<String>, chrono::DateTime<Utc>)> =
        sqlx::query_as(
            "SELECT id, code, kind, value, max_uses, used_count, active, valid_until, note, created_at \
             FROM coupons ORDER BY created_at DESC LIMIT 200",
        )
        .fetch_all(&state.pool)
        .await?;
    let redemptions: Vec<(String, String, String, i32, String, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT cr.coupon_id, cr.device_id, d.name, cr.days_added, cr.applied_by, cr.applied_at \
         FROM coupon_redemptions cr JOIN devices d ON d.id = cr.device_id \
         ORDER BY cr.applied_at DESC LIMIT 200",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "coupons": rows.iter().map(|r| json!({
            "id": r.0, "code": r.1, "kind": r.2, "value": r.3,
            "maxUses": r.4, "usedCount": r.5, "active": r.6,
            "validUntil": r.7.map(iso), "note": r.8, "createdAt": iso(r.9),
        })).collect::<Vec<_>>(),
        "redemptions": redemptions.iter().map(|r| json!({
            "couponId": r.0, "deviceId": r.1, "deviceName": r.2,
            "daysAdded": r.3, "appliedBy": r.4, "appliedAt": iso(r.5),
        })).collect::<Vec<_>>(),
    })))
}

// POST /api/admin/coupons {action: create | disable | apply}
pub async fn post_coupons(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let admin = require_admin(&state, &headers).await?;
    let b = body.0;
    match b.get("action").and_then(|v| v.as_str()).unwrap_or("") {
        "create" => {
            let kind = b.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            let value = b.get("value").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            if kind != "extra_days" && kind != "percent_discount" {
                return Err(ApiError::bad("invalid_kind"));
            }
            if value <= 0 || (kind == "percent_discount" && value > 100) {
                return Err(ApiError::bad("invalid_value"));
            }
            let max_uses = b.get("maxUses").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let valid_until = b.get("validUntil").and_then(|v| v.as_str()).and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc)));
            let note = b.get("note").and_then(|v| v.as_str()).map(|s| s.to_string());
            let code = b
                .get("code")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_uppercase())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("PB{}", crate::util::gen_session_token()[..6].to_uppercase()));
            let exists: Option<String> =
                sqlx::query_scalar("SELECT id FROM coupons WHERE code = $1").bind(&code).fetch_optional(&state.pool).await?;
            if exists.is_some() {
                return Err(ApiError::new(axum::http::StatusCode::CONFLICT, "code_exists"));
            }
            sqlx::query(
                "INSERT INTO coupons (id, code, kind, value, max_uses, valid_until, note, created_by) \
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
            )
            .bind(gen_id_pub())
            .bind(&code)
            .bind(kind)
            .bind(value)
            .bind(max_uses)
            .bind(valid_until)
            .bind(&note)
            .bind(&admin.email)
            .execute(&state.pool)
            .await?;
            audit(&state.pool, AuditEntry {
                device_id: None, user_id: None, actor: &admin.email,
                action: "coupon_create", target: Some(&code),
                old_val: None, new_val: Some(format!("{kind}:{value}")),
                status: None, detail: None,
            }).await;
            Ok(Json(json!({ "ok": true, "code": code, "kind": kind, "value": value })))
        }
        "disable" => {
            let id = b.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let res = sqlx::query("UPDATE coupons SET active = false WHERE id = $1")
                .bind(id)
                .execute(&state.pool)
                .await?;
            if res.rows_affected() == 0 {
                return Err(ApiError::not_found());
            }
            audit(&state.pool, AuditEntry {
                device_id: None, user_id: None, actor: &admin.email,
                action: "coupon_disable", target: Some(id),
                old_val: None, new_val: None, status: None, detail: None,
            }).await;
            Ok(Json(json!({ "ok": true })))
        }
        "apply" => {
            let code = b.get("code").and_then(|v| v.as_str()).unwrap_or("").trim().to_uppercase();
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            let coupon: Option<(String, String, String, i32, i32, i32, bool, Option<chrono::DateTime<Utc>>)> =
                sqlx::query_as(
                    "SELECT id, code, kind, value, max_uses, used_count, active, valid_until FROM coupons WHERE code = $1",
                )
                .bind(&code)
                .fetch_optional(&state.pool)
                .await?;
            let Some((cid, code_s, kind, value, max_uses, used_count, active, valid_until)) = coupon else {
                return Err(ApiError::not_found());
            };
            let _ = code_s;
            if !active {
                return Err(ApiError::bad("coupon_inactive"));
            }
            if let Some(vu) = valid_until {
                if vu < Utc::now() {
                    return Err(ApiError::bad("coupon_expired"));
                }
            }
            if max_uses > 0 && used_count >= max_uses {
                return Err(ApiError::bad("coupon_exhausted"));
            }
            let device = fetch_device(&state.pool, device_id).await?.ok_or_else(ApiError::not_found)?;
            let Some(sub) = device.subscription else {
                return Err(ApiError::bad("no_subscription"));
            };

            let days_added = if kind == "extra_days" {
                let base = std::cmp::max(sub.expires_at, Utc::now());
                let new_exp = base + chrono::Duration::hours(24 * value as i64);
                sqlx::query(
                    "UPDATE subscriptions SET expires_at = $2, status = 'active', updated_at = now() WHERE device_id = $1",
                )
                .bind(device_id)
                .bind(new_exp)
                .execute(&state.pool)
                .await?;
                value
            } else {
                0
            };

            sqlx::query(
                "INSERT INTO coupon_redemptions (id, coupon_id, device_id, days_added, applied_by) VALUES ($1,$2,$3,$4,$5)",
            )
            .bind(gen_id_pub())
            .bind(&cid)
            .bind(device_id)
            .bind(days_added)
            .bind(&admin.email)
            .execute(&state.pool)
            .await?;
            sqlx::query("UPDATE coupons SET used_count = used_count + 1 WHERE id = $1")
                .bind(&cid)
                .execute(&state.pool)
                .await?;

            let detail = if kind == "extra_days" {
                let new_exp: chrono::DateTime<Utc> =
                    sqlx::query_scalar("SELECT expires_at FROM subscriptions WHERE device_id = $1")
                        .bind(device_id)
                        .fetch_one(&state.pool)
                        .await?;
                format!(
                    "Kode {code} — tambahan {} hari gratis. Masa aktif baru s.d. {}.",
                    value,
                    new_exp.format("%d %b %Y")
                )
            } else {
                format!("Kode {code} — potongan {value}% tercatat (bulan berjalan).")
            };
            audit(&state.pool, AuditEntry {
                device_id: Some(device_id), user_id: device.owner_user_id.as_deref(), actor: &admin.email,
                action: "coupon_apply", target: Some(&code),
                old_val: Some(iso(sub.expires_at)),
                new_val: Some(if kind == "extra_days" {
                    let e: chrono::DateTime<Utc> = sqlx::query_scalar("SELECT expires_at FROM subscriptions WHERE device_id = $1")
                        .bind(device_id).fetch_one(&state.pool).await?;
                    iso(e)
                } else {
                    format!("{value}%")
                }),
                status: None, detail: Some(&detail),
            }).await;
            crate::notify::notify_device_event(&state, device_id, crate::notify::EV_INFO, &detail).await;
            Ok(Json(json!({
                "ok": true, "code": code, "kind": kind, "daysAdded": days_added,
                "message": detail,
            })))
        }
        _ => Err(ApiError::bad("unknown_action")),
    }
}

fn gen_id_pub() -> String {
    crate::util::gen_id()
}

// ------------------------------------------------------------------
// A3: broadcast Telegram
// ------------------------------------------------------------------

// GET /api/admin/broadcast atau ?id= untuk detail penerima
pub async fn get_broadcast(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    require_admin(&state, &headers).await?;
    if let Some(id) = q.get("id").filter(|s| !s.is_empty()) {
        let head: Option<(String, String, String, String, chrono::DateTime<Utc>)> = sqlx::query_as(
            "SELECT id, title, body, target, created_at FROM broadcasts WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
        let Some((bid, title, body, target, created)) = head else {
            return Err(ApiError::not_found());
        };
        let recips: Vec<(String, String, String, Option<String>, Option<chrono::DateTime<Utc>>)> =
            sqlx::query_as(
                "SELECT br.status, COALESCE(u.name, '-'), COALESCE(u.email, '-'), br.detail, br.sent_at \
                 FROM broadcast_recipients br LEFT JOIN users u ON u.id = br.user_id \
                 WHERE br.broadcast_id = $1 ORDER BY u.email ASC",
            )
            .bind(&bid)
            .fetch_all(&state.pool)
            .await?;
        let sent = recips.iter().filter(|r| r.0 == "sent").count();
        let failed = recips.iter().filter(|r| r.0 == "failed").count();
        let skipped = recips.iter().filter(|r| r.0 == "skipped").count();
        return Ok(Json(json!({
            "id": bid, "title": title, "body": body, "target": target, "createdAt": iso(created),
            "status": if sent + failed + skipped >= recips.len() && !recips.is_empty() { "done" } else { "queued" },
            "summary": { "total": recips.len(), "sent": sent, "failed": failed, "skipped": skipped },
            "recipients": recips.iter().map(|r| json!({
                "status": r.0, "name": r.1, "email": r.2, "detail": r.3, "sentAt": r.4.map(iso),
            })).collect::<Vec<_>>(),
        })));
    }
    let rows: Vec<(String, String, String, String, String, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT b.id, b.title, b.target, b.status, \
                COALESCE((SELECT COUNT(1) FROM broadcast_recipients br WHERE br.broadcast_id = b.id AND br.status = 'sent'),0)::text, \
                b.created_at \
         FROM broadcasts b ORDER BY b.created_at DESC LIMIT 100",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "broadcasts": rows.iter().map(|r| json!({
            "id": r.0, "title": r.1, "target": r.2, "status": r.3, "sent": r.4, "createdAt": iso(r.5),
        })).collect::<Vec<_>>()
    })))
}

// POST /api/admin/broadcast {title, body, target, sendNow}
pub async fn post_broadcast(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let admin = require_admin(&state, &headers).await?;
    let b = body.0;
    let title = b.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let text = b.get("body").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let target = b.get("target").and_then(|v| v.as_str()).unwrap_or("all").to_string();
    let send_now = b.get("sendNow").and_then(|v| v.as_bool()).unwrap_or(true);
    if title.is_empty() || text.is_empty() {
        return Err(ApiError::bad("missing_fields"));
    }
    if !["all", "active", "expired"].contains(&target.as_str()) {
        return Err(ApiError::bad("invalid_target"));
    }
    let bid = gen_id_pub();
    sqlx::query("INSERT INTO broadcasts (id, title, body, target, created_by) VALUES ($1,$2,$3,$4,$5)")
        .bind(&bid)
        .bind(&title)
        .bind(&text)
        .bind(&target)
        .bind(&admin.email)
        .execute(&state.pool)
        .await?;

    // penerima: distinct user sesuai target
    let users: Vec<(String,)> = match target.as_str() {
        "active" => sqlx::query_as(
            "SELECT DISTINCT u.id FROM users u JOIN devices d ON d.owner_user_id = u.id \
             JOIN subscriptions s ON s.device_id = d.id \
             WHERE u.is_active = true AND s.status = 'active' AND s.expires_at > now()",
        )
        .fetch_all(&state.pool)
        .await?,
        "expired" => sqlx::query_as(
            "SELECT DISTINCT u.id FROM users u JOIN devices d ON d.owner_user_id = u.id \
             JOIN subscriptions s ON s.device_id = d.id \
             WHERE u.is_active = true AND (s.status IN ('expired','revoked') OR s.expires_at <= now())",
        )
        .fetch_all(&state.pool)
        .await?,
        _ => sqlx::query_as("SELECT id FROM users WHERE is_active = true")
            .fetch_all(&state.pool)
            .await?,
    };
    for (uid,) in &users {
        sqlx::query("INSERT INTO broadcast_recipients (id, broadcast_id, user_id) VALUES ($1,$2,$3)")
            .bind(gen_id_pub())
            .bind(&bid)
            .bind(uid)
            .execute(&state.pool)
            .await?;
    }
    audit(&state.pool, AuditEntry {
        device_id: None, user_id: None, actor: &admin.email,
        action: "broadcast_create", target: Some(&target),
        old_val: None, new_val: Some(title.clone()),
        status: None, detail: Some(&format!("{} penerima", users.len())),
    }).await;

    if send_now {
        let summary = process_broadcast(&state, &bid).await?;
        Ok(Json(json!({ "ok": true, "id": bid, "recipients": users.len(), "result": summary })))
    } else {
        Ok(Json(json!({ "ok": true, "id": bid, "recipients": users.len(), "queued": true })))
    }
}

/// Kirim semua penerima 'pending' pada satu broadcast (dipanggil request
/// sendNow / job antrean). Telegram dibatasi jeda 50 ms per kirim.
pub async fn process_broadcast(state: &AppState, broadcast_id: &str) -> Result<Value, sqlx::Error> {
    let head: Option<(String, String)> = sqlx::query_as(
        "SELECT title, body FROM broadcasts WHERE id = $1",
    )
    .bind(broadcast_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((title, body)) = head else {
        return Ok(json!({ "sent": 0, "failed": 0, "skipped": 0 }));
    };
    let recips: Vec<(String, String)> = sqlx::query_as(
        "SELECT br.id, br.user_id FROM broadcast_recipients br \
         WHERE br.broadcast_id = $1 AND br.status = 'pending' ORDER BY br.id LIMIT 500",
    )
    .bind(broadcast_id)
    .fetch_all(&state.pool)
    .await?;
    let text = format!("[ PolarBear — Pengumuman ]\n{title}\n\n{body}");
    let mut sent = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    for (rid, uid) in &recips {
        let Some((bot, chat)) = smart_target_chat(state, uid).await else {
            sqlx::query("UPDATE broadcast_recipients SET status='skipped', detail='telegram belum terhubung' WHERE id = $1")
                .bind(rid)
                .execute(&state.pool)
                .await?;
            skipped += 1;
            continue;
        };
        let ok = crate::notify::send_telegram(state, &bot, &chat, &text).await;
        if ok {
            sqlx::query("UPDATE broadcast_recipients SET status='sent', sent_at=now() WHERE id = $1")
                .bind(rid)
                .execute(&state.pool)
                .await?;
            sent += 1;
        } else {
            sqlx::query("UPDATE broadcast_recipients SET status='failed', detail='API Telegram gagal' WHERE id = $1")
                .bind(rid)
                .execute(&state.pool)
                .await?;
            failed += 1;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let _ = sqlx::query("UPDATE broadcasts SET status = 'done' WHERE id = $1")
        .bind(broadcast_id)
        .execute(&state.pool)
        .await;
    Ok(json!({ "sent": sent, "failed": failed, "skipped": skipped }))
}

// ------------------------------------------------------------------
// B1: laporan bulanan
// ------------------------------------------------------------------

/// Susun data laporan lengkap satu device untuk satu bulan.
pub async fn build_report(state: &AppState, device_id: &str, month: &str) -> Result<Value, ApiError> {
    let device = fetch_device(&state.pool, device_id).await?.ok_or_else(ApiError::not_found)?;
    let (start, end) = month_bounds(month);
    let rows: Vec<(NaiveDate, f64, f64, f64, String, f64)> = sqlx::query_as(
        "SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition, cloud_pct FROM daily_energy \
         WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
    )
    .bind(device_id)
    .bind(start)
    .bind(end)
    .fetch_all(&state.pool)
    .await?;
    let prev = if month[5..7].parse::<u32>().unwrap_or(1) == 1 {
        format!("{}-12", month[0..4].parse::<i32>().unwrap_or(2026) - 1)
    } else {
        format!("{}-{:02}", &month[0..4], month[5..7].parse::<u32>().unwrap_or(1) - 1)
    };
    let (p_start, p_end) = month_bounds(&prev);
    let prev_totals: Option<(f64, f64, f64)> = sqlx::query_as(
        "SELECT COALESCE(SUM(pv_kwh),0), COALESCE(SUM(load_kwh),0), COALESCE(SUM(hemat_kwh),0) \
         FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3",
    )
    .bind(device_id)
    .bind(p_start)
    .bind(p_end)
    .fetch_optional(&state.pool)
    .await?;

    let total_pv: f64 = rows.iter().map(|r| r.1).sum();
    let total_load: f64 = rows.iter().map(|r| r.2).sum();
    let total_hemat: f64 = rows.iter().map(|r| r.3).sum();
    let soc_avg: Option<f64> = sqlx::query_scalar(
        "SELECT AVG(soc_avg) FROM hourly_energy WHERE device_id = $1 AND hour_ts >= $2 AND hour_ts < $3",
    )
    .bind(device_id)
    .bind(start.and_hms_opt(0, 0, 0).unwrap())
    .bind(end.and_hms_opt(0, 0, 0).unwrap())
    .fetch_one(&state.pool)
    .await
    .ok()
    .flatten();

    let mut ranked: Vec<&(NaiveDate, f64, f64, f64, String, f64)> = rows.iter().collect();
    ranked.sort_by(|a, b| b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal));
    let best = ranked.first().map(|r| json!({
        "day": r.0.to_string(), "hematKwh": round2(r.3), "pvKwh": round2(r.1), "weather": r.4,
    }));
    let worst = ranked.last().filter(|_| rows.len() > 1).map(|r| json!({
        "day": r.0.to_string(), "hematKwh": round2(r.3), "pvKwh": round2(r.1), "weather": r.4,
    }));

    let rate = match device.owner_user_id.as_deref() {
        Some(uid) => user_rate(&state, uid).await,
        None => 0.0,
    };
    let days_left = device
        .subscription
        .as_ref()
        .map(|s| ((s.expires_at - Utc::now()).num_milliseconds() as f64 / 86400_000.0).ceil() as i64);

    let monthly: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "day": r.0.to_string(), "pvKwh": round2(r.1), "loadKwh": round2(r.2),
                "hematKwh": round2(r.3), "hematRp": js_round(r.3 * rate),
                "weather": r.4, "cloudPct": r.5,
            })
        })
        .collect();

    Ok(json!({
        "month": month,
        "monthLabel": month_label(month),
        "device": { "id": device.id, "name": device.name, "serial": device.serial, "location": device.location },
        "owner": device.owner.as_ref().map(|o| json!({ "name": o.1, "email": o.2 })),
        "totals": {
            "pvKwh": round2(total_pv), "loadKwh": round2(total_load),
            "hematKwh": round2(total_hemat), "hematRp": js_round(total_hemat * rate),
            "socAvg": soc_avg.map(|v| round2(v)),
            "days": rows.len(),
        },
        "prev": prev_totals.map(|p| json!({
            "pvKwh": round2(p.0), "loadKwh": round2(p.1), "hematKwh": round2(p.2),
            "pvPct": if p.0 > 0.0 { Value::from(round2((total_pv - p.0) / p.0 * 100.0)) } else { Value::Null },
            "hematPct": if p.2 > 0.0 { Value::from(round2((total_hemat - p.2) / p.2 * 100.0)) } else { Value::Null },
        })),
        "best": best, "worst": worst,
        "subscription": device.subscription.as_ref().map(|s| json!({
            "plan": s.plan, "status": s.status,
            "expiresAt": iso(s.expires_at),
            "daysLeft": days_left,
            "renewSoon": days_left.map(|d| d < 14).unwrap_or(false),
        })),
        "rate": rate,
        "daily": monthly,
        "generatedAt": iso(Utc::now()),
    }))
}

async fn user_rate(state: &AppState, user_id: &str) -> f64 {
    sqlx::query_scalar("SELECT rate_rp_per_kwh FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .unwrap_or(0.0)
}

fn month_label(month: &str) -> String {
    const BULAN: [&str; 12] = [
        "Januari", "Februari", "Maret", "April", "Mei", "Juni",
        "Juli", "Agustus", "September", "Oktober", "November", "Desember",
    ];
    let m: usize = month[5..7].parse().unwrap_or(1);
    format!("{} {}", BULAN[(m - 1).clamp(0, 11)], &month[0..4])
}

// GET /api/report?deviceId=&month=
pub async fn get_report(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }
    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let _ = vis;
    let month = q.get("month").cloned().unwrap_or_else(last_month_str);
    Ok(Json(build_report(&state, &device_id, &month).await?))
}

// POST /api/report/send {deviceId, month} — kirim ringkasan ke Telegram pemilik
pub async fn post_report_send(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let b = body.0;
    let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
    let vis = device_visible_to(&user, fetch_device(&state.pool, device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let month = b.get("month").and_then(|v| v.as_str()).unwrap_or(&last_month_str()).to_string();
    let report = build_report(&state, device_id, &month).await?;
    let delivered = send_report_to_owner(&state, device_id, &month, &report).await;
    let status = if delivered { "sent" } else { "failed" };
    sqlx::query(
        "INSERT INTO report_logs (id, device_id, month, status, detail) VALUES ($1,$2,$3,$4,$5) \
         ON CONFLICT (device_id, month) DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, created_at = now()",
    )
    .bind(crate::util::gen_id())
    .bind(device_id)
    .bind(&month)
    .bind(status)
    .bind(if delivered { "manual" } else { "telegram gagal" })
    .execute(&state.pool)
    .await?;
    Ok(Json(json!({ "ok": true, "delivered": delivered, "month": month, "device": vis.name })))
}

/// Kirim ringkasan laporan via Telegram pemilik device. true = terkirim.
pub async fn send_report_to_owner(
    state: &AppState,
    device_id: &str,
    month: &str,
    report: &Value,
) -> bool {
    let owner = report
        .pointer("/owner/email")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let Some(_owner_email) = owner else { return false };
    let owner_id: Option<String> =
        sqlx::query_scalar("SELECT owner_user_id FROM devices WHERE id = $1")
            .bind(device_id)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
    let Some(owner_id) = owner_id else { return false };
    let Some((bot, chat)) = smart_target_chat(state, &owner_id).await else {
        return false;
    };
    let tot = &report["totals"];
    let prev = &report["prev"];
    let text = format!(
        "[ PolarBear — Laporan Bulanan ]\n{}\n{}\n\nTotal PV: {} kWh\nTotal beban: {} kWh\nTotal hemat: {} kWh (Rp {})\n{}\nLangganan: {}",
        report["device"]["name"].as_str().unwrap_or(""),
        report["monthLabel"].as_str().unwrap_or(month),
        tot["pvKwh"], tot["loadKwh"], tot["hematKwh"], tot["hematRp"],
        if prev.is_null() {
            String::new()
        } else {
            format!("vs bulan lalu: PV {}%, hemat {}%\n",
                prev["pvPct"].as_f64().map(|v| format!("{v:+.0}%")).unwrap_or("-".into()),
                prev["hematPct"].as_f64().map(|v| format!("{v:+.0}%")).unwrap_or("-".into()))
        },
        if report.pointer("/subscription/renewSoon") == Some(&Value::Bool(true)) {
            format!("aktif s.d. {} — segera perpanjang ya!", report.pointer("/subscription/expiresAt").and_then(|v| v.as_str()).unwrap_or(""))
        } else if let Some(e) = report.pointer("/subscription/expiresAt").and_then(|v| v.as_str()) {
            format!("aktif s.d. {e}")
        } else {
            "tidak aktif".into()
        },
    );
    crate::notify::send_telegram(state, &bot, &chat, &text).await
}

/// Job tanggal-1 08:05 WIB (atau pemicu manual admin): laporan semua device.
pub async fn send_monthly_reports(state: &AppState) -> Result<Value, sqlx::Error> {
    let month = last_month_str();
    let devices: Vec<(String,)> = sqlx::query_as(
        "SELECT DISTINCT de.device_id FROM daily_energy de \
         JOIN devices d ON d.id = de.device_id \
         WHERE d.owner_user_id IS NOT NULL AND to_char(de.day,'YYYY-MM') = $1",
    )
    .bind(&month)
    .fetch_all(&state.pool)
    .await?;
    let mut sent = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    for (device_id,) in &devices {
        let already: Option<String> =
            sqlx::query_scalar("SELECT status FROM report_logs WHERE device_id = $1 AND month = $2")
                .bind(device_id)
                .bind(&month)
                .fetch_optional(&state.pool)
                .await?
                .flatten();
        if already.as_deref() == Some("sent") {
            skipped += 1;
            continue;
        }
        let report = match build_report(state, device_id, &month).await {
            Ok(r) => r,
            Err(_) => {
                failed += 1;
                continue;
            }
        };
        let delivered = send_report_to_owner(&state, device_id, &month, &report).await;
        let status = if delivered { "sent" } else { "failed" };
        if delivered {
            sent += 1;
        } else {
            failed += 1;
        }
        sqlx::query(
            "INSERT INTO report_logs (id, device_id, month, status, detail) VALUES ($1,$2,$3,$4,$5) \
             ON CONFLICT (device_id, month) DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, created_at = now()",
        )
        .bind(crate::util::gen_id())
        .bind(device_id)
        .bind(&month)
        .bind(status)
        .bind("job tanggal-1")
        .execute(&state.pool)
        .await?;
    }
    Ok(json!({ "ok": true, "month": month, "devices": devices.len(), "sent": sent, "failed": failed, "skipped": skipped }))
}
