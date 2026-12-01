use crate::config::AppConfig;
use chrono::{FixedOffset, Timelike, Utc};
use dashmap::DashMap;
use reqwest::{redirect::Policy, Client};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgPool, Row};
use std::net::IpAddr;
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
pub struct AlertConfigDto {
    pub telegram_chat_id: String,
    pub webhook_url: String,
    pub soc_low_threshold: i32,
    pub temp_high_threshold: f64,
    pub bat_v_low_threshold: f64,
    pub cooldown_min: i32,
    pub quiet_start_hour: i32,
    pub quiet_end_hour: i32,
    pub enabled: bool,
}

impl Default for AlertConfigDto {
    fn default() -> Self {
        Self {
            telegram_chat_id: String::new(),
            webhook_url: String::new(),
            soc_low_threshold: 20,
            temp_high_threshold: 60.0,
            bat_v_low_threshold: 46.0,
            cooldown_min: 15,
            quiet_start_hour: 22,
            quiet_end_hour: 6,
            enabled: true,
        }
    }
}

pub struct AlertEngine {
    http: Client,
    cooldowns: DashMap<(Uuid, String), Instant>,
}

impl Default for AlertEngine {
    fn default() -> Self {
        Self {
            http: Client::builder()
                .timeout(Duration::from_secs(5))
                .redirect(Policy::none())
                .build()
                .unwrap_or_else(|_| Client::new()),
            cooldowns: DashMap::new(),
        }
    }
}

pub fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xC0) == 64) // CGNAT 100.64.0.0/10
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_multicast()
                || v6.is_unspecified()
                || ((v6.segments()[0] & 0xfe00) == 0xfc00) // ULA fc00::/7
                || ((v6.segments()[0] & 0xffc0) == 0xfe80) // Link-local fe80::/10
        }
    }
}

pub async fn validate_webhook_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let rest = trimmed
        .strip_prefix("https://")
        .ok_or_else(|| "Webhook URL wajib menggunakan https://".to_string())?;
    let host_port = rest.split('/').next().unwrap_or("");
    let host_port = host_port.split('?').next().unwrap_or("");
    if host_port.is_empty() || host_port.contains('@') {
        return Err("Host webhook tidak valid".to_string());
    }
    let (host, port) = if let Some((h, p)) = host_port.rsplit_once(':') {
        let port_num: u16 = p.parse().map_err(|_| "Port webhook tidak valid".to_string())?;
        (h, port_num)
    } else {
        (host_port, 443)
    };
    if host.eq_ignore_ascii_case("localhost") {
        return Err("Host localhost dilarang untuk webhook".to_string());
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_forbidden_ip(ip) {
            return Err("IP privat/lokal dilarang untuk webhook".to_string());
        }
        return Ok(());
    }
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| "Gagal resolve DNS host webhook".to_string())?;
    let mut count = 0;
    for addr in addrs {
        count += 1;
        if is_forbidden_ip(addr.ip()) {
            return Err("Domain webhook mengarah ke IP privat/lokal".to_string());
        }
    }
    if count == 0 {
        return Err("DNS host webhook tidak ditemukan".to_string());
    }
    Ok(())
}

impl AlertEngine {
    pub async fn evaluate_telemetry(
        &self,
        db: &PgPool,
        cfg: &AppConfig,
        user_id: Uuid,
        gateway_id: Uuid,
        gw_name: &str,
        tz_offset_min: i32,
        live: &Value,
    ) {
        let ac = load_alert_config(db, user_id).await;
        // Selalu resolve offline jika baru menerima ingest
        self.resolve_if_active(db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min, "offline", "Gateway kembali online.")
            .await;

        let fault = live.get("fault").and_then(|v| v.as_i64()).unwrap_or(0);
        if fault > 0 {
            self.trigger(
                db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                "fault", "critical", &format!("[{gw_name}] Inverter FAULT kode {fault}"),
            ).await;
        } else {
            self.resolve_if_active(
                db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                "fault", &format!("[{gw_name}] Fault inverter sudah normal kembali."),
            ).await;
        }

        if let Some(soc) = live.get("soc").and_then(|v| v.as_f64()) {
            if soc > 0.0 && soc < ac.soc_low_threshold as f64 {
                self.trigger(
                    db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                    "soc_low", "warning", &format!("[{gw_name}] SOC baterai rendah: {soc:.0}%"),
                ).await;
            } else if soc >= (ac.soc_low_threshold + 5) as f64 {
                self.resolve_if_active(
                    db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                    "soc_low", &format!("[{gw_name}] SOC baterai pulih ({soc:.0}%)."),
                ).await;
            }
        }

        if let Some(temp) = live.get("inv_temp").and_then(|v| v.as_f64()) {
            if temp >= ac.temp_high_threshold {
                self.trigger(
                    db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                    "temp_high", "critical", &format!("[{gw_name}] Suhu inverter tinggi: {temp:.1}°C"),
                ).await;
            } else if temp <= ac.temp_high_threshold - 5.0 {
                self.resolve_if_active(
                    db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                    "temp_high", &format!("[{gw_name}] Suhu inverter kembali normal ({temp:.1}°C)."),
                ).await;
            }
        }

        if let Some(bat_v) = live.get("bat_v").and_then(|v| v.as_f64()) {
            if bat_v > 10.0 && bat_v <= ac.bat_v_low_threshold {
                self.trigger(
                    db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                    "bat_v_low", "critical", &format!("[{gw_name}] Voltase baterai drop: {bat_v:.2}V"),
                ).await;
            } else if bat_v >= ac.bat_v_low_threshold + 1.5 {
                self.resolve_if_active(
                    db, cfg, &ac, user_id, gateway_id, gw_name, tz_offset_min,
                    "bat_v_low", &format!("[{gw_name}] Voltase baterai kembali normal ({bat_v:.2}V)."),
                ).await;
            }
        }
    }

    pub async fn check_offline_gateways(&self, db: &PgPool, cfg: &AppConfig) {
        // Satu query JOIN (tanpa N+1) & hanya ambil yang belum punya alert offline aktif
        let rows = sqlx::query(
            r#"
            SELECT g.id, g.user_id, g.name, u.tz_offset_min,
                   COALESCE(ac.telegram_chat_id, '') AS tg_chat,
                   COALESCE(ac.webhook_url, '') AS wh_url,
                   COALESCE(ac.soc_low_threshold, 20) AS soc_low,
                   COALESCE(ac.temp_high_threshold, 60.0) AS temp_high,
                   COALESCE(ac.bat_v_low_threshold, 46.0) AS bat_v_low,
                   COALESCE(ac.cooldown_min, 15) AS cooldown_min,
                   COALESCE(ac.quiet_start_hour, 22) AS qs_h,
                   COALESCE(ac.quiet_end_hour, 6) AS qe_h,
                   COALESCE(ac.enabled, TRUE) AS ac_enabled
            FROM gateways g
            JOIN users u ON u.id = g.user_id
            LEFT JOIN alert_configs ac ON ac.user_id = g.user_id
            WHERE g.drop_mode = FALSE
              AND g.last_seen IS NOT NULL
              AND g.last_seen < NOW() - ($1 || ' seconds')::INTERVAL
              AND NOT EXISTS (
                  SELECT 1 FROM alert_events ae
                  WHERE ae.gateway_id = g.id AND ae.alert_type = 'offline' AND ae.is_active = TRUE
              )
            "#,
        )
        .bind((cfg.offline_after_s * 2).to_string())
        .fetch_all(db)
        .await
        .unwrap_or_default();

        for r in rows {
            let gw_id: Uuid = r.get("id");
            let user_id: Uuid = r.get("user_id");
            let gw_name: String = r.get("name");
            let tz: i32 = r.get("tz_offset_min");
            let ac = AlertConfigDto {
                telegram_chat_id: r.get("tg_chat"),
                webhook_url: r.get("wh_url"),
                soc_low_threshold: r.get("soc_low"),
                temp_high_threshold: r.get("temp_high"),
                bat_v_low_threshold: r.get("bat_v_low"),
                cooldown_min: r.get("cooldown_min"),
                quiet_start_hour: r.get("qs_h"),
                quiet_end_hour: r.get("qe_h"),
                enabled: r.get("ac_enabled"),
            };
            self.trigger(
                db, cfg, &ac, user_id, gw_id, &gw_name, tz,
                "offline", "warning", &format!("[{gw_name}] Gateway offline (tidak ada data masuk)."),
            ).await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn trigger(
        &self,
        db: &PgPool,
        cfg: &AppConfig,
        ac: &AlertConfigDto,
        user_id: Uuid,
        gateway_id: Uuid,
        _gw_name: &str,
        tz_offset_min: i32,
        alert_type: &str,
        severity: &str,
        message: &str,
    ) {
        let already = sqlx::query(
            "SELECT 1 FROM alert_events WHERE gateway_id = $1 AND alert_type = $2 AND is_active = TRUE LIMIT 1",
        )
        .bind(gateway_id)
        .bind(alert_type)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .is_some();

        if !already {
            let _ = sqlx::query(
                "INSERT INTO alert_events (gateway_id, user_id, alert_type, severity, message, is_active) VALUES ($1,$2,$3,$4,$5,TRUE)",
            )
            .bind(gateway_id)
            .bind(user_id)
            .bind(alert_type)
            .bind(severity)
            .bind(message)
            .execute(db)
            .await;
        }

        if !ac.enabled {
            return;
        }
        if is_quiet_hours(tz_offset_min, ac.quiet_start_hour, ac.quiet_end_hour) && severity != "critical" {
            return;
        }

        let key = (gateway_id, alert_type.to_string());
        if let Some(last) = self.cooldowns.get(&key) {
            if last.elapsed() < Duration::from_secs((ac.cooldown_min.max(1) as u64) * 60) {
                return;
            }
        }
        self.cooldowns.insert(key, Instant::now());
        self.dispatch(cfg, ac, alert_type, severity, message).await;
    }

    #[allow(clippy::too_many_arguments)]
    async fn resolve_if_active(
        &self,
        db: &PgPool,
        cfg: &AppConfig,
        ac: &AlertConfigDto,
        user_id: Uuid,
        gateway_id: Uuid,
        _gw_name: &str,
        _tz_offset_min: i32,
        alert_type: &str,
        recovery_msg: &str,
    ) {
        let res = sqlx::query(
            "UPDATE alert_events SET is_active = FALSE, resolved_at = NOW() WHERE gateway_id = $1 AND alert_type = $2 AND is_active = TRUE RETURNING id",
        )
        .bind(gateway_id)
        .bind(alert_type)
        .fetch_optional(db)
        .await
        .ok()
        .flatten();

        if res.is_some() {
            let _ = sqlx::query(
                "INSERT INTO alert_events (gateway_id, user_id, alert_type, severity, message, is_active, resolved_at) VALUES ($1,$2,$3,'resolved',$4,FALSE,NOW())",
            )
            .bind(gateway_id)
            .bind(user_id)
            .bind(alert_type)
            .bind(recovery_msg)
            .execute(db)
            .await;

            self.cooldowns.remove(&(gateway_id, alert_type.to_string()));
            if ac.enabled {
                self.dispatch(cfg, ac, alert_type, "resolved", recovery_msg).await;
            }
        }
    }

    async fn dispatch(
        &self,
        cfg: &AppConfig,
        ac: &AlertConfigDto,
        alert_type: &str,
        severity: &str,
        message: &str,
    ) {
        // Jangan fallback ke TELEGRAM_CHAT_ID admin agar alert tenant tidak bocor ke operator
        let chat_id = ac.telegram_chat_id.trim();
        if !cfg.telegram_token.trim().is_empty() && !chat_id.is_empty() {
            let url = format!("https://api.telegram.org/bot{}/sendMessage", cfg.telegram_token.trim());
            let _ = self
                .http
                .post(&url)
                .form(&[("chat_id", chat_id), ("text", message)])
                .send()
                .await;
        }

        let wh = ac.webhook_url.trim();
        if !wh.is_empty() && validate_webhook_url(wh).await.is_ok() {
            let _ = self
                .http
                .post(wh)
                .json(&serde_json::json!({
                    "alert_type": alert_type,
                    "severity": severity,
                    "message": message,
                    "ts": Utc::now().timestamp()
                }))
                .send()
                .await;
        }
    }
}

pub async fn load_alert_config(db: &PgPool, user_id: Uuid) -> AlertConfigDto {
    let row = sqlx::query(
        r#"
        SELECT telegram_chat_id, webhook_url, soc_low_threshold, temp_high_threshold,
               bat_v_low_threshold, cooldown_min, quiet_start_hour, quiet_end_hour, enabled
        FROM alert_configs WHERE user_id = $1
        "#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();

    match row {
        Some(r) => AlertConfigDto {
            telegram_chat_id: r.get("telegram_chat_id"),
            webhook_url: r.get("webhook_url"),
            soc_low_threshold: r.get("soc_low_threshold"),
            temp_high_threshold: r.get("temp_high_threshold"),
            bat_v_low_threshold: r.get("bat_v_low_threshold"),
            cooldown_min: r.get("cooldown_min"),
            quiet_start_hour: r.get("quiet_start_hour"),
            quiet_end_hour: r.get("quiet_end_hour"),
            enabled: r.get("enabled"),
        },
        None => AlertConfigDto::default(),
    }
}

fn is_quiet_hours(tz_offset_min: i32, start_h: i32, end_h: i32) -> bool {
    if start_h == end_h {
        return false;
    }
    let offset = FixedOffset::east_opt(tz_offset_min * 60)
        .unwrap_or_else(|| FixedOffset::east_opt(7 * 3600).unwrap());
    let h = Utc::now().with_timezone(&offset).hour() as i32;
    if start_h < end_h {
        h >= start_h && h < end_h
    } else {
        h >= start_h || h < end_h
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn is_forbidden_ip_blocks_private_and_loopback() {
        assert!(is_forbidden_ip(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))));
        assert!(is_forbidden_ip(IpAddr::V4(Ipv4Addr::new(10, 10, 66, 10))));
        assert!(is_forbidden_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1))));
        assert!(is_forbidden_ip(IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254))));
        assert!(is_forbidden_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert!(!is_forbidden_ip(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))));
    }
}
