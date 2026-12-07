// POST /api/ingest — jantung sistem. Port dari src/app/api/ingest/route.ts v1
// dengan perbaikan temuan:
//   P0-1 : presisi penuh — tidak ada pembulatan di jalur simpan (hanya saat tampil)
//   P0-6 : holding_raw di-decode → DeviceSettings.values = NILAI AKTUAL inverter
//          (desired dipisah); ack_fail mengembalikan desired.
//   P1-2 : device_ts dari firmware (valid ±24 jam) → data buffer offline salah waktu
//   P1-3 : payload_id + unique(device_id, ts) ON CONFLICT DO NOTHING → idempoten
//   P1-4 : agregasi harian ATOMIK via upsert tambah (tanpa read-modify-write);
//          agregasi per jam ditangani continuous aggregate TimescaleDB
//   P1-5 : soc rata-rata per jam dihitung SQL avg() (bukan EMA)
//   P1-7 : ambang alert per device (alert_config) + global
//   P1-8 : warning & over_load kini memicu alert
//   P1-15: server mengirim min/max register dalam antrean command
use crate::auth::{now_ms, AuditEntry};
use crate::contract::{decode_registers, derive_reading, parse_decoder, parse_writable};
use crate::error::ApiError;
use crate::notify;
use crate::state::AppState;
use crate::util::{fin, gen_id, iso, jakarta_date, js_round};
use chrono::{DateTime, Duration, Utc};
use serde_json::Value;
use sqlx::Row;
use std::collections::HashMap;

pub struct IngestOutcome {
    pub status: u16,
    pub body: Value,
}

fn outcome(status: u16, body: Value) -> IngestOutcome {
    IngestOutcome { status, body }
}

fn v_f64(b: &Value, key: &str, default: f64) -> f64 {
    b.get(key).and_then(|v| v.as_f64()).filter(|v| v.is_finite()).unwrap_or(default)
}

fn v_arr_i64(b: &Value, key: &str) -> Option<Vec<i64>> {
    b.get(key).and_then(|v| v.as_array()).map(|a| {
        a.iter()
            .map(|x| {
                let f = x.as_f64().unwrap_or(0.0);
                if f.is_finite() {
                    f as i64
                } else {
                    0
                }
            })
            .collect()
    })
}

#[derive(Debug, Default, Clone)]
pub struct AlertCfg {
    pub low_soc: f64,
    pub high_temp: f64,
    pub overload_w: Option<f64>,
}

impl AlertCfg {
    pub fn from_json(v: Option<&Value>) -> Self {
        let get = |k: &str| v.and_then(|j| j.get(k)).and_then(|x| x.as_f64());
        AlertCfg {
            low_soc: get("low_soc_pct").unwrap_or(20.0),
            high_temp: get("high_temp_c").unwrap_or(50.0),
            overload_w: get("overload_w"),
        }
    }
}

async fn resolve_alert_cfg(state: &AppState, device_alert: Option<&Value>) -> AlertCfg {
    if let Some(v) = device_alert.filter(|v| v.is_object() && !v.as_object().unwrap().is_empty()) {
        return AlertCfg::from_json(Some(v));
    }
    let global: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'alert_thresholds'")
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    AlertCfg::from_json(global.as_deref().and_then(|s| serde_json::from_str(s).ok()).as_ref())
}

/// Cek dedup alert: ada alert tipe sama dalam `hours` terakhir?
async fn alert_recent(state: &AppState, device_id: &str, atype: &str, hours: i64) -> bool {
    let n: Option<i64> = sqlx::query_scalar(
        "SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = $2 AND ts >= now() - ($3 || ' hours')::interval",
    )
    .bind(device_id)
    .bind(atype)
    .bind(hours.to_string())
    .fetch_one(&state.pool)
    .await
    .ok();
    n.unwrap_or(0) > 0
}

async fn raise_alert(
    state: &AppState,
    device_id: &str,
    device_name: &str,
    atype: &str,
    severity: &str,
    message: &str,
    dedup_hours: i64,
    notify_ev: Option<&str>,
) {
    if alert_recent(state, device_id, atype, dedup_hours).await {
        return;
    }
    let delivered = match notify_ev {
        Some(ev) => notify::notify_device_event(state, device_id, ev, message).await.delivered,
        None => false,
    };
    let _ = sqlx::query(
        "INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(gen_id())
    .bind(device_id)
    .bind(atype)
    .bind(severity)
    .bind(message)
    .bind(delivered)
    .execute(&state.pool)
    .await;
    let _ = device_name; // label dipakai notifier via lookup device
}

pub async fn process_ingest(state: &AppState, token: &str, body: &Value) -> IngestOutcome {
    // ---------- 1. auth token ----------
    if token.is_empty() {
        return outcome(401, serde_json::json!({ "error": "missing_token" }));
    }

    // ---------- rate limit 120/menit per token ----------
    {
        let now = now_ms();
        let win = (now / 60_000) as u64;
        let mut map = state.ingest_rl.lock().unwrap();
        let e = map.entry(token.to_string()).or_insert((0u32, win));
        if e.1 != win {
            *e = (0u32, win);
        }
        e.0 += 1;
        if e.0 > state.cfg.ingest_rate_per_min {
            return outcome(429, serde_json::json!({ "error": "rate_limited" }));
        }
    }

    let token_hash = crate::crypto::sha256_hex(token);
    let device = sqlx::query(
        "SELECT d.id, d.name, d.profile_key, d.loc_key, d.alert_config, d.trial_started_at, \
                s.status AS sub_status, s.expires_at \
         FROM devices d LEFT JOIN subscriptions s ON s.device_id = d.id \
         WHERE d.token_hash = $1",
    )
    .bind(&token_hash)
    .fetch_optional(&state.pool)
    .await;

    let device = match device {
        Ok(Some(r)) => r,
        Ok(None) => return outcome(401, serde_json::json!({ "error": "invalid_token" })),
        Err(e) => return outcome(500, serde_json::json!({ "error": "internal", "detail": e.to_string() })),
    };

    let device_id: String = device.get("id");
    let device_name: String = device.get("name");
    let profile_key: String = device.get("profile_key");
    let loc_key: Option<String> = device.get("loc_key");
    let alert_config: Option<Value> = device
        .get::<Option<serde_json::Value>, _>("alert_config");
    let sub_status: Option<String> = device.get("sub_status");
    let expires_at: Option<DateTime<Utc>> = device.get("expires_at");
    let trial_started: Option<DateTime<Utc>> = device.get("trial_started_at");

    // ---------- 2. gate langganan (F-6) ----------
    let mut sub_ok = matches!(sub_status.as_deref(), Some("active"))
        && matches!(&expires_at, Some(e) if *e > Utc::now());

    // Trial 14 hari (Fase 0): hanya device tanpa subscription yang belum pernah
    // trial. Trial baru dicatat setelah payload berhasil didecode (lihat step 4),
    // sehingga percobaan ingest yang tidak valid tidak menghabiskan masa trial.
    let trial_eligible = !sub_ok && sub_status.is_none() && trial_started.is_none();

    // Bisa saja admin mengaktifkan langganan tepat saat ingest berjalan.
    if !sub_ok {
        if let Ok(Some((st, exp))) = sqlx::query_as::<_, (String, DateTime<Utc>)>(
            "SELECT status, expires_at FROM subscriptions WHERE device_id = $1",
        )
        .bind(&device_id)
        .fetch_optional(&state.pool)
        .await
        {
            sub_ok = st == "active" && exp > Utc::now();
        }
    }

    if !sub_ok && !trial_eligible {
        return outcome(
            402,
            serde_json::json!({
                "error": "subscription_expired",
                "message": "HTTP 402 — perpanjang langganan untuk melanjutkan ingest. Gateway memasuki mode buffer offline."
            }),
        );
    }

    // ---------- 3. payload_id idempotensi (P1-3) ----------
    let payload_id = body.get("payload_id").and_then(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(pid) = &payload_id {
        let inserted = sqlx::query(
            "INSERT INTO ingest_dedupe (device_id, payload_id, ts) VALUES ($1,$2,now()) ON CONFLICT DO NOTHING",
        )
        .bind(&device_id)
        .bind(pid)
        .execute(&state.pool)
        .await
        .map(|r| r.rows_affected())
        .unwrap_or(0);
        if inserted == 0 {
            // payload sudah pernah diproses — jangan eksekusi ulang command
            return outcome(
                200,
                serde_json::json!({
                    "ok": true, "readingId": Value::Null, "duplicate": true,
                    "ts": iso(Utc::now()), "bufferedMode": true, "commands": []
                }),
            );
        }
    }

    // ---------- 4. decode ----------
    let profile: Option<(String, String)> = sqlx::query_as(
        "SELECT decoder_json, writable_json FROM profiles WHERE key = $1",
    )
    .bind(&profile_key)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    let (decoder_json, writable_json) = profile.unwrap_or_else(|| ("{}".into(), "[]".into()));

    let interval_sec = v_f64(body, "interval_sec", 300.0).clamp(1.0, 3600.0);
    let kw = interval_sec / 3600.0;

    let input_raw = v_arr_i64(body, "input_raw");
    let holding_raw = v_arr_i64(body, "holding_raw");

    let r = if let Some(ir) = &input_raw {
        let dec = parse_decoder(&decoder_json);
        let decoded = decode_registers(&dec, ir, holding_raw.as_deref());
        let mut rr = derive_reading(&decoded.fields);
        if body.get("ok").and_then(|v| v.as_bool()) == Some(false) && rr.fault == 0 {
            rr.fault = 1;
        }
        (rr, Some(decoded.holding))
    } else {
        // mode legacy {pvW, loadW, ...} — kompatibilitas transisi (R-05)
        let num = |k: &str, d: f64| v_f64(body, k, d);
        let rr = crate::contract::DerivedReading {
            pv_w: num("pvW", 0.0),
            load_w: num("loadW", 0.0),
            batt_w: num("battW", 0.0),
            soc: num("soc", 50.0).clamp(0.0, 100.0),
            grid_w: num("gridW", 0.0),
            temp_c: num("tempC", 28.0),
            fault: js_round(num("fault", 0.0)).max(0.0) as i64,
            warning: 0,
            bat_v: num("batV", 0.0),
            grid_v: num("gridV", 0.0),
        };
        (rr, None)
    };
    let (r, _holding_map) = r;

    // ---------- 4b. mulai trial (Fase 0) ----------
    // Payload sudah valid; amankan klaim trial secara atomik. Hanya satu request
    // yang bisa memulai trial untuk satu device (once per device).
    if trial_eligible && !sub_ok {
        let trial_days: i64 = sqlx::query_scalar(
            "SELECT days::bigint FROM plans WHERE key = 'trial' AND active = true",
        )
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .unwrap_or(14)
        .max(1);

        match state.pool.begin().await {
            Ok(mut tx) => {
                let claimed: Result<Option<String>, sqlx::Error> = sqlx::query_scalar(
                    "UPDATE devices SET trial_started_at = now() \
                     WHERE id = $1 AND trial_started_at IS NULL RETURNING id",
                )
                .bind(&device_id)
                .fetch_optional(&mut *tx)
                .await;

                match claimed {
                    Ok(Some(_)) => {
                        let inserted = sqlx::query(
                            "INSERT INTO subscriptions \
                               (id, device_id, plan, status, starts_at, expires_at, price_rp, updated_at) \
                             VALUES ($1,$2,'trial','active',now(), \
                                     now() + ($3::int * INTERVAL '1 day'), 0, now()) \
                             ON CONFLICT (device_id) DO NOTHING",
                        )
                        .bind(gen_id())
                        .bind(&device_id)
                        .bind(trial_days as i32)
                        .execute(&mut *tx)
                        .await;

                        if let Err(e) = inserted {
                            let _ = tx.rollback().await;
                            tracing::error!("trial insert gagal untuk {device_id}: {e}");
                            return outcome(
                                500,
                                serde_json::json!({ "error": "internal", "detail": "trial_start_failed" }),
                            );
                        }

                        let _ = sqlx::query(
                            "INSERT INTO alerts (id, device_id, type, severity, message) \
                             VALUES ($1,$2,'trial_started','info',$3)",
                        )
                        .bind(gen_id())
                        .bind(&device_id)
                        .bind(format!(
                            "Masa trial {trial_days} hari dimulai. Aktifkan paket sebelum berakhir untuk melanjutkan ingest."
                        ))
                        .execute(&mut *tx)
                        .await;

                        if let Err(e) = tx.commit().await {
                            tracing::error!("trial commit gagal untuk {device_id}: {e}");
                            return outcome(
                                500,
                                serde_json::json!({ "error": "internal", "detail": "trial_start_failed" }),
                            );
                        }
                    }
                    Ok(None) => {
                        // Request lain sudah mengklaim trial; lanjutkan ingest.
                        let _ = tx.rollback().await;
                    }
                    Err(e) => {
                        let _ = tx.rollback().await;
                        tracing::error!("trial claim gagal untuk {device_id}: {e}");
                        return outcome(
                            500,
                            serde_json::json!({ "error": "internal", "detail": "trial_start_failed" }),
                        );
                    }
                }
            }
            Err(e) => {
                tracing::error!("trial tx gagal untuk {device_id}: {e}");
                return outcome(
                    500,
                    serde_json::json!({ "error": "internal", "detail": "trial_start_failed" }),
                );
            }
        }
    }

    // ---------- 5. waktu baca (P1-2) ----------
    let now = Utc::now();
    let now_ms_i = now.timestamp_millis();
    let mut ts = now;
    let mut ts_source = "server";
    if let Some(dts) = body.get("device_ts").and_then(|v| v.as_f64()) {
        let mut ms = dts;
        if ms > 1e12 {
            ms /= 1000.0; // dikirim dalam milidetik
        } else {
            ms *= 1000.0; // detik
        }
        let dev_ts = DateTime::<Utc>::from_timestamp_millis(ms as i64);
        if let Some(dev_ts) = dev_ts {
            let drift = (dev_ts.timestamp_millis() - now_ms_i).abs();
            if drift <= 24 * 3600 * 1000 {
                ts = dev_ts;
                ts_source = "device";
            }
        }
    }

    // ---------- 6. delta energi (presisi penuh, P0-1) ----------
    let delta = (
        fin(r.pv_w * kw),
        fin(r.load_w * kw),
        if r.batt_w < 0.0 { fin(-r.batt_w * kw) } else { 0.0 },
        if r.batt_w > 0.0 { fin(r.batt_w * kw) } else { 0.0 },
        if r.grid_w > 0.0 { fin(r.grid_w * kw) } else { 0.0 },
    ); // (pvWh, loadWh, battChargeWh, battDischargeWh, gridImportWh)

    // ---------- 7. simpan reading (idempoten per device+ts) ----------
    let reading_id = gen_id();
    let inserted = sqlx::query(
        "INSERT INTO readings \
         (id, device_id, ts, ts_source, pv_w, load_w, batt_w, soc, grid_w, grid_v, bat_v, temp_c, fault, warning, \
          pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, grid_import_wh) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) \
         ON CONFLICT (device_id, ts) DO NOTHING RETURNING id",
    )
    .bind(&reading_id)
    .bind(&device_id)
    .bind(ts)
    .bind(ts_source)
    .bind(fin(r.pv_w))
    .bind(fin(r.load_w))
    .bind(fin(r.batt_w))
    .bind(fin(r.soc))
    .bind(fin(r.grid_w))
    .bind(fin(r.grid_v))
    .bind(fin(r.bat_v))
    .bind(fin(r.temp_c))
    .bind(r.fault as i32)
    .bind(r.warning as i32)
    .bind(delta.0)
    .bind(delta.1)
    .bind(delta.2)
    .bind(delta.3)
    .bind(delta.4)
    .execute(&state.pool)
    .await
    .map(|res| res.rows_affected());

    let inserted = match inserted {
        Ok(n) => n,
        Err(e) => return outcome(500, serde_json::json!({ "error": "internal", "detail": e.to_string() })),
    };
    if inserted == 0 {
        // reading dengan (device, ts) identik sudah pernah masuk — idempoten (P1-3)
        return outcome(
            200,
            serde_json::json!({
                "ok": true, "readingId": Value::Null, "duplicate": true,
                "ts": iso(ts), "intervalSec": interval_sec, "bufferedMode": true, "commands": []
            }),
        );
    }

    // ---------- 8. status device online (hanya jika waktu baca segar) ----------
    if ts >= now - Duration::minutes(15) && ts <= now {
        let _ = sqlx::query("UPDATE devices SET status = 'online', last_seen_at = $2 WHERE id = $1")
            .bind(&device_id)
            .bind(ts)
            .execute(&state.pool)
            .await;
    }

    // ---------- 9. agregasi harian ATOMIK (P0-1 + P1-4) ----------
    let day = jakarta_date(ts);
    let _ = sqlx::query(
        "INSERT INTO daily_energy \
           (device_id, day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) \
         ON CONFLICT (device_id, day) DO UPDATE SET \
           pv_kwh = daily_energy.pv_kwh + EXCLUDED.pv_kwh, \
           load_kwh = daily_energy.load_kwh + EXCLUDED.load_kwh, \
           batt_charge_kwh = daily_energy.batt_charge_kwh + EXCLUDED.batt_charge_kwh, \
           batt_discharge_kwh = daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh, \
           grid_import_kwh = daily_energy.grid_import_kwh + EXCLUDED.grid_import_kwh, \
           hemat_kwh = GREATEST(0, \
             daily_energy.pv_kwh + EXCLUDED.pv_kwh \
             + daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh \
             - daily_energy.batt_charge_kwh - EXCLUDED.batt_charge_kwh), \
           updated_at = now()",
    )
    .bind(&device_id)
    .bind(day)
    .bind(delta.0 / 1000.0)
    .bind(delta.1 / 1000.0)
    .bind(delta.2 / 1000.0)
    .bind(delta.3 / 1000.0)
    .bind(delta.4 / 1000.0)
    .bind((delta.0 + delta.3 - delta.2).max(0.0) / 1000.0)
    .execute(&state.pool)
    .await;

    // ---------- 10. sinkron cuaca harian (P1-1) ----------
    if let Some(_lk) = &loc_key {
        let _ = sqlx::query(
            "UPDATE daily_energy de SET weather_condition = COALESCE(w.condition, '-'), cloud_pct = COALESCE(w.cloud_pct, 50) \
             FROM devices dv LEFT JOIN weather_days w ON w.loc_key = dv.loc_key AND w.day = to_char(de.day, 'YYYY-MM-DD') \
             WHERE de.device_id = $1 AND de.day = $2 AND de.device_id = dv.id",
        )
        .bind(&device_id)
        .bind(day)
        .execute(&state.pool)
        .await;
    }

    // ---------- 11. alert (P1-7 per device + P1-8 warning/overload) ----------
    let cfg = resolve_alert_cfg(state, alert_config.as_ref()).await;
    if r.soc < cfg.low_soc {
        let msg = format!("SOC {:.0}% — baterai hampir habis.", r.soc);
        raise_alert(state, &device_id, &device_name, "low_soc", "warning", &msg, 12, Some(notify::EV_LOW_SOC)).await;
    }
    if r.temp_c > cfg.high_temp {
        let msg = format!("Suhu inverter {:.1}°C — periksa ventilasi.", r.temp_c);
        raise_alert(state, &device_id, &device_name, "high_temp", "warning", &msg, 6, Some(notify::EV_HIGH_TEMP)).await;
    }
    if r.fault > 0 {
        let msg = format!("FAULT inverter — kode {}. Cek LCD inverter.", r.fault);
        raise_alert(state, &device_id, &device_name, "fault", "critical", &msg, 1, Some(notify::EV_FAULT)).await;
    }
    if r.warning > 0 {
        let msg = format!("Warning inverter — kode {}. Cek LCD inverter.", r.warning);
        raise_alert(state, &device_id, &device_name, "warning", "warning", &msg, 6, Some(notify::EV_WARNING)).await;
    }
    if let Some(ovw) = cfg.overload_w {
        if r.load_w > ovw {
            let msg = format!("Beban {:.0} W > ambang {:.0} W (over_load).", r.load_w, ovw);
            raise_alert(state, &device_id, &device_name, "over_load", "warning", &msg, 1, Some(notify::EV_OVER_LOAD)).await;
        }
    }

    // ---------- 12. hasil read-back command ----------
    if let Some(results) = body.get("cmd_results").and_then(|v| v.as_array()) {
        for cr in results {
            let Some(cid) = cr.get("id").and_then(|v| v.as_str()) else { continue };
            let cmd: Option<(String, i32, i32, String, Option<String>, Option<String>)> = sqlx::query_as(
                "SELECT device_id, reg, value, label, old_shown, key FROM commands WHERE id = $1",
            )
            .bind(cid)
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
            let Some((cmd_device, reg, value, label, old_shown, cmd_key)) = cmd else { continue };
            if cmd_device != device_id {
                continue;
            }
            let ok_result = cr.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            let readback = cr.get("readback").and_then(|v| v.as_f64());
            let error = cr.get("error").and_then(|v| v.as_str()).map(|s| s.to_string());
            let detail = if ok_result {
                format!("read-back: {}", readback.map(|v| v.to_string()).unwrap_or_else(|| value.to_string()))
            } else {
                format!("gagal: {} (read-back: {})", error.unwrap_or_else(|| "mismatch".into()), readback.map(|v| v.to_string()).unwrap_or_else(|| "-".into()))
            };
            let _ = sqlx::query(
                "UPDATE commands SET status = $2, result_at = $3, result_detail = $4 WHERE id = $1",
            )
            .bind(cid)
            .bind(if ok_result { "ack_ok" } else { "ack_fail" })
            .bind(Utc::now())
            .bind(&detail)
            .execute(&state.pool)
            .await;

            // P0-6: bila gagal, angkat keinginan dari `desired` (nilai UI kembali ke terlapor)
            if !ok_result {
                if let Some(k) = &cmd_key {
                    let _ = sqlx::query(
                        "UPDATE device_settings SET desired = (COALESCE(desired::jsonb,'{}'::jsonb) - $2)::text WHERE device_id = $1",
                    )
                    .bind(&device_id)
                    .bind(k)
                    .execute(&state.pool)
                    .await;
                }
            }

            crate::auth::audit(&state.pool, AuditEntry {
                device_id: Some(&device_id),
                user_id: None,
                actor: "device",
                action: "command_result",
                target: Some(&format!("{label} (reg {reg})")),
                old_val: old_shown,
                new_val: Some(value.to_string()),
                status: Some(if ok_result { "ok" } else { "fail" }),
                detail: Some(&detail),
            })
            .await;
        }
    }

    // ---------- 13. sinkron nilai AKTUAL dari holding_raw (P0-6) ----------
    // holding_raw[i] = isi register holding ke-i (firmware baca FC03 alamat 0..44),
    // sehingga nilai aktual register spec.reg = holding_raw[spec.reg].
    if let Some(hr) = &holding_raw {
        if !hr.is_empty() {
            let writable = parse_writable(&writable_json);
            let mut reported: HashMap<String, Value> = HashMap::new();
            for spec in &writable {
                if spec.reg >= 0 && (spec.reg as usize) < hr.len() {
                    let raw = hr[spec.reg as usize];
                    let v: Value = if let Some(opts) = &spec.options {
                        opts.get(raw as usize % opts.len()).cloned().map(Value::String).unwrap_or(Value::Null)
                    } else if spec.r#type.as_deref() == Some("bool") {
                        Value::Bool(raw == 1)
                    } else if spec.choices.is_some() {
                        // Pilihan eksplisit disimpan sebagai angka agar UI bisa
                        // mencocokkan label tanpa kehilangan nilai register.
                        Value::from(raw)
                    } else {
                        Value::from(fin(raw as f64 * spec.scale.unwrap_or(1.0)))
                    };
                    reported.insert(spec.id.clone(), v);
                }
            }
            if !reported.is_empty() {
                let js = serde_json::Value::Object(reported.into_iter().collect()).to_string();
                let _ = sqlx::query(
                    "INSERT INTO device_settings (device_id, values, synced_at) VALUES ($1,$2,now()) \
                     ON CONFLICT (device_id) DO UPDATE SET \
                       values = (COALESCE(device_settings.values::jsonb,'{}'::jsonb) || $2::jsonb)::text, \
                       synced_at = now()",
                )
                .bind(&device_id)
                .bind(&js)
                .execute(&state.pool)
                .await;
            }
        }
    }

    // ---------- 14. antrean write utk device (P1-15: kirim min/max) ----------
    let pending: Vec<(String, i32, i32)> = sqlx::query_as(
        "SELECT id, reg, value FROM commands WHERE device_id = $1 AND status = 'pending' ORDER BY created_at ASC LIMIT 5",
    )
    .bind(&device_id)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    if !pending.is_empty() {
        let ids: Vec<String> = pending.iter().map(|(id, _, _)| id.clone()).collect();
        let _ = sqlx::query("UPDATE commands SET status = 'sent', sent_at = $2 WHERE id = ANY($1)")
            .bind(&ids)
            .bind(Utc::now())
            .execute(&state.pool)
            .await;
    }

    let writable = parse_writable(&writable_json);
    let commands: Vec<Value> = pending
        .iter()
        .map(|(id, reg, value)| {
            let spec = writable.iter().find(|w| w.reg == *reg as i64);
            let mut o = serde_json::json!({ "id": id, "reg": reg, "value": value });
            if let Some(sp) = spec {
                let scale = sp.scale.unwrap_or(1.0);
                // Opsi/bool tidak punya min/max eksplisit di profil; gateway tetap
                // butuh rentang agar register diizinkan (P1-15). Turunkan dari tipe.
                let mut mn = sp.min;
                let mut mx = sp.max;
                if let Some(opts) = &sp.options {
                    mn = Some(0.0);
                    mx = Some(opts.len().saturating_sub(1) as f64);
                } else if sp.r#type.as_deref() == Some("bool") {
                    mn = Some(0.0);
                    mx = Some(1.0);
                } else if let Some(chs) = &sp.choices {
                    mn = chs.iter().map(|c| c.value as f64).reduce(f64::min);
                    mx = chs.iter().map(|c| c.value as f64).reduce(f64::max);
                }
                if let Some(mn) = mn {
                    o["min"] = Value::from(js_round(mn / scale) as i64);
                }
                if let Some(mx) = mx {
                    o["max"] = Value::from(js_round(mx / scale) as i64);
                }
            }
            o
        })
        .collect();

    outcome(
        200,
        serde_json::json!({
            "ok": true,
            "readingId": reading_id,
            "ts": iso(ts),
            "intervalSec": interval_sec,
            "bufferedMode": false,
            "commands": commands,
        }),
    )
}

/// Endpoint Axum: POST /api/ingest
pub async fn ingest_route(
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: axum::http::HeaderMap,
    body: String,
) -> Result<(axum::http::StatusCode, axum::Json<Value>), ApiError> {
    let token = headers
        .get("x-device-token")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let parsed: Value = serde_json::from_str(&body)
        .map_err(|_| ApiError::bad("invalid_body"))?;
    if !parsed.is_object() {
        return Err(ApiError::bad("invalid_body"));
    }
    let out = process_ingest(&state, &token, &parsed).await;
    let status =
        axum::http::StatusCode::from_u16(out.status).unwrap_or(axum::http::StatusCode::OK);
    Ok((status, axum::Json(out.body)))
}
