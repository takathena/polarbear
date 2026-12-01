mod alerts;
mod auth;
mod config;
mod influx;
mod profile;
mod rate_limit;
mod routes;
mod state;
mod weather;

use crate::alerts::AlertEngine;
use crate::auth::{
    constant_time_eq, extract_client_ip, extract_cookie, verify_password, SessionRole,
    SessionStore, SESSION_COOKIE,
};
use crate::config::AppConfig;
use crate::influx::InfluxClient;
use crate::rate_limit::RateLimiter;
use crate::state::AppState;
use crate::weather::WeatherService;
use axum::{
    extract::{ConnectInfo, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{delete, get, patch, post},
    Form, Json, Router,
};
use serde::Deserialize;
use sqlx::{postgres::PgPoolOptions, PgPool, Row};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use uuid::Uuid;

const LOGIN_HTML: &str = include_str!("../templates/login.html");
const DASHBOARD_HTML: &str = include_str!("../templates/dashboard.html");
const ADMIN_HTML: &str = include_str!("../templates/admin.html");

const MIGRATIONS: &[(&str, &str)] = &[
    ("001_init", include_str!("../migrations/001_init.sql")),
    ("002_fase1", include_str!("../migrations/002_fase1.sql")),
    ("003_fase2", include_str!("../migrations/003_fase2.sql")),
    ("004_fase3", include_str!("../migrations/004_fase3.sql")),
    ("005_hardening", include_str!("../migrations/005_hardening.sql")),
];

async fn run_migrations(db: &PgPool) {
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());",
    )
    .execute(db)
    .await
    .expect("Gagal membuat tabel schema_migrations");

    for (ver, sql) in MIGRATIONS {
        let applied = sqlx::query("SELECT 1 FROM schema_migrations WHERE version = $1")
            .bind(*ver)
            .fetch_optional(db)
            .await
            .ok()
            .flatten()
            .is_some();
        if !applied {
            tracing::info!("Menjalankan migrasi database: {ver}");
            sqlx::raw_sql(sql)
                .execute(db)
                .await
                .unwrap_or_else(|e| panic!("Gagal migrasi {ver}: {e}"));
            let _ = sqlx::query("INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING")
                .bind(*ver)
                .execute(db)
                .await;
        }
    }
}

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()))
        .init();

    let cfg = AppConfig::from_env();
    if cfg.admin_pass == "admin1234" {
        tracing::warn!(
            "PERINGATAN KEAMANAN: ADMIN_PASS masih memakai nilai default 'admin1234'! Segera ubah di .env."
        );
    }

    let db = PgPoolOptions::new()
        .max_connections(15)
        .connect(&cfg.database_url)
        .await
        .expect("Gagal koneksi ke PostgreSQL");

    run_migrations(&db).await;
    profile::seed_default_profiles(&db).await;

    let influx = InfluxClient::new(
        cfg.influx_url.clone(),
        cfg.influx_org.clone(),
        cfg.influx_bucket.clone(),
        cfg.influx_token.clone(),
    );

    let state = AppState {
        cfg,
        db,
        influx,
        sessions: Arc::new(SessionStore::default()),
        limiter: Arc::new(RateLimiter::default()),
        weather: Arc::new(WeatherService::default()),
        alerts: Arc::new(AlertEngine::default()),
    };

    // Background task: cek gateway offline (15s) & bersihkan sesi kedaluwarsa (tiap ~1 jam)
    let bg_state = state.clone();
    tokio::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            tokio::time::sleep(Duration::from_secs(15)).await;
            bg_state
                .alerts
                .check_offline_gateways(&bg_state.db, &bg_state.cfg)
                .await;
            routes::features::run_automation_tick(&bg_state.db).await;
            tick += 1;
            if tick % 240 == 0 {
                bg_state.sessions.cleanup_expired(&bg_state.db).await;
                routes::saas::expire_overdue_plans(&bg_state.db).await;
            }
        }
    });

    let app = Router::new()
        .route("/health", get(health))
        .route("/login", get(login_page))
        .route("/api/login", post(do_login))
        .route("/api/logout", get(do_logout))
        .route("/", get(user_dashboard_page))
        .route("/admin", get(admin_panel_page))
        // Self-hosted static assets (zero CDN dependency)
        .route("/static/echarts.min.js", get(serve_echarts))
        .route("/static/leaflet/leaflet.js", get(serve_leaflet_js))
        .route("/static/leaflet/leaflet.css", get(serve_leaflet_css))
        // Ingest ESP32
        .route("/api/ingest", post(routes::ingest::handle_ingest))
        // Admin API
        .route("/api/admin/overview", get(routes::admin::get_overview))
        .route("/api/admin/users", post(routes::admin::create_user))
        .route(
            "/api/admin/users/:id",
            patch(routes::admin::update_user).delete(routes::admin::delete_user),
        )
        .route("/api/admin/gateways", post(routes::admin::create_gateway))
        .route(
            "/api/admin/gateways/:id",
            patch(routes::admin::update_gateway).delete(routes::admin::delete_gateway),
        )
        .route(
            "/api/admin/gateways/:id/regenerate-token",
            post(routes::admin::regenerate_token),
        )
        .route("/api/admin/profiles", post(routes::admin::create_profile))
        .route(
            "/api/admin/profiles/:id",
            patch(routes::admin::update_profile).delete(routes::admin::delete_profile),
        )
        // User API
        .route("/api/devices", get(routes::user::list_devices))
        .route("/api/latest", get(routes::user::get_latest))
        .route("/api/history", get(routes::user::get_history))
        .route("/api/settings", post(routes::user::change_setting))
        .route("/api/commands", get(routes::user::list_commands))
        .route("/api/weather", get(routes::user::get_weather))
        .route("/api/savings", get(routes::user::get_savings))
        .route(
            "/api/profile",
            get(routes::user::get_profile).post(routes::user::update_profile),
        )
        .route("/api/alerts", get(routes::user::get_alerts))
        .route("/api/alerts/config", post(routes::user::update_alert_config))
        .route("/api/sessions", get(routes::user::list_sessions))
        .route("/api/sessions/logout-all", post(routes::user::logout_all_sessions))
        // Fase 2: Signup, Account, Org, Billing, Onboarding, CSV, Tenant API, OTA, Legal
        .route("/register", get(routes::saas::register_page))
        .route("/api/register", post(routes::saas::do_register))
        .route("/api/account/password", post(routes::saas::change_password))
        .route("/api/account/forgot-password", post(routes::saas::forgot_password))
        .route("/api/account/reset-password", post(routes::saas::reset_password))
        .route("/api/account", delete(routes::saas::delete_own_account))
        .route("/api/plans", get(routes::saas::list_plans))
        .route("/api/billing", get(routes::saas::get_billing))
        .route("/api/billing/subscribe", post(routes::saas::subscribe_plan))
        .route("/api/billing/webhook", post(routes::saas::billing_webhook))
        .route("/api/user/profiles", get(routes::saas::user_list_profiles))
        .route("/api/user/gateways", post(routes::saas::user_add_gateway))
        .route("/api/org", get(routes::saas::get_org))
        .route("/api/org/invites", get(routes::saas::list_my_invites).post(routes::saas::create_org_invite))
        .route("/api/org/accept/:token", post(routes::saas::accept_org_invite))
        .route("/api/export", get(routes::saas::export_csv))
        .route("/api/tenant-keys", get(routes::saas::list_tenant_keys).post(routes::saas::create_tenant_key))
        .route("/api/tenant-keys/:id", delete(routes::saas::delete_tenant_key))
        .route("/api/v1/telemetry", get(routes::saas::public_v1_telemetry))
        .route("/api/ota/latest", get(routes::saas::ota_latest))
        .route("/api/ota/firmware/main.py", get(routes::saas::ota_firmware_main_py))
        .route("/terms", get(routes::saas::terms_page))
        .route("/privacy", get(routes::saas::privacy_page))
        // Fase 3: Insights, Automation Rules, Preset Musim, Admin Impersonate
        .route("/api/insights", get(routes::features::get_insights))
        .route(
            "/api/automation/rules",
            get(routes::features::list_automation_rules).post(routes::features::create_automation_rule),
        )
        .route(
            "/api/automation/rules/:id",
            delete(routes::features::delete_automation_rule),
        )
        .route("/api/automation/preset", post(routes::features::apply_season_preset))
        .route("/api/admin/impersonate/:id", post(routes::features::admin_impersonate))
        .route("/api/admin/invoices/:id/approve", post(routes::admin::admin_approve_invoice))
        .route("/metrics", get(prometheus_metrics))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind("0.0.0.0:8000")
        .await
        .expect("Gagal bind port 8000");
    tracing::info!("Hyperbola SaaS v2.0 berjalan di http://0.0.0.0:8000");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .unwrap();
}

async fn serve_static_file(path: &str, content_type: &'static str) -> Response {
    match tokio::fs::read(path).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, "public, max-age=86400"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "Asset not found").into_response(),
    }
}

async fn serve_echarts() -> Response {
    serve_static_file("static/echarts.min.js", "application/javascript; charset=utf-8").await
}
async fn serve_leaflet_js() -> Response {
    serve_static_file("static/leaflet/leaflet.js", "application/javascript; charset=utf-8").await
}
async fn serve_leaflet_css() -> Response {
    serve_static_file("static/leaflet/leaflet.css", "text/css; charset=utf-8").await
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok", "service": "hyperbola-saas", "version": "2.0.0" }))
}

#[derive(Deserialize)]
struct LoginQuery {
    error: Option<i32>,
}

async fn login_page(axum::extract::Query(q): axum::extract::Query<LoginQuery>) -> Html<String> {
    let err_display = if q.error.unwrap_or(0) == 1 {
        "block"
    } else {
        "none"
    };
    Html(LOGIN_HTML.replace("{{error}}", err_display))
}

#[derive(Deserialize)]
struct LoginForm {
    username: String,
    password: String,
}

async fn do_login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Form(form): Form<LoginForm>,
) -> Response {
    let ip = extract_client_ip(&headers, peer, state.cfg.trust_proxy);
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .chars()
        .take(160)
        .collect::<String>();

    if !state
        .limiter
        .check_ip(&format!("login:{ip}"), state.cfg.login_max_req_per_min)
    {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Terlalu banyak percobaan login. Coba lagi nanti.",
        )
            .into_response();
    }

    if constant_time_eq(&form.username, &state.cfg.admin_user)
        && constant_time_eq(&form.password, &state.cfg.admin_pass)
    {
        let token = state
            .sessions
            .create_db(&state.db, SessionRole::SuperAdmin, &ip, &ua)
            .await;
        return login_redirect("/admin", &token, state.cfg.secure_cookies);
    }

    let row = sqlx::query(
        "SELECT id, username, password_hash, is_active FROM users WHERE username = $1",
    )
    .bind(form.username.trim())
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();

    if let Some(r) = row {
        let is_active: bool = r.get("is_active");
        let pw_hash: String = r.get("password_hash");
        if is_active && verify_password(&form.password, &pw_hash) {
            let user_id: Uuid = r.get("id");
            let username: String = r.get("username");
            let token = state
                .sessions
                .create_db(&state.db, SessionRole::User { user_id, username }, &ip, &ua)
                .await;
            return login_redirect("/", &token, state.cfg.secure_cookies);
        }
    }

    Redirect::to("/login?error=1").into_response()
}

fn login_redirect(location: &str, token: &str, secure: bool) -> Response {
    let sec = if secure { "; Secure" } else { "" };
    let cookie = format!(
        "{SESSION_COOKIE}={token}; Path=/; Max-Age=604800; HttpOnly; SameSite=Lax{sec}"
    );
    (
        StatusCode::SEE_OTHER,
        [(header::LOCATION, location), (header::SET_COOKIE, &cookie)],
    )
        .into_response()
}

async fn do_logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Some(token) = extract_cookie(&headers, SESSION_COOKIE) {
        state.sessions.remove_db(&state.db, &token).await;
    }
    let sec = if state.cfg.secure_cookies { "; Secure" } else { "" };
    let clear = format!("{SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax{sec}");
    (
        StatusCode::SEE_OTHER,
        [(header::LOCATION, "/login"), (header::SET_COOKIE, &clear)],
    )
        .into_response()
}

async fn prometheus_metrics(State(state): State<AppState>) -> Response {
    use sqlx::Row;
    let users_total: i64 = sqlx::query("SELECT COUNT(*) AS c FROM users")
        .fetch_one(&state.db)
        .await
        .map(|r| r.get("c"))
        .unwrap_or(0);
    let gw_total: i64 = sqlx::query("SELECT COUNT(*) AS c FROM gateways")
        .fetch_one(&state.db)
        .await
        .map(|r| r.get("c"))
        .unwrap_or(0);
    let gw_online: i64 = sqlx::query(
        "SELECT COUNT(*) AS c FROM gateways WHERE last_seen > NOW() - INTERVAL '90 seconds'",
    )
    .fetch_one(&state.db)
    .await
    .map(|r| r.get("c"))
    .unwrap_or(0);
    let inv_pending: i64 = sqlx::query("SELECT COUNT(*) AS c FROM invoices WHERE status = 'pending'")
        .fetch_one(&state.db)
        .await
        .map(|r| r.get("c"))
        .unwrap_or(0);

    let body = format!(
        "# TYPE hyperbola_users_total gauge\nhyperbola_users_total {users_total}\n\
         # TYPE hyperbola_gateways_total gauge\nhyperbola_gateways_total {gw_total}\n\
         # TYPE hyperbola_gateways_online gauge\nhyperbola_gateways_online {gw_online}\n\
         # TYPE hyperbola_pending_invoices gauge\nhyperbola_pending_invoices {inv_pending}\n"
    );
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")],
        body,
    )
        .into_response()
}

async fn user_dashboard_page(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Some(token) = extract_cookie(&headers, SESSION_COOKIE) else {
        return Redirect::to("/login").into_response();
    };
    let Some(info) = state.sessions.get_db(&state.db, &token).await else {
        return Redirect::to("/login").into_response();
    };
    match info.role {
        SessionRole::User { .. } => Html(DASHBOARD_HTML).into_response(),
        SessionRole::SuperAdmin => Redirect::to("/admin").into_response(),
    }
}

async fn admin_panel_page(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Some(token) = extract_cookie(&headers, SESSION_COOKIE) else {
        return Redirect::to("/login").into_response();
    };
    let Some(info) = state.sessions.get_db(&state.db, &token).await else {
        return Redirect::to("/login").into_response();
    };
    match info.role {
        SessionRole::SuperAdmin => Html(ADMIN_HTML).into_response(),
        SessionRole::User { .. } => Redirect::to("/").into_response(),
    }
}
