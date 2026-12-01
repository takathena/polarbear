use std::env;

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub admin_user: String,
    pub admin_pass: String,
    pub database_url: String,
    pub influx_url: String,
    pub influx_org: String,
    pub influx_bucket: String,
    pub influx_token: String,
    pub offline_after_s: i64,
    pub cmd_timeout_s: i64,
    pub login_max_req_per_min: usize,
    pub ingest_unknown_ip_max_per_min: usize,
    pub trust_proxy: bool,
    pub secure_cookies: bool,
    pub billing_webhook_secret: String,
    pub telegram_token: String,
    pub telegram_chat_id: String,
}

impl AppConfig {
    pub fn from_env() -> Self {
        Self {
            admin_user: env::var("ADMIN_USER").unwrap_or_else(|_| "admin".into()),
            admin_pass: env::var("ADMIN_PASS").unwrap_or_else(|_| "admin1234".into()),
            database_url: env::var("DATABASE_URL")
                .expect("DATABASE_URL harus diset"),
            influx_url: env::var("INFLUX_URL").unwrap_or_else(|_| "http://localhost:8086".into()),
            influx_org: env::var("INFLUX_ORG").unwrap_or_else(|_| "hyperbola".into()),
            influx_bucket: env::var("INFLUX_BUCKET").unwrap_or_else(|_| "telemetry".into()),
            influx_token: env::var("INFLUX_TOKEN").unwrap_or_default(),
            offline_after_s: env::var("OFFLINE_AFTER_S")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(15),
            cmd_timeout_s: env::var("CMD_TIMEOUT_S")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(40),
            login_max_req_per_min: env::var("LOGIN_MAX_REQ_PER_MIN")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(20),
            ingest_unknown_ip_max_per_min: env::var("INGEST_UNKNOWN_IP_MAX_PER_MIN")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(30),
            trust_proxy: env::var("TRUST_PROXY")
                .map(|v| matches!(v.to_lowercase().as_str(), "true" | "1" | "yes"))
                .unwrap_or(false),
            secure_cookies: env::var("SECURE_COOKIES")
                .map(|v| matches!(v.to_lowercase().as_str(), "true" | "1" | "yes"))
                .unwrap_or(false),
            billing_webhook_secret: env::var("BILLING_WEBHOOK_SECRET")
                .unwrap_or_else(|_| "dev_webhook_secret_change_me".into()),
            telegram_token: env::var("TELEGRAM_TOKEN").unwrap_or_default(),
            telegram_chat_id: env::var("TELEGRAM_CHAT_ID").unwrap_or_default(),
        }
    }
}
