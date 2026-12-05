// State aplikasi: pool DB, HTTP client, dan peta in-memory (rate limit, lockout, dedup).
// Catatan: map in-memory hanya konsisten untuk satu proses — sesuai v1 (dokumen P2-10
// mencatat keterbatasan ini; pada skala ≤30 device satu proses memadai).
use crate::config::Config;
use sqlx::PgPool;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[derive(Default)]
pub struct LockEntry {
    pub count: u32,
    pub first_ms: i64,
    pub locked_until_ms: i64,
}

#[derive(Clone)]
pub struct AppState {
    pub cfg: Config,
    pub pool: PgPool,
    pub http: reqwest::Client,
    /// rate limit ingest: token-hash → (hitungan, window_menit)
    pub ingest_rl: Arc<Mutex<HashMap<String, (u32, u64)>>>,
    /// lockout login: "email|ip" → LockEntry
    pub login_fails: Arc<Mutex<HashMap<String, LockEntry>>>,
    /// rate limit command: device_id → last_ms
    pub cmd_rl: Arc<Mutex<HashMap<String, i64>>>,
    /// dedup Telegram: "user:event" → last_ms
    pub tg_dedup: Arc<Mutex<HashMap<String, i64>>>,
    /// rate limit API publik /api/v1: key_id → (hitungan, window_menit)
    pub api_rl: Arc<Mutex<HashMap<String, (u32, u64)>>>,
    /// timestamp tick job terakhir (untuk /api/health)
    pub last_job_tick: Arc<Mutex<i64>>,
}

impl AppState {
    pub fn new(cfg: Config, pool: PgPool) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .expect("reqwest client gagal dibuat");
        Self {
            cfg,
            pool,
            http,
            ingest_rl: Arc::new(Mutex::new(HashMap::new())),
            login_fails: Arc::new(Mutex::new(HashMap::new())),
            cmd_rl: Arc::new(Mutex::new(HashMap::new())),
            tg_dedup: Arc::new(Mutex::new(HashMap::new())),
            api_rl: Arc::new(Mutex::new(HashMap::new())),
            last_job_tick: Arc::new(Mutex::new(0)),
        }
    }
}
