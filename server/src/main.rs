// PolarBear server v2 — Axum + SQLx + PostgreSQL/TimescaleDB.
// CLI:
//   polarbear-server            (default) jalankan server HTTP + jobs
//   polarbear-server seed --master-only   sinkronisasi profil master (aman)
//   polarbear-server seed --demo --wipe   seed demo DESTRUKTIF (butuh ALLOW_DESTRUCTIVE_SEED=1)
mod auth;
mod bot;
mod config;
mod contract;
mod crypto;
mod error;
mod gamify;
mod ingest;
mod jobs;
mod notify;
mod routes;
mod seed;
mod smart;
mod state;
mod util;
mod weather;
mod webhook;

use clap::Parser;
use std::net::SocketAddr;
use tower_http::trace::TraceLayer;

#[derive(Parser, Debug)]
#[command(name = "polarbear-server", version, about = "PolarBear server (Rust + TimescaleDB)")]
struct Cli {
    #[command(subcommand)]
    cmd: Option<Cmd>,
}

#[derive(clap::Subcommand, Debug)]
enum Cmd {
    /// Jalankan server HTTP + background jobs (default)
    Serve,
    /// Seed database. Tanpa flag = master-only (aman, idempoten).
    Seed {
        /// Hanya profil master + app settings (DEFAULT, aman di produksi)
        #[arg(long)]
        master_only: bool,
        /// Seed demo — DESTRUKTIF, wajib --wipe + env ALLOW_DESTRUCTIVE_SEED=1
        #[arg(long)]
        demo: bool,
        /// Konfirmasi pengosongan database (wajib bersama --demo)
        #[arg(long)]
        wipe: bool,
    },
}

fn load_config_or_die() -> config::Config {
    // .env opsional (dev); di produksi pakai env asli
    if let Ok(path) = std::env::var("ENV_FILE") {
        let _ = dotenvy_from_file(&path);
    } else if std::path::Path::new(".env").exists() {
        let _ = dotenvy_from_file(".env");
    }
    match config::Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("\n== START DITOLAK ==\n{e}\n");
            std::process::exit(1);
        }
    }
}

/// Parser .env minimal (KEY=VALUE per baris) tanpa dependensi tambahan.
fn dotenvy_from_file(path: &str) -> Result<(), String> {
    let content = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        if let Some((k, v)) = line.split_once('=') {
            let v = v.trim().trim_matches('"').trim_matches('\'').to_string();
            if std::env::var(k.trim()).is_err() {
                std::env::set_var(k.trim(), v);
            }
        }
    }
    Ok(())
}

async fn make_pool(cfg: &config::Config) -> sqlx::PgPool {
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(std::time::Duration::from_secs(15))
        .connect(&cfg.database_url)
        .await
        .expect("Gagal terhubung ke PostgreSQL — cek DATABASE_URL");
    pool
}

async fn ensure_timescale(pool: &sqlx::PgPool) {
    // Ekstensi TimescaleDB: bila gagal, diasumsikan sudah dibuat admin/DBA
    match sqlx::query("CREATE EXTENSION IF NOT EXISTS timescaledb").execute(pool).await {
        Ok(_) => {}
        Err(e) => {
            tracing::warn!("CREATE EXTENSION timescaledb gagal (abaikan jika sudah aktif): {e}");
        }
    }
    let has: Option<String> = sqlx::query_scalar(
        "SELECT extname FROM pg_extension WHERE extname = 'timescaledb'",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    if has.is_none() {
        tracing::error!("TimescaleDB TIDAK aktif di database ini — hypertable & continuous aggregate tidak tersedia!");
    }
}

async fn run_migrations(pool: &sqlx::PgPool) {
    match sqlx::migrate!("./migrations").run(pool).await {
        Ok(_) => tracing::info!("migrasi skema OK (sqlx migrate)"),
        Err(e) => {
            // versi lama sqlx kadang error 0P000_1 bila migrasi sudah jalan — beri pesan jelas
            tracing::error!("MIGRASI GAGAL: {e}");
            std::process::exit(1);
        }
    }
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,sqlx=warn")),
        )
        .init();

    let cli = Cli::parse();
    let cfg = load_config_or_die();
    let pool = make_pool(&cfg).await;
    ensure_timescale(&pool).await;

    match cli.cmd {
        Some(Cmd::Seed { master_only, demo, wipe }) => {
            // migrasi dulu agar seed bisa dijalankan di database BARU (fresh deploy)
            run_migrations(&pool).await;
            if demo {
                match seed::seed_demo(&pool, wipe).await {
                    Ok(()) => println!("SEED DEMO OK"),
                    Err(e) => {
                        eprintln!("SEED DITOLAK/GAGAL: {e}");
                        std::process::exit(1);
                    }
                }
            } else {
                seed::seed_master(&pool, &cfg.server_url).await.expect("seed master gagal");
                println!("SEED MASTER OK (profil + app settings) — tidak ada data dihapus");
            }
            let _ = master_only; // master-only adalah perilaku default
        }
        Some(Cmd::Serve) | None => {
            run_migrations(&pool).await;
            // sinkronisasi master idempoten tiap start (pengganti `prisma db push`)
            seed::seed_master(&pool, &cfg.server_url).await.expect("seed master gagal");

            let app_state = state::AppState::new(cfg.clone(), pool);
            jobs::run_jobs(std::sync::Arc::new(app_state.clone())).await;

            let router = routes::build_router(app_state.clone())
                .layer(TraceLayer::new_for_http())
                .layer(tower_http::limit::RequestBodyLimitLayer::new(4 * 1024 * 1024));

            // CORS opsional — hanya perlu bila UI Next.js TIDAK lewat reverse proxy
            // satu-domain (di produksi pakai Caddy: /api/* → server ini, sisanya → UI).
            let router = if let Some(origin) = &cfg.cors_origin {
                let cors = if origin == "*" {
                    tower_http::cors::CorsLayer::permissive()
                } else {
                    let hv = origin
                        .parse::<axum::http::HeaderValue>()
                        .expect("CORS_ORIGIN tidak valid");
                    tower_http::cors::CorsLayer::new()
                        .allow_origin(hv)
                        .allow_methods([
                            axum::http::Method::GET,
                            axum::http::Method::POST,
                            axum::http::Method::PATCH,
                            axum::http::Method::DELETE,
                        ])
                        .allow_credentials(true)
                        .allow_headers(tower_http::cors::Any)
                };
                tracing::info!("CORS aktif untuk origin: {origin}");
                router.layer(cors)
            } else {
                router
            };

            serve(router, &cfg).await;
        }
    }
}

async fn serve(app: axum::Router, cfg: &config::Config) {
    let addr = SocketAddr::from(([0, 0, 0, 0], cfg.port));
    tracing::info!("PolarBear server v2 (Rust) listening on http://{addr} — UI Next.js dilayani terpisah");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("gagal bind port");
    axum::serve(listener, app).await.expect("server error");
}
