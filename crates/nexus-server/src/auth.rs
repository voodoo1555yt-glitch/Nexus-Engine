//! NEXUS Auth + Protect: password hashing, opaque bearer tokens, the
//! authenticated-user extractor, role checks and a small rate limiter.

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Mutex,
    time::{Duration, Instant},
};

use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::request::Parts,
};
use rand::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{error::ApiError, state::AppState};

pub const TOKEN_PREFIX: &str = "nxs_";
pub const API_KEY_PREFIX: &str = "nxk_";

/// Hash a password with Argon2id and a random salt. Runs on a blocking thread.
pub async fn hash_password(password: String) -> Result<String, ApiError> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|e| ApiError::Internal(format!("hash error: {e}")))
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?
}

/// Verify a password against a stored PHC hash in constant time.
pub async fn verify_password(password: String, hash: String) -> Result<bool, ApiError> {
    tokio::task::spawn_blocking(move || {
        let parsed =
            PasswordHash::new(&hash).map_err(|e| ApiError::Internal(format!("bad hash: {e}")))?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?
}

/// A dummy hash used to equalise timing when a login email does not exist.
pub const DUMMY_HASH: &str =
    "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$0Hc7pWmYv7lE3FzQ1k2y9b0f7l3W8b3u1yq2v0b6l2Q";

/// Generate a new 256-bit random token. Returns (plaintext, sha256 hex hash).
pub fn generate_token() -> (String, String) {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let token = format!("{TOKEN_PREFIX}{}", hex::encode(bytes));
    let hash = hash_token(&token);
    (token, hash)
}

pub fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    Member,
}

impl Role {
    pub fn parse(s: &str) -> Role {
        if s == "admin" {
            Role::Admin
        } else {
            Role::Member
        }
    }
}

/// The authenticated caller, resolved from `Authorization: Bearer <token>`.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: Uuid,
    pub email: String,
    pub role: Role,
    pub session_id: Uuid,
}

impl AuthUser {
    pub fn is_admin(&self) -> bool {
        self.role == Role::Admin
    }

    pub fn require_admin(&self) -> Result<(), ApiError> {
        if self.is_admin() {
            Ok(())
        } else {
            Err(ApiError::Forbidden("admin role required".into()))
        }
    }
}

/// Resolve a user bearer token to the authenticated user, if the session is valid.
pub async fn resolve_session(db: &sqlx::PgPool, token: &str) -> Result<Option<AuthUser>, ApiError> {
    let token = token.trim();
    if !(token.starts_with(TOKEN_PREFIX) && token.len() == TOKEN_PREFIX.len() + 64) {
        return Ok(None);
    }
    let row: Option<(Uuid, String, String, Uuid)> = sqlx::query_as(
        "UPDATE sessions s SET last_used_at = now()
         FROM users u
         WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id
         RETURNING u.id, u.email, u.role, s.id",
    )
    .bind(hash_token(token))
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(id, email, role, session_id)| AuthUser {
        id,
        email,
        role: Role::parse(&role),
        session_id,
    }))
}

fn bearer(parts: &Parts) -> Option<&str> {
    parts
        .headers
        .get(http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
        .map(str::trim)
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = bearer(parts).ok_or(ApiError::Unauthorized)?;
        resolve_session(&state.db, token)
            .await?
            .ok_or(ApiError::Unauthorized)
    }
}

/// A project API key (`Authorization: Bearer nxk_…`), scoped to one project.
#[derive(Debug, Clone)]
pub struct ProjectKey {
    pub key_id: Uuid,
    pub project_id: Uuid,
    pub name: String,
}

impl FromRequestParts<AppState> for ProjectKey {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = bearer(parts).ok_or(ApiError::Unauthorized)?;
        if !(token.starts_with(API_KEY_PREFIX) && token.len() == API_KEY_PREFIX.len() + 64) {
            return Err(ApiError::Unauthorized);
        }
        let row: Option<(Uuid, Uuid, String)> = sqlx::query_as(
            "UPDATE project_api_keys SET last_used_at = now()
             WHERE key_hash = $1 AND revoked_at IS NULL
             RETURNING id, project_id, name",
        )
        .bind(hash_token(token))
        .fetch_optional(&state.db)
        .await?;
        let (key_id, project_id, name) = row.ok_or(ApiError::Unauthorized)?;
        Ok(ProjectKey {
            key_id,
            project_id,
            name,
        })
    }
}

/// Generate a project API key. Returns (plaintext, sha256 hash, display prefix).
pub fn generate_api_key() -> (String, String, String) {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let key = format!("{API_KEY_PREFIX}{}", hex::encode(bytes));
    let prefix = key[..API_KEY_PREFIX.len() + 8].to_string();
    (key.clone(), hash_token(&key), prefix)
}

/// The client IP. With `NEXUS_TRUST_PROXY=true`, the right-most `X-Forwarded-For`
/// entry (the one appended by your own reverse proxy) is used; otherwise the socket peer.
pub struct ClientIp(pub IpAddr);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if state.config.trust_proxy {
            let forwarded = parts
                .headers
                .get_all("x-forwarded-for")
                .iter()
                .filter_map(|v| v.to_str().ok())
                .flat_map(|v| v.split(','))
                .filter_map(|s| s.trim().parse::<IpAddr>().ok())
                .next_back();
            if let Some(ip) = forwarded {
                return Ok(ClientIp(ip));
            }
        }
        Ok(ClientIp(
            parts
                .extensions
                .get::<ConnectInfo<SocketAddr>>()
                .map(|c| c.0.ip())
                .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED)),
        ))
    }
}

/// Fixed-window, per-key in-memory rate limiter. Suitable for a single
/// instance; a multi-instance deployment should use a shared store.
pub struct RateLimiter {
    limit: u32,
    window: Duration,
    hits: Mutex<HashMap<IpAddr, (Instant, u32)>>,
}

impl RateLimiter {
    pub fn new(limit: u32, window: Duration) -> Self {
        Self {
            limit,
            window,
            hits: Mutex::new(HashMap::new()),
        }
    }

    pub fn check(&self, key: IpAddr) -> Result<(), ApiError> {
        let now = Instant::now();
        let mut hits = self.hits.lock().expect("rate limiter poisoned");
        if hits.len() > 10_000 {
            hits.retain(|_, (start, _)| now.duration_since(*start) < self.window);
        }
        let entry = hits.entry(key).or_insert((now, 0));
        if now.duration_since(entry.0) >= self.window {
            *entry = (now, 0);
        }
        entry.1 += 1;
        if entry.1 > self.limit {
            Err(ApiError::RateLimited)
        } else {
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn password_roundtrip() {
        let h = hash_password("correct horse battery".into()).await.unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password("correct horse battery".into(), h.clone())
            .await
            .unwrap());
        assert!(!verify_password("wrong".into(), h).await.unwrap());
    }

    #[tokio::test]
    async fn dummy_hash_parses() {
        assert!(!verify_password("x".into(), DUMMY_HASH.into())
            .await
            .unwrap());
    }

    #[test]
    fn tokens_are_unique_and_hashed() {
        let (a, ha) = generate_token();
        let (b, _) = generate_token();
        assert_ne!(a, b);
        assert_eq!(a.len(), TOKEN_PREFIX.len() + 64);
        assert_eq!(hash_token(&a), ha);
        assert_ne!(a, ha);
    }

    #[test]
    fn api_keys_have_prefix_and_hash() {
        let (k, h, p) = generate_api_key();
        assert!(k.starts_with("nxk_") && k.len() == 68);
        assert_eq!(hash_token(&k), h);
        assert!(k.starts_with(&p) && p.len() == 12);
    }

    #[test]
    fn rate_limiter_blocks_after_limit() {
        let rl = RateLimiter::new(2, Duration::from_secs(60));
        let ip: IpAddr = "127.0.0.1".parse().unwrap();
        assert!(rl.check(ip).is_ok());
        assert!(rl.check(ip).is_ok());
        assert!(rl.check(ip).is_err());
        let other: IpAddr = "10.0.0.1".parse().unwrap();
        assert!(rl.check(other).is_ok());
    }
}
