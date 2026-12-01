use reqwest::Client;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone)]
pub struct InfluxClient {
    http: Client,
    url: String,
    org: String,
    bucket: String,
    token: String,
}

#[derive(Clone, Serialize, Default)]
pub struct HistoryPoint {
    pub ts: i64,
    pub pv_w: f64,
    pub load_w: f64,
    pub bat_v: f64,
    pub soc: f64,
    pub bat_w: f64,
    pub grid_v: f64,
    pub inv_temp: f64,
}

impl InfluxClient {
    pub fn new(url: String, org: String, bucket: String, token: String) -> Self {
        Self {
            http: Client::new(),
            url: url.trim_end_matches('/').to_string(),
            org,
            bucket,
            token,
        }
    }

    pub async fn write_telemetry(
        &self,
        user_id: Uuid,
        gateway_id: Uuid,
        device_id: &str,
        live: &Value,
        ts_sec: i64,
    ) -> Result<(), String> {
        let pv1 = live.get("pv1_w").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let pv2 = live.get("pv2_w").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let pv_w = pv1 + pv2;
        let load_w = live.get("out_w").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let bat_v = live.get("bat_v").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let soc = live.get("soc").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let bat_w = live.get("bat_w").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let grid_v = live.get("grid_v").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let inv_temp = live.get("inv_temp").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let epv1_today = live.get("epv1_today").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let epv2_today = live.get("epv2_today").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let fault = live.get("fault").and_then(|v| v.as_i64()).unwrap_or(0);

        let safe_dev = device_id.replace(' ', "\\ ").replace(',', "\\,");
        let line = format!(
            "inverter_telemetry,user_id={user_id},gateway_id={gateway_id},device_id={safe_dev} \
            pv1_w={pv1},pv2_w={pv2},pv_w={pv_w},load_w={load_w},bat_v={bat_v},soc={soc},\
            bat_w={bat_w},grid_v={grid_v},inv_temp={inv_temp},epv1_today={epv1_today},\
            epv2_today={epv2_today},fault={fault}i {ts_sec}"
        );

        let endpoint = format!(
            "{}/api/v2/write?org={}&bucket={}&precision=s",
            self.url, self.org, self.bucket
        );
        let resp = self
            .http
            .post(&endpoint)
            .header("Authorization", format!("Token {}", self.token))
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(line)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("InfluxDB write {status}: {body}"));
        }
        Ok(())
    }

    pub async fn query_history(
        &self,
        gateway_id: Uuid,
        minutes: i64,
    ) -> Result<Vec<HistoryPoint>, String> {
        let every = if minutes <= 120 {
            "15s"
        } else if minutes <= 720 {
            "1m"
        } else if minutes <= 1440 {
            "5m"
        } else if minutes <= 10080 {
            "30m"
        } else if minutes <= 43200 {
            "2h"
        } else {
            "1d"
        };

        let flux = format!(
            r#"from(bucket: "{bucket}")
  |> range(start: -{minutes}m)
  |> filter(fn: (r) => r._measurement == "inverter_telemetry" and r.gateway_id == "{gateway_id}")
  |> filter(fn: (r) => r._field == "pv_w" or r._field == "load_w" or r._field == "bat_v" or r._field == "soc" or r._field == "bat_w" or r._field == "grid_v" or r._field == "inv_temp")
  |> aggregateWindow(every: {every}, fn: mean, createEmpty: false)"#,
            bucket = self.bucket
        );

        let endpoint = format!("{}/api/v2/query?org={}", self.url, self.org);
        let resp = self
            .http
            .post(&endpoint)
            .header("Authorization", format!("Token {}", self.token))
            .header("Content-Type", "application/vnd.flux")
            .header("Accept", "application/csv")
            .body(flux)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("InfluxDB query {status}: {body}"));
        }

        let csv_text = resp.text().await.map_err(|e| e.to_string())?;
        Ok(parse_flux_csv(&csv_text, true))
    }

    pub async fn query_raw(
        &self,
        gateway_id: Uuid,
        minutes: i64,
    ) -> Result<Vec<HistoryPoint>, String> {
        let flux = format!(
            r#"from(bucket: "{bucket}")
  |> range(start: -{minutes}m)
  |> filter(fn: (r) => r._measurement == "inverter_telemetry" and r.gateway_id == "{gateway_id}")
  |> filter(fn: (r) => r._field == "pv_w" or r._field == "load_w" or r._field == "bat_v" or r._field == "soc" or r._field == "bat_w" or r._field == "grid_v" or r._field == "inv_temp")"#,
            bucket = self.bucket
        );

        let endpoint = format!("{}/api/v2/query?org={}", self.url, self.org);
        let resp = self
            .http
            .post(&endpoint)
            .header("Authorization", format!("Token {}", self.token))
            .header("Content-Type", "application/vnd.flux")
            .header("Accept", "application/csv")
            .body(flux)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("InfluxDB raw query {status}: {body}"));
        }

        let csv_text = resp.text().await.map_err(|e| e.to_string())?;
        Ok(parse_flux_csv(&csv_text, false))
    }

    pub async fn delete_user_data(&self, user_id: Uuid) -> Result<(), String> {
        let endpoint = format!(
            "{}/api/v2/delete?org={}&bucket={}",
            self.url, self.org, self.bucket
        );
        let body = serde_json::json!({
            "start": "1970-01-01T00:00:00Z",
            "stop": "2100-01-01T00:00:00Z",
            "predicate": format!("user_id=\"{user_id}\"")
        });
        let resp = self
            .http
            .post(&endpoint)
            .header("Authorization", format!("Token {}", self.token))
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            let status = resp.status();
            let txt = resp.text().await.unwrap_or_default();
            return Err(format!("InfluxDB delete {status}: {txt}"));
        }
        Ok(())
    }
}

fn parse_flux_csv(csv_text: &str, downsample: bool) -> Vec<HistoryPoint> {
    let mut map: BTreeMap<i64, HistoryPoint> = BTreeMap::new();
    let mut header_idx: Option<(usize, usize, usize)> = None;

    for line in csv_text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = line.split(',').collect();
        if cols.contains(&"_time") && cols.contains(&"_field") && cols.contains(&"_value") {
            let t_i = cols.iter().position(|&c| c == "_time").unwrap();
            let f_i = cols.iter().position(|&c| c == "_field").unwrap();
            let v_i = cols.iter().position(|&c| c == "_value").unwrap();
            header_idx = Some((t_i, f_i, v_i));
            continue;
        }
        let Some((t_i, f_i, v_i)) = header_idx else {
            continue;
        };
        if cols.len() <= t_i.max(f_i).max(v_i) {
            continue;
        }
        let Ok(dt) = chrono::DateTime::parse_from_rfc3339(cols[t_i]) else {
            continue;
        };
        let ts = dt.timestamp();
        let Ok(val) = cols[v_i].parse::<f64>() else {
            continue;
        };
        let pt = map.entry(ts).or_insert_with(|| HistoryPoint {
            ts,
            ..Default::default()
        });
        match cols[f_i] {
            "pv_w" => pt.pv_w = (val * 10.0).round() / 10.0,
            "load_w" => pt.load_w = (val * 10.0).round() / 10.0,
            "bat_v" => pt.bat_v = (val * 100.0).round() / 100.0,
            "soc" => pt.soc = val.round(),
            "bat_w" => pt.bat_w = (val * 10.0).round() / 10.0,
            "grid_v" => pt.grid_v = (val * 10.0).round() / 10.0,
            "inv_temp" => pt.inv_temp = (val * 10.0).round() / 10.0,
            _ => {}
        }
    }

    let pts: Vec<HistoryPoint> = map.into_values().collect();
    if downsample && pts.len() > 600 {
        let step = pts.len() / 600;
        pts.into_iter().step_by(step.max(1)).collect()
    } else {
        pts
    }
}
