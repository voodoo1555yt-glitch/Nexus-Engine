//! Health, database status, server info and the activity feed.

use std::time::Instant;

use axum::{
    extract::{Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{auth::AuthUser, error::ApiResult, state::AppState, validate::Validator, VERSION};

/// Real liveness + database check. Returns 503 when the database is unreachable.
pub async fn health(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    let start = Instant::now();
    let db = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await;
    let latency_ms = start.elapsed().as_secs_f64() * 1000.0;
    let (status, code, database) = match db {
        Ok(_) => (
            "ok",
            StatusCode::OK,
            json!({ "status": "up", "latency_ms": (latency_ms * 100.0).round() / 100.0 }),
        ),
        Err(e) => {
            tracing::warn!(error = %e, "health check: database down");
            (
                "degraded",
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "status": "down", "error": "database unreachable" }),
            )
        }
    };
    (
        code,
        Json(json!({
            "status": status,
            "service": "nexus-core",
            "version": VERSION,
            "uptime_seconds": state.started_at.elapsed().as_secs(),
            "time": Utc::now(),
            "database": database,
        })),
    )
}

/// Database details for NEXUS Studio. Requires authentication.
pub async fn database(State(state): State<AppState>, _user: AuthUser) -> ApiResult<Json<Value>> {
    let start = Instant::now();
    let version: String = sqlx::query_scalar("SHOW server_version")
        .fetch_one(&state.db)
        .await?;
    let latency_ms = start.elapsed().as_secs_f64() * 1000.0;
    let size: i64 = sqlx::query_scalar("SELECT pg_database_size(current_database())")
        .fetch_one(&state.db)
        .await?;
    let db_name: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&state.db)
        .await?;
    let (users, projects, sessions, activity): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM projects),
                (SELECT count(*) FROM sessions WHERE expires_at > now()), (SELECT count(*) FROM activity)",
    )
    .fetch_one(&state.db)
    .await?;
    let migrations: Vec<(i64, String, DateTime<Utc>, bool)> = sqlx::query_as(
        "SELECT version, description, installed_on, success FROM _sqlx_migrations ORDER BY version",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({
        "status": "up",
        "database": db_name,
        "server_version": version,
        "latency_ms": (latency_ms * 100.0).round() / 100.0,
        "size_bytes": size,
        "pool": { "size": state.db.size(), "idle": state.db.num_idle(), "max": state.config.db_max_connections },
        "tables": { "users": users, "projects": projects, "active_sessions": sessions, "activity": activity },
        "migrations": migrations.into_iter().map(|(v, d, at, ok)| json!({
            "version": v, "description": d, "installed_on": at, "success": ok
        })).collect::<Vec<_>>(),
    })))
}

/// Non-secret server configuration. Requires authentication.
pub async fn info(State(state): State<AppState>, user: AuthUser) -> Json<Value> {
    let c = &state.config;
    Json(json!({
        "version": VERSION,
        "token_ttl_hours": c.token_ttl.as_secs() / 3600,
        "allow_registration": c.allow_registration,
        "auth_rate_limit_per_minute": c.auth_rate_limit,
        "cors_origins": c.cors_origins,
        "serving_studio": c.studio_dir.is_some(),
        "bind": if user.is_admin() { Some(c.bind.to_string()) } else { None },
    }))
}

#[derive(Deserialize)]
pub struct ActivityQuery {
    limit: Option<i64>,
}

#[derive(Serialize, sqlx::FromRow)]
struct ActivityRow {
    id: i64,
    user_id: Option<Uuid>,
    user_email: Option<String>,
    action: String,
    target: Option<String>,
    metadata: Value,
    created_at: DateTime<Utc>,
}

/// Activity feed: members see their own entries, admins see everything.
pub async fn activity(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ActivityQuery>,
) -> ApiResult<Json<Value>> {
    let limit = q.limit.unwrap_or(50);
    Validator::new()
        .check(
            (1..=200).contains(&limit),
            "limit",
            "must be between 1 and 200",
        )
        .finish()?;
    let owner: Option<Uuid> = if user.is_admin() { None } else { Some(user.id) };
    let rows: Vec<ActivityRow> = sqlx::query_as(
        "SELECT a.id, a.user_id, u.email AS user_email, a.action, a.target, a.metadata, a.created_at
         FROM activity a LEFT JOIN users u ON u.id = a.user_id
         WHERE ($1::uuid IS NULL OR a.user_id = $1)
         ORDER BY a.id DESC LIMIT $2",
    )
    .bind(owner)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": rows })))
}
