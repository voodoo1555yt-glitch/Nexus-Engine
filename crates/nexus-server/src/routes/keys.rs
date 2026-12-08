//! Project API keys: create/list/revoke (by the project owner or an admin), and
//! the key-authenticated endpoints a game server or backend uses.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::projects::{load_accessible, Project};
use crate::{
    activity,
    auth::{generate_api_key, AuthUser, ProjectKey},
    error::{ApiError, ApiResult},
    live::valid_event_name,
    state::AppState,
    validate::{clean_text, parse_uuid, ApiJson, Validator},
};

#[derive(Serialize, sqlx::FromRow)]
pub struct ApiKey {
    id: Uuid,
    project_id: Uuid,
    name: String,
    key_prefix: String,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
}

const COLS: &str = "id, project_id, name, key_prefix, created_at, last_used_at, revoked_at";

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let p = load_accessible(&state, &user, parse_uuid(&id, "project")?).await?;
    let keys: Vec<ApiKey> = sqlx::query_as(&format!(
        "SELECT {COLS} FROM project_api_keys WHERE project_id = $1 ORDER BY created_at DESC"
    ))
    .bind(p.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": keys })))
}

#[derive(Deserialize)]
pub struct CreateIn {
    name: String,
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    ApiJson(body): ApiJson<CreateIn>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let p = load_accessible(&state, &user, parse_uuid(&id, "project")?).await?;
    let name = clean_text(&body.name);
    Validator::new()
        .check(
            !name.is_empty() && name.chars().count() <= 80,
            "name",
            "must be 1-80 characters",
        )
        .finish()?;
    let (active,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM project_api_keys WHERE project_id = $1 AND revoked_at IS NULL",
    )
    .bind(p.id)
    .fetch_one(&state.db)
    .await?;
    if active >= 25 {
        return Err(ApiError::Conflict(
            "a project can have at most 25 active keys; revoke one first".into(),
        ));
    }
    let (secret, hash, prefix) = generate_api_key();
    let key: ApiKey = sqlx::query_as(&format!(
        "INSERT INTO project_api_keys (project_id, name, key_prefix, key_hash, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING {COLS}"
    ))
    .bind(p.id)
    .bind(&name)
    .bind(&prefix)
    .bind(&hash)
    .bind(user.id)
    .fetch_one(&state.db)
    .await?;
    activity::record(
        &state.db,
        Some(user.id),
        "api_key.created",
        Some(p.slug.clone()),
        json!({ "key_id": key.id, "name": name }),
    )
    .await;
    // The plaintext key is returned exactly once.
    Ok((
        StatusCode::CREATED,
        Json(json!({ "key": secret, "api_key": key })),
    ))
}

pub async fn revoke(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, key_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let p = load_accessible(&state, &user, parse_uuid(&id, "project")?).await?;
    let key_id = parse_uuid(&key_id, "api key")?;
    let res = sqlx::query(
        "UPDATE project_api_keys SET revoked_at = now() WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL",
    )
    .bind(key_id)
    .bind(p.id)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::NotFound("api key"));
    }
    activity::record(
        &state.db,
        Some(user.id),
        "api_key.revoked",
        Some(p.slug),
        json!({ "key_id": key_id }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// Key-authenticated: the project this key belongs to.
pub async fn key_project(
    State(state): State<AppState>,
    key: ProjectKey,
) -> ApiResult<Json<Project>> {
    let p: Project = sqlx::query_as(
        "SELECT id, owner_id, name, slug, description, created_at, updated_at FROM projects WHERE id = $1",
    )
    .bind(key.project_id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(p))
}

#[derive(Deserialize)]
pub struct PublishIn {
    event: String,
    #[serde(default)]
    data: Value,
}

/// Key-authenticated: broadcast an event to every Live subscriber of the project.
pub async fn key_publish(
    State(state): State<AppState>,
    key: ProjectKey,
    ApiJson(body): ApiJson<PublishIn>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    Validator::new()
        .check(
            valid_event_name(&body.event),
            "event",
            "must be 1-64 chars of [a-z0-9._:-] and not start with 'project.'",
        )
        .check(
            body.data.to_string().len() <= 8 * 1024,
            "data",
            "must serialize to at most 8 KiB",
        )
        .finish()?;
    let delivered = state.live.publish_event(
        key.project_id,
        &body.event,
        body.data,
        json!({ "kind": "api_key", "key_id": key.key_id, "name": key.name }),
    );
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({ "delivered_to": delivered })),
    ))
}
