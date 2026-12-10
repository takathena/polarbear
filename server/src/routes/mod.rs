#![allow(non_snake_case)]
// Router API — semua endpoint port dari v1 dengan path & bentuk JSON identik
// + fitur baru v1.1 (Tahap 1-3 FEATURE-PLAN.md).
pub mod admin;
pub mod alerts;
pub mod auth_routes;
pub mod devices;
pub mod me_routes;
pub mod meta;
pub mod plans;
pub mod reports;
pub mod settings;
pub mod x_tahap1;
pub mod x_tahap2;
pub mod x_tahap3;

use axum::extract::State;
use axum::routing::{get, post};
use axum::Router;

pub fn build_router(state: crate::state::AppState) -> Router {

    Router::new()
        .route("/api/ingest", post(crate::ingest::ingest_route))
        .route("/api/auth/login", post(auth_routes::login))
        .route("/api/auth/logout", post(auth_routes::logout))
        .route("/api/auth/me", get(auth_routes::me))
        .route("/api/meta", get(meta::get_meta))
        .route("/api/geocode", get(meta::geocode_route))
        .route("/api/devices", get(devices::list_devices))
        .route("/api/dashboard", get(devices::dashboard))
        .route("/api/reports", get(reports::get_reports))
        .route("/api/export", get(reports::export_csv))
        .route("/api/alerts", get(alerts::list_alerts).post(alerts::post_alerts))
        .route("/api/settings", post(settings::queue_setting))
        .route("/api/device-settings", get(settings::get_device_settings))
        .route("/api/device-location", post(meta::device_location))
        .route("/api/device-image", post(meta::device_image))
        .route("/api/me", axum::routing::patch(me_routes::patch_me))
        .route("/api/me/password", post(me_routes::change_password))
        .route("/api/admin", get(admin::get_admin).post(admin::post_admin))
        // Fase 0: paket harga + pembayaran manual
        .route("/api/plans", get(plans::get_plans))
        .route("/api/admin/plans", post(plans::admin_update_plan))
        .route("/api/admin/profiles", get(admin::get_admin_profiles))
        .route("/api/admin/payments", get(plans::admin_payments))
        .route("/api/health", get(health))
        .route("/api", get(api_index))
        // ---------- fitur baru v1.1 ----------
        // B3 preferensi notifikasi
        .route("/api/notification-prefs", get(x_tahap1::get_notification_prefs).post(x_tahap1::post_notification_prefs))
        // A1 dashboard bisnis
        .route("/api/admin/stats", get(x_tahap1::admin_stats))
        // A4 manajemen user + impersonasi
        .route("/api/admin/users", get(x_tahap1::admin_users).post(x_tahap1::post_admin_users))
        .route("/api/admin/impersonate", post(x_tahap1::impersonate_start))
        .route("/api/admin/impersonate-stop", post(x_tahap1::impersonate_stop))
        // B4 perbandingan
        .route("/api/compare", get(x_tahap1::get_compare))
        // B2 gamifikasi
        .route("/api/goals", get(x_tahap2::get_goals).post(x_tahap2::post_goals))
        .route("/api/goals/year", get(x_tahap2::get_goals_year))
        .route("/api/achievements", get(x_tahap2::get_achievements))
        // A2 kupon
        .route("/api/admin/coupons", get(x_tahap2::get_coupons).post(x_tahap2::post_coupons))
        // A3 broadcast
        .route("/api/admin/broadcast", get(x_tahap2::get_broadcast).post(x_tahap2::post_broadcast))
        // B1 laporan bulanan
        .route("/api/report", get(x_tahap2::get_report))
        .route("/api/report/send", post(x_tahap2::post_report_send))
        // C3 share link
        .route("/api/share-links", get(x_tahap3::get_share_links).post(x_tahap3::post_share_links))
        .route("/api/share/{token}", get(x_tahap3::public_share))
        // C2 grup device
        .route("/api/groups", get(x_tahap3::get_groups).post(x_tahap3::post_groups))
        .route("/api/groups/dashboard", get(x_tahap3::group_dashboard))
        // C1 bot telegram
        .route("/api/telegram/link", get(x_tahap3::get_telegram_link).post(x_tahap3::post_telegram_link).delete(x_tahap3::delete_telegram_link))
        .route("/api/telegram/simulate", post(x_tahap3::post_telegram_simulate))
        // C4 API key & webhook
        .route("/api/api-keys", get(x_tahap3::get_api_keys).post(x_tahap3::post_api_keys))
        .route("/api/webhooks", get(x_tahap3::get_webhooks).post(x_tahap3::post_webhooks))
        .route("/api/v1/status", get(x_tahap3::v1_status))
        .route("/api/v1/daily", get(x_tahap3::v1_daily))
        .route("/api/v1/readings", get(x_tahap3::v1_readings))
        // pemicu job manual + echo uji webhook
        .route("/api/admin/jobs/run", post(x_tahap3::admin_jobs_run))
        .route("/api/webhook-echo/{nonce}", post(x_tahap3::webhook_echo_post).get(x_tahap3::webhook_echo_get))
        .with_state(state)
}

async fn health(
    State(state): State<crate::state::AppState>,
) -> axum::Json<serde_json::Value> {
    let db_ok = sqlx::query("SELECT 1")
        .execute(&state.pool)
        .await
        .is_ok();
    let last_tick = *state.last_job_tick.lock().unwrap();
    axum::Json(serde_json::json!({
        "ok": db_ok,
        "service": "polarbear",
        "version": "2.1.0-rust",
        "db": if db_ok { "up" } else { "down" },
        "time": crate::util::iso(chrono::Utc::now()),
        "jobs": if state.cfg.jobs_enabled { "enabled" } else { "disabled" },
        "lastJobTick": if last_tick > 0 {
            serde_json::Value::String(crate::util::iso(
                chrono::DateTime::from_timestamp_millis(last_tick).unwrap_or(chrono::Utc::now()),
            ))
        } else {
            serde_json::Value::Null
        },
    }))
}

async fn api_index() -> axum::Json<serde_json::Value> {
    axum::Json(serde_json::json!({
        "service": "polarbear-server",
        "version": "2.1.0-rust",
        "docs": "/docs/API.md"
    }))
}
