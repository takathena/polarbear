use crate::alerts::AlertEngine;
use crate::auth::SessionStore;
use crate::config::AppConfig;
use crate::influx::InfluxClient;
use crate::rate_limit::RateLimiter;
use crate::weather::WeatherService;
use sqlx::PgPool;
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub cfg: AppConfig,
    pub db: PgPool,
    pub influx: InfluxClient,
    pub sessions: Arc<SessionStore>,
    pub limiter: Arc<RateLimiter>,
    pub weather: Arc<WeatherService>,
    pub alerts: Arc<AlertEngine>,
}
