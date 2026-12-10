// TAHAP 3 (FEATURE-PLAN):
//   C3 Share Link      → /api/share-links + publik /api/share/:token
//   C2 Grup Device     → /api/groups, /api/groups/dashboard
//   C1 Bot Telegram    → /api/telegram/link (kode, status, unlink) + /api/telegram/simulate
//   C4 API & Webhook   → /api/api-keys, /api/webhooks, /api/v1/* (X-API-Key)
//   + pemicu job manual admin: POST /api/admin/jobs/run
//   + endpoint uji webhook: /api/webhook-echo/:nonce
use crate::auth::{audit, device_visible_to, fetch_device, require_admin, require_auth, AuditEntry};
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{iso, round2};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{Datelike, Duration, Utc};
use serde_json::{json, Value};

fn gen() -> String {
    crate::util::gen_id()
}

fn token_hex(n: usize) -> String {
    crate::util::gen_session_token()[..n].to_string()
}

// ------------------------------------------------------------------
// C3: share link
// ------------------------------------------------------------------

// GET /api/share-links?deviceId=
pub async fn get_share_links(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let rows: Vec<(String, String, String, Option<String>, Option<chrono::DateTime<Utc>>, Option<chrono::DateTime<Utc>>, chrono::DateTime<Utc>)> =
        sqlx::query_as(
            "SELECT s.id, s.token, s.device_id, s.label, s.expires_at, s.revoked_at, s.created_at \
             FROM share_links s JOIN devices d ON d.id = s.device_id \
             WHERE ($1 = '' OR s.device_id = $1) \
               AND ($2 = 'admin' OR d.owner_user_id = $3) \
             ORDER BY s.created_at DESC LIMIT 100",
        )
        .bind(q.get("deviceId").cloned().unwrap_or_default())
        .bind(&user.role)
        .bind(&user.id)
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(json!({
        "links": rows.iter().map(|r| json!({
            "id": r.0, "token": r.1, "deviceId": r.2, "label": r.3,
            "expiresAt": r.4.map(iso), "revokedAt": r.5.map(iso), "createdAt": iso(r.6),
            "url": format!("/share/{}", r.1),
        })).collect::<Vec<_>>()
    })))
}

// POST /api/share-links {deviceId, label?, expiresInDays?} | {action:"revoke", id}
pub async fn post_share_links(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let b = body.0;
    if b.get("action").and_then(|v| v.as_str()) == Some("revoke") {
        let id = b.get("id").and_then(|v| v.as_str()).unwrap_or("");
        // kepemilikan dicek lewat device
        let res = sqlx::query(
            "UPDATE share_links s SET revoked_at = now() FROM devices d \
             WHERE s.device_id = d.id AND s.id = $1 \
               AND ($2 = 'admin' OR d.owner_user_id = $3) AND s.revoked_at IS NULL",
        )
        .bind(id)
        .bind(&user.role)
        .bind(&user.id)
        .execute(&state.pool)
        .await?;
        if res.rows_affected() == 0 {
            return Err(ApiError::not_found());
        }
        return Ok(Json(json!({ "ok": true })));
    }
    let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
    let vis = device_visible_to(&user, fetch_device(&state.pool, device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let label = b.get("label").and_then(|v| v.as_str()).map(|s| s.to_string());
    let days = b.get("expiresInDays").and_then(|v| v.as_i64()).unwrap_or(0);
    let expires_at = if days > 0 { Some(Utc::now() + chrono::Duration::hours(24 * days)) } else { None };
    let token = token_hex(24);
    let id = gen();
    sqlx::query(
        "INSERT INTO share_links (id, token, device_id, created_by, label, expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(&id)
    .bind(&token)
    .bind(device_id)
    .bind(&user.email)
    .bind(&label)
    .bind(expires_at)
    .execute(&state.pool)
    .await?;
    audit(&state.pool, AuditEntry {
        device_id: Some(device_id), user_id: Some(&user.id), actor: &user.email,
        action: "share_link_create", target: Some(&vis.name),
        old_val: None, new_val: label.clone(), status: None,
        detail: Some(&format!("berlaku {} hari", if days > 0 { days } else { 0 })),
    }).await;
    Ok(Json(json!({ "ok": true, "id": id, "token": token, "url": format!("/share/{token}") })))
}

// GET /api/share/:token — PUBLIK, tanpa login, baca-saja
pub async fn public_share(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let row: Option<(String, String, Option<chrono::DateTime<Utc>>, Option<chrono::DateTime<Utc>>)> =
        sqlx::query_as(
            "SELECT s.device_id, d.name, s.expires_at, s.revoked_at FROM share_links s \
             JOIN devices d ON d.id = s.device_id WHERE s.token = $1",
        )
        .bind(&token)
        .fetch_optional(&state.pool)
        .await?;
    let Some((device_id, name, expires_at, revoked_at)) = row else {
        return Err(ApiError::not_found());
    };
    if revoked_at.is_some() {
        return Err(ApiError::new(StatusCode::GONE, "link_revoked"));
    }
    if let Some(exp) = expires_at {
        if exp < Utc::now() {
            return Err(ApiError::new(StatusCode::GONE, "link_expired"));
        }
    }
    let device = fetch_device(&state.pool, &device_id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let latest: Option<(chrono::DateTime<Utc>, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings \
         WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
    )
    .bind(&device_id)
    .fetch_optional(&state.pool)
    .await?;
    let today = sqlx::query_as::<_, (f64, f64, f64)>(
        "SELECT pv_kwh, load_kwh, hemat_kwh FROM daily_energy \
         WHERE device_id = $1 AND day = (now() + interval '7 hours')::date",
    )
    .bind(&device_id)
    .fetch_optional(&state.pool)
    .await?;
    let hourly: Vec<(chrono::DateTime<Utc>, f64, f64)> = sqlx::query_as(
        "SELECT hour_ts, pv_wh, load_wh FROM hourly_energy \
         WHERE device_id = $1 AND hour_ts >= now() - interval '24 hours' ORDER BY hour_ts ASC",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "share": true,
        "device": { "id": device_id, "name": name, "status": device.status, "lastSeenAt": device.last_seen_at.map(iso) },
        "latest": latest.map(|r| json!({
            "ts": iso(r.0), "pvW": r.1, "loadW": r.2, "battW": r.3,
            "soc": round2(r.4), "gridW": r.5, "tempC": r.6,
        })),
        "today": today.map(|t| json!({
            "pvKwh": round2(t.0), "loadKwh": round2(t.1), "hematKwh": round2(t.2),
        })),
        "hourly24": hourly.iter().map(|h| json!({
            "hour": iso(h.0), "pvKwh": round2(h.1 / 1000.0), "loadKwh": round2(h.2 / 1000.0),
        })).collect::<Vec<_>>(),
        "generatedAt": iso(Utc::now()),
    })))
}

// ------------------------------------------------------------------
// C2: grup device
// ------------------------------------------------------------------

// GET /api/groups
pub async fn get_groups(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let rows: Vec<(String, String, i64, Option<String>)> = sqlx::query_as(
        "SELECT g.id, g.name, (SELECT COUNT(1) FROM device_group_members m WHERE m.group_id = g.id), g.image_url \
         FROM device_groups g WHERE ($1 = 'admin' OR g.owner_user_id = $2) ORDER BY g.created_at ASC",
    )
    .bind(&user.role)
    .bind(&user.id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "groups": rows.iter().map(|r| json!({ "id": r.0, "name": r.1, "members": r.2, "imageUrl": r.3 })).collect::<Vec<_>>()
    })))
}

// POST /api/groups {action: create|rename|add-device|remove-device|delete, ...}
pub async fn post_groups(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let b = body.0;
    let action = b.get("action").and_then(|v| v.as_str()).unwrap_or("create");

    if action == "create" {
        let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if name.is_empty() {
            return Err(ApiError::bad("missing_name"));
        }
        let id = gen();
        sqlx::query("INSERT INTO device_groups (id, owner_user_id, name) VALUES ($1,$2,$3)")
            .bind(&id)
            .bind(&user.id)
            .bind(&name)
            .execute(&state.pool)
            .await?;
        return Ok(Json(json!({ "ok": true, "id": id, "name": name })));
    }

    let group_id = b.get("groupId").and_then(|v| v.as_str()).unwrap_or("");
    // kepemilikan grup: admin boleh semua, client hanya miliknya
    let owned: Option<String> = sqlx::query_scalar(
        "SELECT g.owner_user_id FROM device_groups g WHERE g.id = $1 AND ($2 = 'admin' OR g.owner_user_id = $3)",
    )
    .bind(group_id)
    .bind(&user.role)
    .bind(&user.id)
    .fetch_optional(&state.pool)
    .await?;
    if owned.is_none() {
        return Err(ApiError::not_found());
    }

    match action {
        "rename" => {
            let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            if name.is_empty() {
                return Err(ApiError::bad("missing_name"));
            }
            sqlx::query("UPDATE device_groups SET name = $2 WHERE id = $1")
                .bind(group_id)
                .bind(&name)
                .execute(&state.pool)
                .await?;
            Ok(Json(json!({ "ok": true })))
        }
        "set-image" => {
            let raw = b.get("imageUrl").and_then(|v| v.as_str()).unwrap_or("").trim();
            if raw.chars().count() > 2048 {
                return Err(ApiError::bad("image_too_long"));
            }
            let value: Option<String> = if raw.is_empty() { None } else { Some(raw.to_string()) };
            sqlx::query("UPDATE device_groups SET image_url = $2 WHERE id = $1")
                .bind(group_id)
                .bind(value)
                .execute(&state.pool)
                .await?;
            Ok(Json(json!({ "ok": true })))
        }
        "add-device" | "remove-device" => {
            let device_id = b.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            let dev = fetch_device(&state.pool, device_id).await?.ok_or_else(ApiError::not_found)?;
            // device harus milik pemilik grup (admin bebas)
            if user.role != "admin" && dev.owner_user_id.as_deref() != Some(user.id.as_str()) {
                return Err(ApiError::forbidden());
            }
            if action == "add-device" {
                sqlx::query(
                    "INSERT INTO device_group_members (group_id, device_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
                )
                .bind(group_id)
                .bind(device_id)
                .execute(&state.pool)
                .await?;
            } else {
                sqlx::query("DELETE FROM device_group_members WHERE group_id = $1 AND device_id = $2")
                    .bind(group_id)
                    .bind(device_id)
                    .execute(&state.pool)
                    .await?;
            }
            Ok(Json(json!({ "ok": true })))
        }
        "delete" => {
            sqlx::query("DELETE FROM device_groups WHERE id = $1")
                .bind(group_id)
                .execute(&state.pool)
                .await?;
            Ok(Json(json!({ "ok": true })))
        }
        _ => Err(ApiError::bad("unknown_action")),
    }
}

// GET /api/groups/dashboard?groupId=
pub async fn group_dashboard(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let group_id = q.get("groupId").cloned().unwrap_or_default();
    let chart_month: Option<String> = q.get("month").and_then(|m| {
        let mut parts = m.split('-');
        let y: i32 = parts.next()?.parse().ok()?;
        let mo: u32 = parts.next()?.parse().ok()?;
        if parts.next().is_some() || NaiveDate::from_ymd_opt(y, mo, 1).is_none() { return None; }
        Some(m.clone())
    });
    let head: Option<(String, String, String)> = sqlx::query_as(
        "SELECT id, name, owner_user_id FROM device_groups WHERE id = $1",
    )
    .bind(&group_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((gid, gname, owner)) = head else {
        return Err(ApiError::not_found());
    };
    if user.role != "admin" && owner != user.id {
        return Err(ApiError::forbidden());
    }

    let members: Vec<(String, String, String, Option<chrono::DateTime<Utc>>)> = sqlx::query_as(
        "SELECT d.id, d.name, d.status, d.last_seen_at FROM device_group_members m \
         JOIN devices d ON d.id = m.device_id WHERE m.group_id = $1 ORDER BY d.name ASC",
    )
    .bind(&gid)
    .fetch_all(&state.pool)
    .await?;

    let today_wib = (Utc::now() + Duration::hours(7)).date_naive();
    let cur_start = NaiveDate::from_ymd_opt(today_wib.year(), today_wib.month(), 1).unwrap_or(today_wib);
    let (prev_year, prev_month) = if today_wib.month() == 1 { (today_wib.year() - 1, 12) } else { (today_wib.year(), today_wib.month() - 1) };
    let prev_start = NaiveDate::from_ymd_opt(prev_year, prev_month, 1).unwrap_or(cur_start);
    let prev_end_excl = prev_start + Duration::days(i64::from(today_wib.day()));
    // Periode terpilih untuk kartu perbandingan + deret MTD: ?month=YYYY-MM, default bulan berjalan MTD.
    let (sel_start, sel_end, sel_prev_start, sel_prev_end_excl) = match &chart_month {
        Some(m) => {
            let y: i32 = m.split('-').next().unwrap_or("0").parse().unwrap_or(0);
            let mo: u32 = m.split('-').nth(1).unwrap_or("0").parse().unwrap_or(0);
            let first = NaiveDate::from_ymd_opt(y, mo, 1).unwrap_or(cur_start);
            let next_first = if mo == 12 { NaiveDate::from_ymd_opt(y + 1, 1, 1).unwrap_or(first) } else { NaiveDate::from_ymd_opt(y, mo + 1, 1).unwrap_or(first) };
            let last = next_first - Duration::days(1);
            let end = if last > today_wib { today_wib } else { last };
            let (py, pm) = if mo == 1 { (y - 1, 12) } else { (y, mo - 1) };
            let p_first = NaiveDate::from_ymd_opt(py, pm, 1).unwrap_or(prev_start);
            let p_next = if pm == 12 { NaiveDate::from_ymd_opt(py + 1, 1, 1).unwrap_or(p_first) } else { NaiveDate::from_ymd_opt(py, pm + 1, 1).unwrap_or(p_first) };
            let period_len = (end - first).num_days() + 1;
            let mut p_end = p_first + Duration::days(period_len);
            if p_end > p_next { p_end = p_next; }
            (first, end, p_first, p_end)
        }
        None => (cur_start, today_wib, prev_start, prev_end_excl),
    };
    let mut total_pv_today = 0.0;
    let mut total_load_today = 0.0;
    let mut total_hemat_today = 0.0;
    let mut total_batt_charge_today = 0.0;
    let mut total_batt_discharge_today = 0.0;
    let mut total_grid_today = 0.0;
    let mut total_hemat_month = 0.0;
    let mut online = 0i64;
    let mut offline = 0i64;
    let mut soc_w = 0.0;
    let mut soc_sum = 0.0;
    let mut per_device: Vec<Value> = vec![];
    let ids: Vec<String> = members.iter().map(|m| m.0.clone()).collect();

    for (id, name, status, _) in &members {
        if *status == "online" {
            online += 1;
        } else {
            offline += 1;
        }
        let today = sqlx::query_as::<_, (f64, f64, f64, f64, f64, f64)>(
            "SELECT pv_kwh, load_kwh, hemat_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh FROM daily_energy \
             WHERE device_id = $1 AND day = (now() + interval '7 hours')::date",
        )
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
        if let Some((pv, load, hemat, batt_charge, batt_discharge, grid)) = today {
            total_pv_today += pv;
            total_load_today += load;
            total_hemat_today += hemat;
            total_batt_charge_today += batt_charge;
            total_batt_discharge_today += batt_discharge;
            total_grid_today += grid;
        }
        let (month, prev_month_hemat): (f64, f64) = sqlx::query_as(
            "SELECT COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), \
                    COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $4 AND day < $5),0) \
             FROM daily_energy WHERE device_id = $1 AND day >= $4 AND day <= $3",
        )
        .bind(id).bind(sel_start).bind(sel_end).bind(sel_prev_start).bind(sel_prev_end_excl)
        .fetch_one(&state.pool)
        .await?;
        total_hemat_month += month;
        let (soc, batt_w): (f64, f64) = sqlx::query_as(
            "SELECT COALESCE(soc,0), COALESCE(batt_w,0) FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
        )
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or((0.0, 0.0));
        let w = batt_w.max(50.0); // bobot baterai; default 50 agar device tanpa data tetap terhitung
        soc_sum += soc * w;
        soc_w += w;
        per_device.push(json!({
            "deviceId": id, "name": name, "status": status,
            "today": { "pvKwh": round2(today.as_ref().map(|t| t.0).unwrap_or(0.0)),
                       "loadKwh": round2(today.as_ref().map(|t| t.1).unwrap_or(0.0)),
                       "hematKwh": round2(today.as_ref().map(|t| t.2).unwrap_or(0.0)),
                       "battChargeKwh": round2(today.as_ref().map(|t| t.3).unwrap_or(0.0)),
                       "battDischargeKwh": round2(today.as_ref().map(|t| t.4).unwrap_or(0.0)),
                       "gridImportKwh": round2(today.as_ref().map(|t| t.5).unwrap_or(0.0)) },
            "monthHematKwh": round2(month),
            "prevMonthHematKwh": round2(prev_month_hemat),
            "soc": round2(soc),
        }));
    }

    // deret 7 hari (jumlah semua device)
    let mut series7: Vec<Value> = vec![];
    let mut day_strs: Vec<String> = vec![];
    for back in (0..7).rev() {
        let day_sql = format!("(now() + interval '7 hours')::date - INTERVAL '{back} days'");
        let mut pv = 0.0;
        let mut hemat = 0.0;
        let mut load = 0.0;
        let mut batt_charge = 0.0;
        let mut batt_discharge = 0.0;
        let mut grid = 0.0;
        if !ids.is_empty() {
            let (p, h, l, bc, bd, g): (f64, f64, f64, f64, f64, f64) = sqlx::query_as(&format!(
                "SELECT COALESCE(SUM(pv_kwh),0), COALESCE(SUM(hemat_kwh),0), COALESCE(SUM(load_kwh),0), \
                        COALESCE(SUM(batt_charge_kwh),0), COALESCE(SUM(batt_discharge_kwh),0), COALESCE(SUM(grid_import_kwh),0) \
                 FROM daily_energy WHERE day = {day_sql} AND device_id = ANY($1)"
            ))
            .bind(&ids)
            .fetch_one(&state.pool)
            .await?;
            pv = p;
            hemat = h;
            load = l;
            batt_charge = bc;
            batt_discharge = bd;
            grid = g;
        }
        let day: chrono::NaiveDate = sqlx::query_scalar::<_, chrono::NaiveDate>(&format!(
            "SELECT ({day_sql})::date"
        ))
        .fetch_one(&state.pool)
        .await?;
        day_strs.push(day.to_string());
        series7.push(json!({ "day": day.to_string(), "pvKwh": round2(pv), "hematKwh": round2(hemat), "loadKwh": round2(load), "battChargeKwh": round2(batt_charge), "battDischargeKwh": round2(batt_discharge), "gridImportKwh": round2(grid) }));
    }

    // Deret per inverter untuk grafik: rentang 7 hari terakhir, atau sebulan penuh bila ?month=YYYY-MM dipilih.
    let (range_start, range_end, range_days): (NaiveDate, NaiveDate, Vec<String>) = match &chart_month {
        Some(m) => {
            let y: i32 = m.split('-').next().unwrap_or("0").parse().unwrap_or(0);
            let mo: u32 = m.split('-').nth(1).unwrap_or("0").parse().unwrap_or(0);
            let first = NaiveDate::from_ymd_opt(y, mo, 1).unwrap_or(today_wib);
            let next_first = if mo == 12 { NaiveDate::from_ymd_opt(y + 1, 1, 1).unwrap_or(first) } else { NaiveDate::from_ymd_opt(y, mo + 1, 1).unwrap_or(first) };
            let last = next_first - Duration::days(1);
            let end = if last > today_wib { today_wib } else { last };
            let mut days = vec![];
            let mut cur = first;
            while cur <= end { days.push(cur.to_string()); cur += Duration::days(1); }
            (first, end, days)
        }
        None => (today_wib - Duration::days(6), today_wib, day_strs.clone()),
    };
    let mut series_by_device: Vec<Value> = vec![];
    for (id, name, _, _) in &members {
        let rows: Vec<(chrono::NaiveDate, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
            "SELECT day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh \
             FROM daily_energy WHERE device_id = $1 \
             AND day >= $2 AND day <= $3 ORDER BY day",
        )
        .bind(id).bind(range_start).bind(range_end)
        .fetch_all(&state.pool)
        .await?;
        let by_day: std::collections::HashMap<String, (f64, f64, f64, f64, f64, f64)> =
            rows.iter().map(|r| (r.0.to_string(), (r.1, r.2, r.3, r.4, r.5, r.6))).collect();
        let days: Vec<Value> = range_days.iter().map(|day| {
            let v = by_day.get(day).copied().unwrap_or((0.0, 0.0, 0.0, 0.0, 0.0, 0.0));
            json!({ "day": day, "pvKwh": round2(v.0), "loadKwh": round2(v.1), "battChargeKwh": round2(v.2), "battDischargeKwh": round2(v.3), "gridImportKwh": round2(v.4), "hematKwh": round2(v.5) })
        }).collect();
        series_by_device.push(json!({ "deviceId": id, "name": name, "days": days }));
    }

    // Total bulan berjalan vs bulan lalu (hari selaras) + deret harian bulan berjalan untuk kartu perbandingan.
    let (pv_mtd, load_mtd, _hemat_mtd, pv_prev, load_prev, hemat_prev, grid_mtd, grid_prev): (f64, f64, f64, f64, f64, f64, f64, f64) = if ids.is_empty() {
        (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
    } else {
        sqlx::query_as(
            "SELECT COALESCE(SUM(pv_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), \
                    COALESCE(SUM(load_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), \
                    COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), \
                    COALESCE(SUM(pv_kwh) FILTER (WHERE day >= $4 AND day < $5),0), \
                    COALESCE(SUM(load_kwh) FILTER (WHERE day >= $4 AND day < $5),0), \
                    COALESCE(SUM(hemat_kwh) FILTER (WHERE day >= $4 AND day < $5),0), \
                    COALESCE(SUM(grid_import_kwh) FILTER (WHERE day >= $2 AND day <= $3),0), \
                    COALESCE(SUM(grid_import_kwh) FILTER (WHERE day >= $4 AND day < $5),0) \
             FROM daily_energy WHERE device_id = ANY($1) AND day >= $4 AND day <= $3",
        )
        .bind(&ids).bind(sel_start).bind(sel_end).bind(sel_prev_start).bind(sel_prev_end_excl)
        .fetch_one(&state.pool)
        .await?
    };
    let mtd_rows: Vec<(chrono::NaiveDate, f64, f64, f64, f64)> = if ids.is_empty() {
        vec![]
    } else {
        sqlx::query_as(
            "SELECT day, COALESCE(SUM(pv_kwh),0), COALESCE(SUM(load_kwh),0), COALESCE(SUM(hemat_kwh),0), COALESCE(SUM(grid_import_kwh),0) \
             FROM daily_energy WHERE device_id = ANY($1) AND day >= $2 AND day <= $3 GROUP BY day ORDER BY day",
        )
        .bind(&ids).bind(sel_start).bind(sel_end)
        .fetch_all(&state.pool)
        .await?
    };
    let mtd_by_day: std::collections::HashMap<String, (f64, f64, f64, f64)> =
        mtd_rows.iter().map(|r| (r.0.to_string(), (r.1, r.2, r.3, r.4))).collect();
    let mut series_mtd: Vec<Value> = vec![];
    let mut cur_day = sel_start;
    while cur_day <= sel_end {
        let v = mtd_by_day.get(&cur_day.to_string()).copied().unwrap_or((0.0, 0.0, 0.0, 0.0));
        series_mtd.push(json!({ "day": cur_day.to_string(), "pvKwh": round2(v.0), "loadKwh": round2(v.1), "hematKwh": round2(v.2), "gridImportKwh": round2(v.3) }));
        cur_day += Duration::days(1);
    }

    Ok(Json(json!({
        "group": { "id": gid, "name": gname },
        "totals": {
            "pvTodayKwh": round2(total_pv_today),
            "loadTodayKwh": round2(total_load_today),
            "battChargeTodayKwh": round2(total_batt_charge_today),
            "battDischargeTodayKwh": round2(total_batt_discharge_today),
            "gridTodayKwh": round2(total_grid_today),
            "hematTodayKwh": round2(total_hemat_today),
            "hematMonthKwh": round2(total_hemat_month),
            "pvMonthKwh": round2(pv_mtd),
            "pvPrevMonthKwh": round2(pv_prev),
            "loadMonthKwh": round2(load_mtd),
            "loadPrevMonthKwh": round2(load_prev),
            "hematPrevMonthKwh": round2(hemat_prev),
            "gridMonthKwh": round2(grid_mtd),
            "gridPrevMonthKwh": round2(grid_prev),
            "socAvg": if soc_w > 0.0 { json!(round2(soc_sum / soc_w)) } else { Value::Null },
            "online": online, "offline": offline,
        },
        "devices": per_device,
        "series7": series7,
        "seriesByDevice": series_by_device,
        "chartMonth": chart_month,
        "seriesMtd": series_mtd,
        "generatedAt": iso(Utc::now()),
    })))
}

// ------------------------------------------------------------------
// C1: penghubungan bot + simulate (uji tanpa jaringan)
// ------------------------------------------------------------------

// GET /api/telegram/link — status + kode aktif
pub async fn get_telegram_link(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let chat = crate::bot::linked_chat(&state, &user.id).await?;
    let linked_at: Option<chrono::DateTime<Utc>> = if chat.is_some() {
        sqlx::query_scalar("SELECT linked_at FROM telegram_links WHERE user_id = $1")
            .bind(&user.id)
            .fetch_optional(&state.pool)
            .await?
            .flatten()
    } else {
        None
    };
    let code = sqlx::query_as::<_, (String, chrono::DateTime<Utc>)>(
        "SELECT code, expires_at FROM telegram_link_codes WHERE user_id = $1 AND used_at IS NULL \
         AND expires_at > now() ORDER BY expires_at DESC LIMIT 1",
    )
    .bind(&user.id)
    .fetch_optional(&state.pool)
    .await?;
    Ok(Json(json!({
        "linked": chat.is_some(),
        "chatId": chat,
        "linkedAt": linked_at.map(iso),
        "pendingCode": code.as_ref().map(|c| c.0.clone()),
        "pendingExpiresAt": code.map(|c| iso(c.1)),
        "botUsernameHint": "Buka @BotFather-mu, kirim /start PB-KODE ke bot milikmu",
        "botConfigured": user.botToken.as_deref().map(|b| !b.is_empty()).unwrap_or(false),
    })))
}

// POST /api/telegram/link — buat kode penghubung baru
pub async fn post_telegram_link(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let code = crate::bot::make_link_code(&state, &user.id).await?;
    Ok(Json(json!({ "ok": true, "code": code, "validMinutes": 15, "command": format!("/start {code}") })))
}

// DELETE /api/telegram/link — putuskan koneksi
pub async fn delete_telegram_link(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let res = sqlx::query("DELETE FROM telegram_links WHERE user_id = $1")
        .bind(&user.id)
        .execute(&state.pool)
        .await?;
    audit(&state.pool, AuditEntry {
        device_id: None, user_id: Some(&user.id), actor: &user.email,
        action: "telegram_unlink", target: None, old_val: None, new_val: None,
        status: None, detail: None,
    }).await;
    Ok(Json(json!({ "ok": true, "removed": res.rows_affected() > 0 })))
}

// POST /api/telegram/simulate {text} — dry-run handler bot (uji + demo)
pub async fn post_telegram_simulate(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let text = body.0.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let chat = body
        .0
        .get("chatId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "SIM-CHAT".to_string());
    let reply = crate::bot::handle_message(&state, &chat, &text, Some(&user.id)).await?;
    Ok(Json(json!({ "ok": true, "reply": reply })))
}

// ------------------------------------------------------------------
// C4: API key & webhook kelola
// ------------------------------------------------------------------

// GET /api/api-keys
pub async fn get_api_keys(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let rows: Vec<(String, String, String, String, Option<chrono::DateTime<Utc>>, Option<chrono::DateTime<Utc>>, Option<chrono::DateTime<Utc>>, chrono::DateTime<Utc>)> =
        sqlx::query_as(
            "SELECT id, name, key_prefix, device_ids, expires_at, revoked_at, last_used_at, created_at \
             FROM api_keys WHERE ($1 = 'admin' OR user_id = $2) ORDER BY created_at DESC LIMIT 100",
        )
        .bind(&user.role)
        .bind(&user.id)
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(json!({
        "keys": rows.iter().map(|r| json!({
            "id": r.0, "name": r.1, "prefix": r.2, "deviceIds": r.3,
            "expiresAt": r.4.map(iso), "revokedAt": r.5.map(iso),
            "lastUsedAt": r.6.map(iso), "createdAt": iso(r.7),
        })).collect::<Vec<_>>()
    })))
}

// POST /api/api-keys {name, deviceIds?, expiresInDays?} | {action:"revoke", id}
pub async fn post_api_keys(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let b = body.0;
    if b.get("action").and_then(|v| v.as_str()) == Some("revoke") {
        let id = b.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let res = sqlx::query(
            "UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND ($2 = 'admin' OR user_id = $3) AND revoked_at IS NULL",
        )
        .bind(id)
        .bind(&user.role)
        .bind(&user.id)
        .execute(&state.pool)
        .await?;
        if res.rows_affected() == 0 {
            return Err(ApiError::not_found());
        }
        audit(&state.pool, AuditEntry {
            device_id: None, user_id: Some(&user.id), actor: &user.email,
            action: "api_key_revoke", target: Some(id), old_val: None, new_val: None,
            status: None, detail: None,
        }).await;
        return Ok(Json(json!({ "ok": true })));
    }
    let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if name.is_empty() {
        return Err(ApiError::bad("missing_name"));
    }
    let device_ids = b
        .get("deviceIds")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|v| v.to_string())).collect::<Vec<_>>().join(","))
        .unwrap_or_default();
    let days = b.get("expiresInDays").and_then(|v| v.as_i64()).unwrap_or(0);
    let expires_at = if days > 0 { Some(Utc::now() + chrono::Duration::hours(24 * days)) } else { None };
    // kunci penuh ditampilkan SEKALI: pbk_ + 48 hex
    let raw = format!("pbk_{}", crate::util::gen_session_token());
    let id = gen();
    sqlx::query(
        "INSERT INTO api_keys (id, user_id, name, key_hash, key_prefix, device_ids, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(&name)
    .bind(crate::crypto::sha256_hex(&raw))
    .bind(raw.chars().take(12).collect::<String>())
    .bind(&device_ids)
    .bind(expires_at)
    .execute(&state.pool)
    .await?;
    audit(&state.pool, AuditEntry {
        device_id: None, user_id: Some(&user.id), actor: &user.email,
        action: "api_key_create", target: Some(&name), old_val: None, new_val: None,
        status: None, detail: None,
    }).await;
    Ok(Json(json!({
        "ok": true, "id": id, "name": name,
        "key": raw, // HANYA SEKALI INI — server menyimpan hash saja
        "expiresAt": expires_at.map(iso),
    })))
}

// GET /api/webhooks
pub async fn get_webhooks(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let rows: Vec<(String, String, String, bool, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, url, events, active, created_at FROM webhook_endpoints \
         WHERE ($1 = 'admin' OR user_id = $2) ORDER BY created_at DESC LIMIT 100",
    )
    .bind(&user.role)
    .bind(&user.id)
    .fetch_all(&state.pool)
    .await?;
    // log pengiriman (opsional filter endpointId)
    let deliveries: Vec<(String, String, String, String, i32, Option<i32>, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT d.id, d.endpoint_id, d.event, d.status, d.attempts, d.last_code, d.created_at \
         FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id \
         WHERE ($1 = 'admin' OR e.user_id = $2) AND ($3 = '' OR d.endpoint_id = $3) \
         ORDER BY d.created_at DESC LIMIT 100",
    )
    .bind(&user.role)
    .bind(&user.id)
    .bind(q.get("endpointId").cloned().unwrap_or_default())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "webhooks": rows.iter().map(|r| json!({
            "id": r.0, "url": r.1, "events": r.2, "active": r.3, "createdAt": iso(r.4),
        })).collect::<Vec<_>>(),
        "deliveries": deliveries.iter().map(|d| json!({
            "id": d.0, "endpointId": d.1, "event": d.2, "status": d.3,
            "attempts": d.4, "lastCode": d.5, "createdAt": iso(d.6),
        })).collect::<Vec<_>>(),
        "supportedEvents": ["device_offline", "subscription_expired", "daily_goal"],
    })))
}

// POST /api/webhooks {url, events?, secret?} | {action:"delete"|"toggle", id}
pub async fn post_webhooks(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = require_auth(&state, &headers).await?;
    let b = body.0;
    let action = b.get("action").and_then(|v| v.as_str()).unwrap_or("create");
    if action == "delete" || action == "toggle" {
        let id = b.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if action == "delete" {
            let res = sqlx::query(
                "DELETE FROM webhook_endpoints WHERE id = $1 AND ($2 = 'admin' OR user_id = $3)",
            )
            .bind(id)
            .bind(&user.role)
            .bind(&user.id)
            .execute(&state.pool)
            .await?;
            if res.rows_affected() == 0 {
                return Err(ApiError::not_found());
            }
            return Ok(Json(json!({ "ok": true })));
        }
        let res = sqlx::query(
            "UPDATE webhook_endpoints SET active = NOT active WHERE id = $1 AND ($2 = 'admin' OR user_id = $3)",
        )
        .bind(id)
        .bind(&user.role)
        .bind(&user.id)
        .execute(&state.pool)
        .await?;
        if res.rows_affected() == 0 {
            return Err(ApiError::not_found());
        }
        return Ok(Json(json!({ "ok": true })));
    }
    let url = b.get("url").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(ApiError::bad("invalid_url"));
    }
    let events = b
        .get("events")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(","))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "device_offline,subscription_expired,daily_goal".into());
    let secret = b
        .get("secret")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("whsec_{}", token_hex(32)));
    let id = gen();
    sqlx::query(
        "INSERT INTO webhook_endpoints (id, user_id, url, secret, events) VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(&url)
    .bind(&secret)
    .bind(&events)
    .execute(&state.pool)
    .await?;
    audit(&state.pool, AuditEntry {
        device_id: None, user_id: Some(&user.id), actor: &user.email,
        action: "webhook_create", target: Some(&url), old_val: None, new_val: Some(events.clone()),
        status: None, detail: None,
    }).await;
    Ok(Json(json!({
        "ok": true, "id": id, "url": url, "events": events,
        "secret": secret, // ditampilkan sekali — dipakai user untuk memverifikasi tanda tangan
    })))
}

// ------------------------------------------------------------------
// /api/v1/* — API publik baca-saja dengan X-API-Key
// ------------------------------------------------------------------

async fn v1_device(
    state: &AppState,
    ctx: &crate::webhook::ApiKeyCtx,
    device_id: &str,
) -> Result<crate::auth::DeviceFull, ApiError> {
    let dev = fetch_device(&state.pool, device_id).await?.ok_or_else(ApiError::not_found)?;
    if !ctx.allows_device(dev.owner_user_id.as_deref(), device_id) {
        return Err(ApiError::forbidden());
    }
    Ok(dev)
}

// GET /api/v1/status?deviceId=
pub async fn v1_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let ctx = crate::webhook::authenticate_api_key(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    let dev = v1_device(&state, &ctx, &device_id).await?;
    let latest: Option<(chrono::DateTime<Utc>, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings \
         WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
    )
    .bind(&device_id)
    .fetch_optional(&state.pool)
    .await?;
    Ok(Json(json!({
        "deviceId": dev.id, "name": dev.name, "status": dev.status,
        "lastSeenAt": dev.last_seen_at.map(iso),
        "latest": latest.map(|r| json!({
            "ts": iso(r.0), "pvW": r.1, "loadW": r.2, "battW": r.3, "soc": round2(r.4), "gridW": r.5, "tempC": r.6,
        })),
        "subscription": dev.subscription.as_ref().map(|s| json!({
            "plan": s.plan, "status": s.status, "expiresAt": iso(s.expires_at),
        })),
    })))
}

// GET /api/v1/daily?deviceId=&month=YYYY-MM
pub async fn v1_daily(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let ctx = crate::webhook::authenticate_api_key(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    let dev = v1_device(&state, &ctx, &device_id).await?;
    let _ = dev;
    let month = q.get("month").cloned().unwrap_or_else(|| {
        crate::util::current_jakarta_month(Utc::now())
    });
    let (y, m): (i32, u32) = (
        month[0..4].parse().unwrap_or(2026),
        month[5..7].parse().unwrap_or(1),
    );
    let start = NaiveDate::from_ymd_opt(y, m, 1).unwrap_or(NaiveDate::from_ymd_opt(2026, 1, 1).unwrap());
    let end = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1).unwrap()
    };
    let rows: Vec<(chrono::NaiveDate, f64, f64, f64, String)> = sqlx::query_as(
        "SELECT day, pv_kwh, load_kwh, hemat_kwh, weather_condition FROM daily_energy \
         WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC LIMIT 62",
    )
    .bind(&device_id)
    .bind(start)
    .bind(end)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "deviceId": device_id, "month": month,
        "daily": rows.iter().map(|r| json!({
            "day": r.0.to_string(), "pvKwh": round2(r.1), "loadKwh": round2(r.2),
            "hematKwh": round2(r.3), "weather": r.4,
        })).collect::<Vec<_>>(),
    })))
}

// GET /api/v1/readings?deviceId=&hours=24&limit=1000
pub async fn v1_readings(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let ctx = crate::webhook::authenticate_api_key(&state, &headers).await?;
    let device_id = q.get("deviceId").cloned().unwrap_or_default();
    let dev = v1_device(&state, &ctx, &device_id).await?;
    let _ = dev;
    let hours: i64 = q.get("hours").and_then(|v| v.parse().ok()).unwrap_or(24).clamp(1, 24 * 30);
    let limit: i64 = q.get("limit").and_then(|v| v.parse().ok()).unwrap_or(1000).clamp(1, 5000);
    let rows: Vec<(chrono::DateTime<Utc>, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings \
         WHERE device_id = $1 AND ts >= now() - ($2 || ' hours')::interval \
         ORDER BY ts ASC LIMIT $3",
    )
    .bind(&device_id)
    .bind(hours.to_string())
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "deviceId": device_id, "hours": hours,
        "readings": rows.iter().map(|r| json!({
            "ts": iso(r.0), "pvW": r.1, "loadW": r.2, "battW": r.3,
            "soc": round2(r.4), "gridW": r.5, "tempC": r.6,
        })).collect::<Vec<_>>(),
    })))
}

use chrono::NaiveDate;

// ------------------------------------------------------------------
// Pemicu job manual (admin) + echo webhook uji
// ------------------------------------------------------------------

// POST /api/admin/jobs/run {job: smart|gamify|reports|broadcast|webhooks|bot|all}
pub async fn admin_jobs_run(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let admin = require_admin(&state, &headers).await?;
    let job = body.0.get("job").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let out = run_job(&state, &job, &body.0).await?;
    audit(&state.pool, AuditEntry {
        device_id: None, user_id: None, actor: &admin.email,
        action: "job_run", target: Some(&job), old_val: None, new_val: None,
        status: None, detail: None,
    }).await;
    Ok(Json(out))
}

pub async fn run_job(state: &AppState, job: &str, body: &Value) -> Result<Value, ApiError> {
    async fn smart(state: &AppState) -> Value {
        match crate::smart::run_smart_checks(state).await {
            Ok(s) => json!({ "checked": s.checked, "attempts": s.attempts.len(), "delivered": s.delivered }),
            Err(e) => json!({ "error": e.to_string() }),
        }
    }
    async fn gamify(state: &AppState) -> Value {
        match crate::routes::x_tahap2::gamify_job(state).await {
            Ok(v) => v,
            Err(e) => json!({ "error": e.to_string() }),
        }
    }
    async fn reports(state: &AppState) -> Value {
        match crate::routes::x_tahap2::send_monthly_reports(state).await {
            Ok(v) => v,
            Err(e) => json!({ "error": e.to_string() }),
        }
    }
    async fn broadcast(state: &AppState) -> Value {
        // proses broadcast queued (maks 3 antrean per pemanggilan)
        let queued: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM broadcasts WHERE status = 'queued' ORDER BY created_at ASC LIMIT 3",
        )
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
        let mut results = vec![];
        for (id,) in &queued {
            match crate::routes::x_tahap2::process_broadcast(state, id).await {
                Ok(v) => results.push(json!({ "id": id, "result": v })),
                Err(e) => results.push(json!({ "id": id, "error": e.to_string() })),
            }
        }
        json!({ "processed": results.len(), "items": results })
    }
    async fn webhooks(state: &AppState) -> Value {
        match crate::webhook::process_pending(state).await {
            Ok(s) => json!({ "tried": s.tried, "delivered": s.delivered, "failed": s.failed }),
            Err(e) => json!({ "error": e.to_string() }),
        }
    }
    async fn bot(state: &AppState) -> Value {
        match crate::bot::poll_all(state).await {
            Ok(n) => json!({ "messagesHandled": n }),
            Err(e) => json!({ "error": e.to_string() }),
        }
    }
    match job {
        "smart" => Ok(json!({ "smart": smart(state).await })),
        "gamify" => Ok(json!({ "gamify": gamify(state).await })),
        "reports" => Ok(json!({ "reports": reports(state).await })),
        "broadcast" => Ok(json!({ "broadcast": broadcast(state).await })),
        "webhooks" => Ok(json!({ "webhooks": webhooks(state).await })),
        "offline" => {
            let ids: Vec<String> = body
                .get("deviceIds")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            match crate::jobs::run_offline_sweep(state, &ids).await {
                Ok(()) => Ok(json!({ "offline": { "ok": true, "forced": ids.len() } })),
                Err(e) => Ok(json!({ "offline": { "error": e.to_string() } })),
            }
        }
        "bot" => Ok(json!({ "bot": bot(state).await })),
        "all" => Ok(json!({
            "smart": smart(state).await,
            "gamify": gamify(state).await,
            "reports": reports(state).await,
            "broadcast": broadcast(state).await,
            "webhooks": webhooks(state).await,
            "offline": json!({ "ok": true }),
            "bot": bot(state).await,
        })),
        _ => Err(ApiError::bad("unknown_job")),
    }
}

// POST /api/webhook-echo/:nonce — PENERIMA UJI webhook: mencatat payload+signature
pub async fn webhook_echo_post(
    State(state): State<AppState>,
    Path(nonce): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<Value>, ApiError> {
    if nonce.is_empty() || nonce.len() < 8 {
        return Err(ApiError::not_found());
    }
    let sig = headers.get("x-polarbear-signature").and_then(|v| v.to_str().ok()).unwrap_or("");
    let ev = headers.get("x-polarbear-event").and_then(|v| v.to_str().ok()).unwrap_or("");
    let body_str = String::from_utf8_lossy(&body).to_string();
    let rec = json!({ "event": ev, "signature": sig, "body": body_str, "receivedAt": iso(Utc::now()) });
    sqlx::query(
        "INSERT INTO app_settings (key, value) VALUES ($1,$2) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .bind(format!("wh_echo_{nonce}"))
    .bind(rec.to_string())
    .execute(&state.pool)
    .await?;
    Ok(Json(json!({ "ok": true })))
}

// GET /api/webhook-echo/:nonce — lihat apa yang tercatat (hanya pemegang nonce)
pub async fn webhook_echo_get(
    State(state): State<AppState>,
    Path(nonce): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let v: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = $1")
        .bind(format!("wh_echo_{nonce}"))
        .fetch_optional(&state.pool)
        .await?;
    Ok(Json(
        v.map(|s| serde_json::from_str::<Value>(&s).unwrap_or(json!({ "raw": s })))
            .unwrap_or(json!({ "empty": true })),
    ))
}
