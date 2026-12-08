//! Configuration loaded from environment variables.

use std::{env, net::SocketAddr, time::Duration};

#[derive(Debug, Clone)]
pub struct Config {
    /// PostgreSQL connection string (`DATABASE_URL`, required).
    pub database_url: String,
    /// Listen address (`NEXUS_BIND`, default `127.0.0.1:8080`).
    pub bind: SocketAddr,
    /// Session lifetime (`NEXUS_TOKEN_TTL_HOURS`, default 24).
    pub token_ttl: Duration,
    /// Whether new users may self-register (`NEXUS_ALLOW_REGISTRATION`, default true).
    pub allow_registration: bool,
    /// Allowed CORS origins, comma separated (`NEXUS_CORS_ORIGINS`, default none).
    pub cors_origins: Vec<String>,
    /// Optional directory with a built NEXUS Studio to serve at `/` (`NEXUS_STUDIO_DIR`).
    pub studio_dir: Option<String>,
    /// Max auth attempts per client IP per minute (`NEXUS_AUTH_RATE_LIMIT`, default 20).
    pub auth_rate_limit: u32,
    /// Max database connections (`NEXUS_DB_MAX_CONNECTIONS`, default 10).
    pub db_max_connections: u32,
    /// Trust the right-most `X-Forwarded-For` entry for client IPs (`NEXUS_TRUST_PROXY`, default false).
    pub trust_proxy: bool,
    /// Expose Prometheus metrics at `/metrics` (`NEXUS_METRICS`, default true).
    pub metrics_enabled: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("missing required environment variable {0}")]
    Missing(&'static str),
    #[error("invalid value for {name}: {reason}")]
    Invalid { name: &'static str, reason: String },
}

fn parse<T: std::str::FromStr>(name: &'static str, default: T) -> Result<T, ConfigError>
where
    T::Err: std::fmt::Display,
{
    match env::var(name) {
        Ok(v) if !v.trim().is_empty() => {
            v.trim().parse().map_err(|e: T::Err| ConfigError::Invalid {
                name,
                reason: e.to_string(),
            })
        }
        _ => Ok(default),
    }
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        let database_url = env::var("DATABASE_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .ok_or(ConfigError::Missing("DATABASE_URL"))?;
        let bind = parse("NEXUS_BIND", SocketAddr::from(([127, 0, 0, 1], 8080)))?;
        let ttl_hours: u64 = parse("NEXUS_TOKEN_TTL_HOURS", 24)?;
        if ttl_hours == 0 || ttl_hours > 24 * 90 {
            return Err(ConfigError::Invalid {
                name: "NEXUS_TOKEN_TTL_HOURS",
                reason: "must be between 1 and 2160".into(),
            });
        }
        let cors_origins = env::var("NEXUS_CORS_ORIGINS")
            .unwrap_or_default()
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        Ok(Self {
            database_url,
            bind,
            token_ttl: Duration::from_secs(ttl_hours * 3600),
            allow_registration: parse("NEXUS_ALLOW_REGISTRATION", true)?,
            cors_origins,
            studio_dir: env::var("NEXUS_STUDIO_DIR")
                .ok()
                .filter(|s| !s.trim().is_empty()),
            auth_rate_limit: parse("NEXUS_AUTH_RATE_LIMIT", 20)?,
            db_max_connections: parse("NEXUS_DB_MAX_CONNECTIONS", 10)?,
            trust_proxy: parse("NEXUS_TRUST_PROXY", false)?,
            metrics_enabled: parse("NEXUS_METRICS", true)?,
        })
    }

    /// Configuration suitable for tests.
    pub fn for_tests(database_url: String) -> Self {
        Self {
            database_url,
            bind: SocketAddr::from(([127, 0, 0, 1], 0)),
            token_ttl: Duration::from_secs(3600),
            allow_registration: true,
            cors_origins: vec![],
            studio_dir: None,
            auth_rate_limit: 1000,
            db_max_connections: 5,
            trust_proxy: false,
            metrics_enabled: true,
        }
    }
}
