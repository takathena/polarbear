// GET /api/reports + GET /api/export — port dari v1 (DR-21, F-9/F-10).
use crate::auth::{device_visible_to, fetch_device};
use crate::error::ApiError;
use crate::state::AppState;
use crate::util::{current_jakarta_month, iso, js_round, round2};
use axum::extract::State;
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Duration, NaiveDate, Utc};
use serde_json::{json, Value};

fn current_month() -> String {
    current_jakarta_month(Utc::now())
}

fn prev_month_str(month: &str) -> String {
    let parts: Vec<&str> = month.split('-').collect();
    let y: i32 = parts[0].parse().unwrap_or(2026);
    let m: u32 = parts[1].parse().unwrap_or(1);
    let d = if m == 1 {
        NaiveDate::from_ymd_opt(y - 1, 12, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(y, m - 1, 1).unwrap()
    };
    d.to_string()[..7].to_string()
}

fn month_bounds(month: &str) -> (NaiveDate, NaiveDate) {
    let parts: Vec<&str> = month.split('-').collect();
    let y: i32 = parts[0].parse().unwrap_or(2026);
    let m: u32 = parts[1].parse().unwrap_or(1);
    let start = NaiveDate::from_ymd_opt(y, m, 1).unwrap();
    let next = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1).unwrap()
    };
    (start, next)
}

// GET /api/reports?deviceId=&month=YYYY-MM
pub async fn get_reports(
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
    let _device = vis;

    let month = qp.get("month").cloned().unwrap_or_else(current_month);
    let rate = user.rateRpPerKwh;

    // daftar bulan yang punya data
    let months: Vec<String> = sqlx::query_as::<_, (String,)>(
        "SELECT DISTINCT to_char(day, 'YYYY-MM') FROM daily_energy WHERE device_id = $1",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|r| r.0)
    .collect();
    let mut months: Vec<String> = months.into_iter().map(|m| m).collect();
    months.sort();
    months.reverse();

    // baris bulan terpilih + bulan lalu
    let (m_start, m_end) = month_bounds(&month);
    let month_rows: Vec<(f64, f64, f64, f64, f64, f64, String, String, f64)> = sqlx::query_as(
        "SELECT pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, \
                to_char(day, 'YYYY-MM-DD'), weather_condition, cloud_pct \
         FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
    )
    .bind(&device_id)
    .bind(m_start)
    .bind(m_end)
    .fetch_all(&state.pool)
    .await?;

    // Jumlah request (reading masuk) per hari, tanggal Asia/Jakarta — untuk heatmap langganan.
    let req_start = chrono::DateTime::<Utc>::from_naive_utc_and_offset(
        m_start.and_hms_opt(0, 0, 0).unwrap(),
        Utc,
    ) - Duration::hours(7);
    let req_end = chrono::DateTime::<Utc>::from_naive_utc_and_offset(
        m_end.and_hms_opt(0, 0, 0).unwrap(),
        Utc,
    ) - Duration::hours(7);
    let req_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT to_char((ts AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD'), count(*) \
         FROM readings WHERE device_id = $1 AND ts >= $2 AND ts < $3 GROUP BY 1",
    )
    .bind(&device_id)
    .bind(req_start)
    .bind(req_end)
    .fetch_all(&state.pool)
    .await?;
    let req_map: std::collections::HashMap<String, i64> =
        req_rows.into_iter().collect();

    let (p_start, p_end) = month_bounds(&prev_month_str(&month));
    let prev_rows: Vec<(f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh \
         FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3",
    )
    .bind(&device_id)
    .bind(p_start)
    .bind(p_end)
    .fetch_all(&state.pool)
    .await?;

    let sum_all = |rows: &[(f64, f64, f64, f64, f64, f64)]| -> (f64, f64, f64, f64, f64, f64) {
        rows.iter().fold((0.0, 0.0, 0.0, 0.0, 0.0, 0.0), |acc, r| {
            (acc.0 + r.0, acc.1 + r.1, acc.2 + r.2, acc.3 + r.3, acc.4 + r.4, acc.5 + r.5)
        })
    };
    let month_sums: Vec<(f64, f64, f64, f64, f64, f64)> = month_rows
        .iter()
        .map(|r| (r.0, r.1, r.2, r.3, r.4, r.5))
        .collect();
    let totals = sum_all(&month_sums);
    let prev = sum_all(&prev_rows);

    // weatherMix — dari weather_condition yang kini selalu terisi (perbaikan P1-1)
    let mut conditions: Vec<String> = month_rows
        .iter()
        .map(|r| r.7.clone())
        .collect();
    conditions.sort();
    conditions.dedup();
    let weather_mix: Vec<Value> = conditions
        .iter()
        .map(|c| {
            json!({
                "condition": c,
                "days": month_rows.iter().filter(|r| &r.7 == c).count(),
            })
        })
        .collect();

    Ok(Json(json!({
        "month": month,
        "months": months,
        "rate": rate,
        "totals": {
            "pvKwh": round2(totals.0), "loadKwh": round2(totals.1),
            "battChargeKwh": round2(totals.2), "battDischargeKwh": round2(totals.3),
            "gridImportKwh": round2(totals.4), "hematKwh": round2(totals.5),
            "hematRp": js_round(totals.5 * rate),
        },
        "prev": {
            "pvKwh": round2(prev.0), "loadKwh": round2(prev.1),
            "battChargeKwh": round2(prev.2), "battDischargeKwh": round2(prev.3),
            "gridImportKwh": round2(prev.4), "hematKwh": round2(prev.5),
        },
        "daily": month_rows.iter().map(|d| json!({
            "day": d.6, "pvKwh": round2(d.0), "loadKwh": round2(d.1), "hematKwh": round2(d.5),
            "hematRp": js_round(d.5 * rate), "gridImportKwh": round2(d.4),
            "battChargeKwh": round2(d.2), "battDischargeKwh": round2(d.3),
            "weatherCondition": d.7, "cloudPct": d.8,
            "requests": req_map.get(&d.6).copied().unwrap_or(0),
        })).collect::<Vec<_>>(),
        "weatherMix": weather_mix,
    })))
}

fn csv_escape(v: &Value) -> String {
    let s = match v {
        Value::Null => String::new(),
        other => other.to_string().trim_matches('"').to_string(),
    };
    if s.contains('"') || s.contains(',') || s.contains('\n') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s
    }
}

fn f(v: f64) -> Value {
    Value::from(round2(v))
}

// GET /api/export?deviceId=&type=daily|readings&month=YYYY-MM
pub async fn export_csv(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let user = crate::auth::require_auth(&state, &headers).await?;
    let qp = q;
    let device_id = qp.get("deviceId").cloned().unwrap_or_default();
    let ctype = qp.get("type").cloned().unwrap_or_else(|| "daily".into());
    let month = qp.get("month").cloned().unwrap_or_else(current_month);
    if device_id.is_empty() {
        return Err(ApiError::bad("missing_deviceId"));
    }
    let vis = device_visible_to(&user, fetch_device(&state.pool, &device_id).await?)
        .await
        .ok_or_else(ApiError::not_found)?;
    let device = vis;

    let jkt = Duration::hours(7);
    let csv = if ctype == "readings" {
        let start = month_bounds(&month).0.and_hms_opt(0, 0, 0).unwrap();
        let start_ts =
            chrono::DateTime::<Utc>::from_naive_utc_and_offset(start, Utc) - jkt;
        let end = month_bounds(&month).1.and_hms_opt(0, 0, 0).unwrap();
        let end_ts = chrono::DateTime::<Utc>::from_naive_utc_and_offset(end, Utc) - jkt;
        let rows: Vec<(chrono::DateTime<Utc>, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
            "SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings \
             WHERE device_id = $1 AND ts >= $2 AND ts < $3 ORDER BY ts ASC LIMIT 10000",
        )
        .bind(&device_id)
        .bind(start_ts)
        .bind(end_ts)
        .fetch_all(&state.pool)
        .await?;
        let mut out = String::from("waktu_wib,pv_w,beban_w,baterai_w,soc_pct,pln_w,suhu_c\n");
        for r in &rows {
            let wib = (r.0 + jkt).format("%Y-%m-%d %H:%M").to_string();
            let vals = vec![
                Value::String(wib),
                Value::from(js_round(r.1)),
                Value::from(js_round(r.2)),
                Value::from(js_round(r.3)),
                f(r.4),
                Value::from(js_round(r.5)),
                f(r.6),
            ];
            out.push_str(
                &vals
                    .iter()
                    .map(csv_escape)
                    .collect::<Vec<_>>()
                    .join(","),
            );
            out.push('\n');
        }
        out
    } else {
        let (m_start, m_end) = month_bounds(&month);
        let rows: Vec<(String, f64, f64, f64, f64, f64, f64, String, f64)> = sqlx::query_as(
            "SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, \
                    grid_import_kwh, hemat_kwh, weather_condition, cloud_pct \
             FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
        )
        .bind(&device_id)
        .bind(m_start)
        .bind(m_end)
        .fetch_all(&state.pool)
        .await?;
        let mut out = String::from(
            "hari,pv_kwh,beban_kwh,baterai_masuk_kwh,baterai_keluar_kwh,impor_pln_kwh,hemat_kwh,hemat_rp,cuaca,awan_pct\n",
        );
        for d in &rows {
            let vals = vec![
                Value::String(d.0.clone()),
                f(d.1),
                f(d.2),
                f(d.3),
                f(d.4),
                f(d.5),
                f(d.6),
                Value::from(js_round(d.6 * user.rateRpPerKwh)),
                Value::String(d.7.clone()),
                f(d.8),
            ];
            out.push_str(&vals.iter().map(csv_escape).collect::<Vec<_>>().join(","));
            out.push('\n');
        }
        out
    };

    let serial_part = device
        .serial
        .clone()
        .unwrap_or_else(|| device.id.chars().rev().take(8).collect::<String>().chars().rev().collect());
    let fname = format!("polarbear_{serial_part}_{ctype}_{month}.csv");
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{fname}\""),
            ),
        ],
        csv,
    )
        .into_response())
}

// dipakai admin.rs untuk id device terakhir pada alert test
pub fn _unused(_: chrono::DateTime<Utc>) -> String {
    iso(Utc::now())
}
