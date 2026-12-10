// GET /api/devices + GET /api/dashboard — port dari v1 (F-9, F-10, DR-22/23/26).
use crate::auth::{device_visible_to, fetch_device, latest_json, sub_json};
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{current_jakarta_month, iso, jakarta_date, jakarta_hour_f32, round2, start_of_jakarta_day};
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use chrono::{Datelike, Duration, NaiveDateTime, Timelike, Utc};
use serde_json::{json, Value};
use sqlx::Row;

// GET /api/devices
pub async fn list_devices(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth(&state, &headers).await?;
    let is_admin = user.role == "admin";

    let rows = if is_admin {
        sqlx::query_as::<_, crate::auth::DeviceRowRaw>(&format!(
            "{} ORDER BY d.created_at ASC",
            crate::auth::DEVICE_SELECT
        ))
        .fetch_all(&state.pool)
        .await?
    } else {
        sqlx::query_as::<_, crate::auth::DeviceRowRaw>(&format!(
            "{} WHERE d.owner_user_id = $1 ORDER BY d.created_at ASC",
            crate::auth::DEVICE_SELECT
        ))
        .bind(&user.id)
        .fetch_all(&state.pool)
        .await?
    };

    let devices: Vec<crate::auth::DeviceFull> = rows
        .into_iter()
        .map(crate::auth::map_device)
        .collect();

    let ids: Vec<String> = devices.iter().map(|d| d.id.clone()).collect();
    // Latest reading per device via DISTINCT ON (efisien, tanpa N+1)
    let mut latest_map: std::collections::HashMap<String, (chrono::DateTime<Utc>, f64, f64, f64, f64, f64, f64)> =
        Default::default();
    if !ids.is_empty() {
        let lr = sqlx::query(
            "SELECT DISTINCT ON (device_id) device_id, ts, pv_w, load_w, batt_w, soc, grid_w, temp_c \
             FROM readings WHERE device_id = ANY($1) ORDER BY device_id, ts DESC",
        )
        .bind(&ids)
        .fetch_all(&state.pool)
        .await?;
        for r in lr {
            latest_map.insert(
                r.get::<String, _>("device_id"),
                (
                    r.get("ts"),
                    r.get("pv_w"),
                    r.get("load_w"),
                    r.get("batt_w"),
                    r.get("soc"),
                    r.get("grid_w"),
                    r.get("temp_c"),
                ),
            );
        }
    }

    let now = Utc::now();
    let mut out: Vec<Value> = vec![];
    for d in &devices {
        // P1-10: client tetap melihat device miliknya walau expired (status di banner UI).
        let online = match latest_map.get(&d.id) {
            Some(l) => (now - l.0) < Duration::minutes(15),
            None => false,
        };
        let sub = &d.subscription;
        let days_left = sub
            .as_ref()
            .map(|s| ((s.expires_at - now).num_milliseconds() as f64 / 86400_000.0).ceil() as i64);
        out.push(json!({
            "id": d.id, "name": d.name, "serial": d.serial, "profileKey": d.profile_key,
            "tokenMask": format!("pb_{}", "\u{2022}".repeat(32)),
            "location": d.location, "lat": d.lat, "lon": d.lon, "imageUrl": d.image_url,
            "status": if online { "online" } else { "offline" },
            "lastSeenAt": latest_map.get(&d.id).map(|l| iso(l.0)).or(d.last_seen_at.map(iso)),
            "createdAt": iso(d.created_at),
            "owner": d.owner.as_ref().map(|o| json!({ "id": o.0, "name": o.1, "email": o.2 })),
            "subscription": sub.as_ref().map(|s| json!({
                "plan": s.plan, "status": s.status,
                "startsAt": iso(s.starts_at), "expiresAt": iso(s.expires_at),
                "priceRp": s.price_rp, "daysLeft": days_left,
            })),
            "latest": latest_map.get(&d.id).map(latest_json),
        }));
    }

    Ok(Json(json!({ "devices": out })))
}

// GET /api/dashboard?deviceId=
pub async fn dashboard(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = crate::auth::require_auth(&state, &headers).await?;
    let device_id = q
        .get("deviceId")
        .cloned()
        .unwrap_or_default();
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }

    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let device = vis;

    let now = Utc::now();
    let today_str = crate::util::jakarta_day_str(now);
    let today_start = start_of_jakarta_day(jakarta_date(now));
    let yesterday_day = jakarta_date(today_start - Duration::hours(24));

    // 1) reading terbaru
    let latest = sqlx::query_as::<_, (chrono::DateTime<Utc>, f64, f64, f64, f64, f64, f64)>(
        "SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings \
         WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
    )
    .bind(&device_id)
    .fetch_optional(&state.pool)
    .await?;

    // 2) penjumlahan reading hari ini (delta Wh)
    let t = sqlx::query_as::<_, (f64, f64, f64, f64, f64)>(
        "SELECT COALESCE(SUM(pv_wh),0), COALESCE(SUM(load_wh),0), COALESCE(SUM(batt_charge_wh),0), \
                COALESCE(SUM(batt_discharge_wh),0), COALESCE(SUM(grid_import_wh),0) \
         FROM readings WHERE device_id = $1 AND ts >= $2",
    )
    .bind(&device_id)
    .bind(today_start)
    .fetch_one(&state.pool)
    .await?;
    let t = (t.0 / 1000.0, t.1 / 1000.0, t.2 / 1000.0, t.3 / 1000.0, t.4 / 1000.0); // → kWh
    let today_hemat = (t.0 + t.3 - t.2).max(0.0);

    // 3) daily rows
    let yesterday_daily: Option<(f64, f64, f64)> = sqlx::query_as(
        "SELECT pv_kwh, load_kwh, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day = $2",
    )
    .bind(&device_id)
    .bind(yesterday_day)
    .fetch_optional(&state.pool)
    .await?;

    let last7: Vec<f64> = sqlx::query_scalar::<_, f64>(
        "SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 7",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .collect();
    let avg7d_hemat = if last7.is_empty() {
        0.0
    } else {
        last7.iter().sum::<f64>() / last7.len() as f64
    };

    let _month_str = current_jakarta_month(now);
    let month_start = start_of_jakarta_day(jakarta_date(now))
        .date_naive()
        .with_day(1)
        .unwrap();
    let month_daily: Vec<f64> = sqlx::query_scalar::<_, f64>(
        "SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < ($2 + INTERVAL '1 month') ORDER BY day ASC",
    )
    .bind(&device_id)
    .bind(month_start)
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .collect();
    let month_hemat_kwh: f64 = month_daily.iter().sum();

    // bulan lalu
    let prev_month_start = if month_start.month() == 1 {
        chrono::NaiveDate::from_ymd_opt(month_start.year() - 1, 12, 1).unwrap()
    } else {
        chrono::NaiveDate::from_ymd_opt(month_start.year(), month_start.month() - 1, 1).unwrap()
    };
    let month_prev_hemat_kwh: f64 = sqlx::query_scalar::<_, f64>(
        "SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < ($2 + INTERVAL '1 month')",
    )
    .bind(&device_id)
    .bind(prev_month_start)
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .sum();

    // 4) hourly 7 hari dari continuous aggregate TimescaleDB (real-time)
    let hourly7d: Vec<(chrono::DateTime<Utc>, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT hour_ts, pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, soc_avg \
         FROM hourly_energy WHERE device_id = $1 AND hour_ts >= $2 ORDER BY hour_ts ASC",
    )
    .bind(&device_id)
    .bind(now - Duration::hours(7 * 24))
    .fetch_all(&state.pool)
    .await?;

    // 5) proyeksi akhir hari (F-10): pola porsi PV per jam-of-day 7 hari terakhir
    let hour_now = jakarta_hour_f32(now);
    let mut by_hour: std::collections::HashMap<i32, f64> = Default::default();
    let mut total7 = 0.0;
    for h in &hourly7d {
        let hh = (h.0 + Duration::hours(7)).hour() as i32;
        *by_hour.entry(hh).or_insert(0.0) += h.1;
        total7 += h.1;
    }
    let mut harvested_by_now = 0.0;
    for (hh, wh) in &by_hour {
        if *hh as f64 <= hour_now {
            harvested_by_now += wh;
        }
    }
    let proj_hemat_kwh: Option<f64> = if harvested_by_now > 0.0 && total7 > 0.0 {
        Some((today_hemat / (harvested_by_now / total7)) * 0.999)
            .map(|v| v.max(today_hemat))
    } else {
        None
    };

    // 6) daily rows: 60 terakhir (median "jika cerah") + 30 terakhir (bar chart)
    let daily60: Vec<(String, f64, String)> = sqlx::query_as(
        "SELECT to_char(day, 'YYYY-MM-DD'), hemat_kwh, weather_condition FROM daily_energy \
         WHERE device_id = $1 ORDER BY day DESC LIMIT 60",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?;
    let mut clear_days: Vec<f64> = daily60
        .iter()
        .filter(|(_, _, c)| c == "clear")
        .map(|(_, h, _)| *h)
        .collect();
    clear_days.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut sunny_potential_kwh: Option<f64> = if clear_days.is_empty() {
        None
    } else {
        Some(clear_days[clear_days.len() / 2])
    };

    // 7) series 24 jam
    let since24h = now - Duration::hours(24);
    let series24h: Vec<(chrono::DateTime<Utc>, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT ts, pv_w, load_w, batt_w, soc FROM readings WHERE device_id = $1 AND ts >= $2 ORDER BY ts ASC",
    )
    .bind(&device_id)
    .bind(since24h)
    .fetch_all(&state.pool)
    .await?;

    // 8) daily30 — satu query, 30 hari terakhir lalu dibalik jadi menaik (seperti v1)
    let daily30_rows: Vec<(String, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, hemat_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh \
         FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 30",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?;
    let daily30: Vec<Value> = daily30_rows
        .iter()
        .rev()
        .map(|d| {
            json!({
                "day": d.0, "pvKwh": round2(d.1), "loadKwh": round2(d.2), "hematKwh": round2(d.3),
                "battChargeKwh": round2(d.4), "battDischargeKwh": round2(d.5), "gridImportKwh": round2(d.6),
            })
        })
        .collect();

    // 8b) dailyYear — 366 hari terakhir untuk dropdown rentang 30 hari sampai 1 tahun di dashboard.
    let daily_year_rows: Vec<(String, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, hemat_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh \
         FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 366",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?;
    let daily_year: Vec<Value> = daily_year_rows
        .iter()
        .rev()
        .map(|d| {
            json!({
                "day": d.0, "pvKwh": round2(d.1), "loadKwh": round2(d.2), "hematKwh": round2(d.3),
                "battChargeKwh": round2(d.4), "battDischargeKwh": round2(d.5), "gridImportKwh": round2(d.6),
            })
        })
        .collect();

    // 9) cuaca per lokasi device (F-8)
    let mut weather: Vec<Value> = vec![];
    let mut weather_hourly: Vec<Value> = vec![];
    let mut weather_tomorrow_hourly: Vec<Value> = vec![];
    if let (Some(_lat), Some(_lon), Some(lk)) = (device.lat, device.lon, &device.loc_key) {
        let rows: Vec<(String, f64, String, f64, f64, f64, f64, bool)> = sqlx::query_as(
            "SELECT day, cloud_pct, condition, temp_min_c, temp_max_c, humidity, precip_mm, forecast \
             FROM weather_days WHERE loc_key = $1 AND day >= $2 ORDER BY day ASC LIMIT 7",
        )
        .bind(lk)
        .bind(&today_str)
        .fetch_all(&state.pool)
        .await?;
        weather = rows
            .into_iter()
            .map(|w| {
                json!({
                    "day": w.0, "cloudPct": w.1, "condition": w.2,
                    "tempMinC": w.3, "tempMaxC": w.4, "humidity": w.5,
                    "precipMm": w.6, "forecast": w.7,
                })
            })
            .collect();

        // Per jam: jam ini + 6 jam ke depan (strip cuaca dashboard). Kosong sampai
        // job cuaca (:07) pertama setelah migrasi 0008.
        let hourly_rows: Vec<(NaiveDateTime, f64, f64, f64, String)> = sqlx::query_as(
            "SELECT hour_ts, temp_c, cloud_pct, precip_mm, condition FROM weather_hourly \
             WHERE loc_key = $1 AND hour_ts >= date_trunc('hour', now() AT TIME ZONE 'Asia/Jakarta') \
             ORDER BY hour_ts ASC LIMIT 7",
        )
        .bind(lk)
        .fetch_all(&state.pool)
        .await?;
        weather_hourly = hourly_rows
            .into_iter()
            .map(|w| {
                json!({
                    "ts": w.0.format("%Y-%m-%dT%H:%M:%S").to_string(),
                    "tempC": w.1, "cloudPct": w.2, "precipMm": w.3, "condition": w.4,
                })
            })
            .collect();

        // Per jam 3 hari ke depan penuh: jam hujan/cerah akurat per hari.
        let tomorrow_rows: Vec<(NaiveDateTime, f64, f64, f64, String)> = sqlx::query_as(
            "SELECT hour_ts, temp_c, cloud_pct, precip_mm, condition FROM weather_hourly \
             WHERE loc_key = $1 AND hour_ts >= ($2::date + 1)::timestamp \
             AND hour_ts < ($2::date + 4)::timestamp ORDER BY hour_ts ASC LIMIT 72",
        )
        .bind(lk)
        .bind(&today_str)
        .fetch_all(&state.pool)
        .await?;
        weather_tomorrow_hourly = tomorrow_rows
            .into_iter()
            .map(|w| {
                json!({
                    "ts": w.0.format("%Y-%m-%dT%H:%M:%S").to_string(),
                    "tempC": w.1, "cloudPct": w.2, "precipMm": w.3, "condition": w.4,
                })
            })
            .collect();
    }

    // Potensi PV hari ini diskalakan mengikuti kondisi hari ini (ramalan lokasi device):
    // cerah penuh, hujan seperempatnya. Tanpa data cuaca hari ini nilai mentah dipakai.
    if let Some(tw) = weather.first() {
        let factor = match tw.get("condition").and_then(|v| v.as_str()).unwrap_or("") {
            "clear" => 1.0,
            "partly" => 0.75,
            "cloudy" => 0.45,
            "rain" => 0.25,
            _ => 1.0,
        };
        if let Some(p) = sunny_potential_kwh {
            sunny_potential_kwh = Some(p * factor);
        }
    }

    // 10) pending commands
    let pending_commands: Vec<(String, i32, i32, String)> = sqlx::query_as(
        "SELECT id, reg, value, label FROM commands WHERE device_id = $1 AND status = 'pending'",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?;

    let rate = user.rateRpPerKwh;

    Ok(Json(json!({
        "device": {
            "id": device.id, "name": device.name, "serial": device.serial, "profileKey": device.profile_key,
            "location": device.location, "lat": device.lat, "lon": device.lon, "imageUrl": device.image_url, "status": device.status,
            "lastSeenAt": device.last_seen_at.map(iso),
            "createdAt": iso(device.created_at),
            "owner": device.owner.as_ref().map(|o| json!({ "id": o.0, "name": o.1, "email": o.2 })),
            "subscription": sub_json(&device),
            "latest": latest.as_ref().map(latest_json),
        },
        "rate": rate,
        "now": latest.as_ref().map(latest_json),
        "today": {
            "pvKwh": round2(t.0), "loadKwh": round2(t.1),
            "battChargeKwh": round2(t.2), "battDischargeKwh": round2(t.3),
            "gridImportKwh": round2(t.4), "hematKwh": round2(today_hemat),
        },
        "yesterday": yesterday_daily.map(|y| json!({ "pvKwh": y.0, "loadKwh": y.1, "hematKwh": y.2 })),
        "avg7dHemat": round2(avg7d_hemat),
        "monthHematKwh": round2(month_hemat_kwh),
        "monthPrevHematKwh": round2(month_prev_hemat_kwh),
        "projHematKwh": proj_hemat_kwh.map(round2),
        "sunnyPotentialKwh": sunny_potential_kwh.map(round2),
        "series24h": series24h.iter().map(|s| json!({
            "ts": iso(s.0), "pvW": s.1, "loadW": s.2, "battW": s.3, "soc": s.4,
        })).collect::<Vec<_>>(),
        "hourly7d": hourly7d.iter().map(|h| json!({
            "hourTs": iso(h.0),
            "pvWh": round2(h.1), "loadWh": round2(h.2),
            "hematWh": round2((h.1 + h.3 - h.2).max(0.0)),
            "battNetWh": round2(h.3 - h.2),
            "socAvg": round2(h.4),
        })).collect::<Vec<_>>(),
        "daily30": daily30,
        "dailyYear": daily_year,
        "weather": weather,
        "weatherHourly": weather_hourly,
        "weatherTomorrowHourly": weather_tomorrow_hourly.clone(),
        "weatherAheadHourly": weather_tomorrow_hourly,
        "pendingCommands": pending_commands.iter().map(|c| json!({
            "id": c.0, "reg": c.1, "value": c.2, "label": c.3,
        })).collect::<Vec<_>>(),
        "spark": hourly7d.iter().rev().take(24).rev().map(|h| round2(h.1)).collect::<Vec<_>>(),
    })))
}
