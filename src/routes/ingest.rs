use crate::auth::{extract_client_ip, hash_token};
use crate::profile::{InverterMapping, PollConfig};
use crate::state::AppState;
use axum::{
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::{FixedOffset, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::collections::HashMap;
use std::net::SocketAddr;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct IngestPayload {
    pub device: String,
    pub slave: Option<i32>,
    #[serde(default)]
    pub ok: bool,
    pub error: Option<String>,
    pub raw_input: Option<HashMap<String, i64>>,
    pub raw_holding: Option<HashMap<String, i64>>,
    pub live: Option<Value>,
    pub holding: Option<HashMap<String, i64>>,
    #[serde(default)]
    pub results: Vec<CmdResult>,
}

#[derive(Deserialize)]
pub struct CmdResult {
    pub id: Option<i64>,
    #[serde(default)]
    pub ok: bool,
    pub readback: Option<i32>,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct OutCommand {
    pub id: i64,
    pub reg: i32,
    pub value: i32,
}

#[derive(Serialize)]
pub struct IngestResponse {
    pub commands: Vec<OutCommand>,
    pub poll: PollConfig,
    pub poll_ms: u64,
}

pub async fn handle_ingest(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<IngestPayload>,
) -> Result<Json<IngestResponse>, (StatusCode, String)> {
    let ip = extract_client_ip(&headers, peer, state.cfg.trust_proxy);

    let raw_token = headers
        .get("x-api-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or((StatusCode::UNAUTHORIZED, "Header X-API-Key wajib diisi".to_string()))?;

    let token_hash = hash_token(raw_token);

    let gw_row = sqlx::query(
        r#"
        SELECT g.id, g.user_id, g.device_id, g.name, g.max_req_per_min, g.drop_mode,
               u.is_active, u.tariff_per_kwh, u.tz_offset_min,
               p.mapping_json
        FROM gateways g
        JOIN users u ON u.id = g.user_id
        LEFT JOIN inverter_profiles p ON p.id = g.profile_id
        WHERE g.token_hash = $1
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let Some(gw) = gw_row else {
        if !state
            .limiter
            .check_ip(&format!("ingest:{ip}"), state.cfg.ingest_unknown_ip_max_per_min)
        {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                "Terlalu banyak percobaan token tidak valid".to_string(),
            ));
        }
        return Err((StatusCode::UNAUTHORIZED, "API Key tidak valid".to_string()));
    };

    let gateway_id: Uuid = gw.get("id");
    let user_id: Uuid = gw.get("user_id");
    let gw_name: String = gw.get("name");
    let drop_mode: bool = gw.get("drop_mode");
    let is_active: bool = gw.get("is_active");
    let max_req_per_min: i32 = gw.get("max_req_per_min");
    let tariff_per_kwh: f64 = gw.get("tariff_per_kwh");
    let tz_offset_min: i32 = gw.get("tz_offset_min");
    let mapping_val: Option<Value> = gw.get("mapping_json");
    let mapping: InverterMapping = mapping_val
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_else(|| InverterMapping {
            poll: PollConfig::default(),
            live_fields: HashMap::new(),
            settings: Vec::new(),
        });

    // 1. Cek Drop Mode (Kill Switch oleh Admin) atau user nonaktif
    if drop_mode || !is_active {
        state.limiter.record_dropped(gateway_id);
        return Err((
            StatusCode::FORBIDDEN,
            "Gateway dalam Drop Mode (dinonaktifkan oleh Admin)".to_string(),
        ));
    }

    // 2. Cek Rate Limit per Gateway (kecuali jika membawa results eksekusi perintah)
    let has_results = !payload.results.is_empty();
    if !state.limiter.check_gateway(gateway_id, max_req_per_min) && !has_results {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            format!("Rate limit tercapai ({max_req_per_min} req/menit)"),
        ));
    }

    // 3. Terjemahkan raw_input/raw_holding menggunakan mapping profil inverter
    let raw_holding_map = payload
        .raw_holding
        .as_ref()
        .or(payload.holding.as_ref())
        .cloned()
        .unwrap_or_default();

    let decoded_live: Option<Value> = if let Some(raw_in) = &payload.raw_input {
        Some(mapping.decode_raw(raw_in, &raw_holding_map))
    } else {
        payload.live.clone()
    };

    let holding_json = if payload.raw_holding.is_some() || payload.holding.is_some() {
        Some(serde_json::to_value(&raw_holding_map).unwrap_or_else(|_| serde_json::json!({})))
    } else {
        None
    };

    // 4. Update status gateway di PostgreSQL
    sqlx::query(
        r#"
        UPDATE gateways
        SET last_seen = NOW(),
            last_slave = COALESCE($2, last_slave),
            last_ok = $3,
            last_error = $4,
            last_live = COALESCE($5, last_live),
            last_holding = COALESCE($6, last_holding)
        WHERE id = $1
        "#,
    )
    .bind(gateway_id)
    .bind(payload.slave)
    .bind(payload.ok)
    .bind(payload.error.as_deref())
    .bind(decoded_live.as_ref())
    .bind(holding_json.as_ref())
    .execute(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // 5. Proses hasil perintah (results)
    for r in &payload.results {
        let Some(cmd_id) = r.id else { continue };
        let status = if r.ok { "ok" } else { "gagal" };
        let detail = r
            .error
            .clone()
            .unwrap_or_else(|| format!("Balasan: {:?}", r.readback));

        let updated = sqlx::query(
            r#"
            UPDATE commands
            SET status = $1, detail = $2
            WHERE id = $3 AND gateway_id = $4
            RETURNING reg, label, old_shown, shown
            "#,
        )
        .bind(status)
        .bind(&detail)
        .bind(cmd_id)
        .bind(gateway_id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        if let Some(cmd_row) = updated {
            let reg: i32 = cmd_row.get("reg");
            let label: String = cmd_row.get("label");
            let old_shown: Option<String> = cmd_row.get("old_shown");
            let shown: Option<String> = cmd_row.get("shown");
            let _ = sqlx::query(
                "INSERT INTO audit_logs (gateway_id, reg, label, old_val, new_val, status, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)",
            )
            .bind(gateway_id)
            .bind(reg)
            .bind(label)
            .bind(old_shown.unwrap_or_default())
            .bind(shown.unwrap_or_default())
            .bind(status)
            .bind(&detail)
            .execute(&state.db)
            .await;
        }
    }

    // 6. Tulis telemetry ke InfluxDB & update daily_savings (TANPA Auto-SOC)
    if payload.ok {
        if let Some(live) = &decoded_live {
            let now_ts = Utc::now().timestamp();
            if let Err(e) = state
                .influx
                .write_telemetry(user_id, gateway_id, &payload.device, live, now_ts)
                .await
            {
                tracing::warn!("Gagal tulis ke InfluxDB: {e}");
            }

            let epv1 = live.get("epv1_today").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let epv2 = live.get("epv2_today").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let pv_kwh = (epv1 + epv2).max(0.0);
            let savings = pv_kwh * tariff_per_kwh;
            let offset = FixedOffset::east_opt(tz_offset_min * 60)
                .unwrap_or_else(|| FixedOffset::east_opt(7 * 3600).unwrap());
            let today = Utc::now().with_timezone(&offset).date_naive();

            let _ = sqlx::query(
                r#"
                INSERT INTO daily_savings (gateway_id, day, pv_kwh, tariff_per_kwh, savings_amount, updated_at)
                VALUES ($1, $2, $3, $4, $5, NOW())
                ON CONFLICT (gateway_id, day)
                DO UPDATE SET
                    pv_kwh = GREATEST(daily_savings.pv_kwh, EXCLUDED.pv_kwh),
                    tariff_per_kwh = EXCLUDED.tariff_per_kwh,
                    savings_amount = GREATEST(daily_savings.pv_kwh, EXCLUDED.pv_kwh) * EXCLUDED.tariff_per_kwh,
                    updated_at = NOW()
                "#,
            )
            .bind(gateway_id)
            .bind(today)
            .bind(pv_kwh)
            .bind(tariff_per_kwh)
            .bind(savings)
            .execute(&state.db)
            .await;

            state
                .alerts
                .evaluate_telemetry(
                    &state.db,
                    &state.cfg,
                    user_id,
                    gateway_id,
                    &gw_name,
                    tz_offset_min,
                    live,
                )
                .await;
        }
    }

    // 7. Tandai perintah timeout & ambil perintah menunggu untuk dikirim ke ESP32
    let timeout_secs = state.cfg.cmd_timeout_s;
    let _ = sqlx::query(
        r#"
        UPDATE commands
        SET status = 'timeout', detail = 'Timeout'
        WHERE gateway_id = $1 AND status = 'dikirim'
          AND sent_at < NOW() - ($2 || ' seconds')::INTERVAL
        "#,
    )
    .bind(gateway_id)
    .bind(timeout_secs.to_string())
    .execute(&state.db)
    .await;

    let pending_rows = sqlx::query(
        r#"
        UPDATE commands
        SET status = 'dikirim', sent_at = NOW()
        WHERE id IN (
            SELECT id FROM commands
            WHERE gateway_id = $1 AND status = 'menunggu'
            ORDER BY id ASC
            LIMIT 5
        )
        RETURNING id, reg, value
        "#,
    )
    .bind(gateway_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let out_cmds = pending_rows
        .into_iter()
        .map(|r| OutCommand {
            id: r.get("id"),
            reg: r.get("reg"),
            value: r.get("value"),
        })
        .collect();

    let poll_ms: u64 = if max_req_per_min > 0 {
        ((60_000 / max_req_per_min as u64) + 500).max(3000)
    } else {
        60_000
    };

    Ok(Json(IngestResponse {
        commands: out_cmds,
        poll: mapping.poll,
        poll_ms,
    }))
}
