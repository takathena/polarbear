// Konfigurasi server — dibaca dari environment.
// P0-5: APP_SECRET TIDAK PUNYA fallback default — server menolak start bila kosong/lemah.
use std::env;

#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub app_secret: String,
    pub server_url: String,
    pub port: u16,
    /// Cookie Secure flag. TRUE hanya jika tidak ada FORCE_INSECURE_COOKIE=1.
    pub cookie_secure: bool,
    pub jobs_enabled: bool,
    pub ingest_rate_per_min: u32,
    /// CORS: origin tambahan yang diizinkan (mis. dev UI di port lain). "*" untuk semua.
    pub cors_origin: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        // ---- P0-5: fail fast tanpa fallback ----
        let app_secret = env::var("APP_SECRET").unwrap_or_default();
        if app_secret.is_empty() {
            return Err(
                "APP_SECRET tidak boleh kosong. Set env APP_SECRET (mis. `openssl rand -hex 32`). \
                 Tidak ada fallback default — perbaikan temuan P0-5."
                    .to_string(),
            );
        }
        if app_secret.len() < 16 {
            return Err("APP_SECRET terlalu pendek (min. 16 karakter). Gunakan `openssl rand -hex 32`."
                .to_string());
        }
        if app_secret.contains("polarbear-default") {
            return Err("APP_SECRET masih memakai nilai bawaan contoh. Ganti sekarang.".to_string());
        }

        let database_url = env::var("DATABASE_URL").unwrap_or_default();
        if database_url.is_empty() {
            return Err("DATABASE_URL wajib diisi (postgres://user:pass@host:5432/db).".to_string());
        }
        if !database_url.starts_with("postgres://") && !database_url.starts_with("postgresql://") {
            return Err("DATABASE_URL harus berupa URL PostgreSQL (postgres://...).".to_string());
        }

        let cookie_secure = env::var("FORCE_INSECURE_COOKIE").map(|v| v != "1").unwrap_or(true);

        Ok(Self {
            database_url,
            app_secret,
            server_url: env::var("SERVER_URL").unwrap_or_else(|_| "http://localhost:3000".into()),
            port: env::var("PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(8080),
            cookie_secure,
            jobs_enabled: env::var("DISABLE_JOBS").map(|v| v != "1").unwrap_or(true),
            ingest_rate_per_min: env::var("INGEST_RATE_PER_MIN")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(120),
            cors_origin: env::var("CORS_ORIGIN").ok().filter(|v| !v.is_empty()),
        })
    }
}
