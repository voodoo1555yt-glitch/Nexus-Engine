use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use sqlx::{postgres::PgPoolOptions, PgPool};

use crate::{auth::RateLimiter, config::Config, live::LiveHub, metrics::Metrics};

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Arc<Config>,
    pub started_at: Instant,
    pub auth_limiter: Arc<RateLimiter>,
    pub live: Arc<LiveHub>,
    pub metrics: Arc<Metrics>,
}

impl AppState {
    pub fn new(db: PgPool, config: Config) -> Self {
        let limiter = RateLimiter::new(config.auth_rate_limit, Duration::from_secs(60));
        Self {
            db,
            config: Arc::new(config),
            started_at: Instant::now(),
            auth_limiter: Arc::new(limiter),
            live: Arc::new(LiveHub::default()),
            metrics: Arc::new(Metrics::default()),
        }
    }
}

/// Connect to PostgreSQL and run embedded migrations.
pub async fn connect_and_migrate(config: &Config) -> Result<PgPool, sqlx::Error> {
    let pool = PgPoolOptions::new()
        .max_connections(config.db_max_connections)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&config.database_url)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}
