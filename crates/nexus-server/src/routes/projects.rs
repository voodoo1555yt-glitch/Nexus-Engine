//! NEXUS API: project CRUD. Members see only their own projects; admins see all.

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::{
    activity,
    auth::AuthUser,
    error::{ApiError, ApiResult},
    state::AppState,
    validate::{clean_text, is_valid_slug, slugify, ApiJson, Validator},
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Project {
    pub id: Uuid,
    pub owner_id: Uuid,
    pub name: String,
    pub slug: String,
    pub description: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const COLS: &str = "id, owner_id, name, slug, description, created_at, updated_at";

#[derive(Deserialize)]
pub struct ListQuery {
    limit: Option<i64>,
    offset: Option<i64>,
    q: Option<String>,
}

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let limit = q.limit.unwrap_or(50);
    let offset = q.offset.unwrap_or(0);
    Validator::new()
        .check(
            (1..=100).contains(&limit),
            "limit",
            "must be between 1 and 100",
        )
        .check(offset >= 0, "offset", "must be >= 0")
        .finish()?;
    let search = q.q.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let pattern = search.map(|s| {
        format!(
            "%{}%",
            s.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        )
    });
    let owner_filter: Option<Uuid> = if user.is_admin() { None } else { Some(user.id) };

    let where_sql = "WHERE ($1::uuid IS NULL OR owner_id = $1) AND ($2::text IS NULL OR name ILIKE $2 OR slug ILIKE $2)";
    let projects: Vec<Project> = sqlx::query_as(&format!(
        "SELECT {COLS} FROM projects {where_sql} ORDER BY created_at DESC, id LIMIT $3 OFFSET $4"
    ))
    .bind(owner_filter)
    .bind(&pattern)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    let (total,): (i64,) = sqlx::query_as(&format!("SELECT count(*) FROM projects {where_sql}"))
        .bind(owner_filter)
        .bind(&pattern)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(
        json!({ "data": projects, "total": total, "limit": limit, "offset": offset }),
    ))
}

#[derive(Deserialize)]
pub struct CreateIn {
    name: String,
    slug: Option<String>,
    description: Option<String>,
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    ApiJson(body): ApiJson<CreateIn>,
) -> ApiResult<(StatusCode, Json<Project>)> {
    let name = clean_text(&body.name);
    let slug = body
        .slug
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| slugify(&name));
    let description = clean_text(body.description.as_deref().unwrap_or(""));
    Validator::new()
        .check(
            !name.is_empty() && name.chars().count() <= 100,
            "name",
            "must be 1-100 characters",
        )
        .check(
            is_valid_slug(&slug),
            "slug",
            "must be 2-63 lowercase letters, digits or single hyphens",
        )
        .check(
            description.chars().count() <= 1000,
            "description",
            "must be at most 1000 characters",
        )
        .finish()?;

    let project: Project = sqlx::query_as(&format!(
        "INSERT INTO projects (owner_id, name, slug, description) VALUES ($1, $2, $3, $4) RETURNING {COLS}"
    ))
    .bind(user.id)
    .bind(&name)
    .bind(&slug)
    .bind(&description)
    .fetch_one(&state.db)
    .await
    .map_err(|e| match ApiError::from(e) {
        ApiError::Conflict(_) => ApiError::Conflict(format!("you already have a project with slug '{slug}'")),
        other => other,
    })?;
    activity::record(
        &state.db,
        Some(user.id),
        "project.created",
        Some(project.slug.clone()),
        json!({ "project_id": project.id }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(project)))
}

/// Fetch a project the caller may access. Returns 404 (not 403) for other
/// users' projects so that IDs cannot be probed.
pub(crate) async fn load_accessible(
    state: &AppState,
    user: &AuthUser,
    id: Uuid,
) -> ApiResult<Project> {
    let p: Option<Project> = sqlx::query_as(&format!("SELECT {COLS} FROM projects WHERE id = $1"))
        .bind(id)
        .fetch_optional(&state.db)
        .await?;
    match p {
        Some(p) if p.owner_id == user.id || user.is_admin() => Ok(p),
        _ => Err(ApiError::NotFound("project")),
    }
}

fn parse_id(id: &str) -> ApiResult<Uuid> {
    crate::validate::parse_uuid(id, "project")
}

pub async fn get_one(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Project>> {
    Ok(Json(load_accessible(&state, &user, parse_id(&id)?).await?))
}

#[derive(Deserialize)]
pub struct UpdateIn {
    name: Option<String>,
    description: Option<String>,
}

pub async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    ApiJson(body): ApiJson<UpdateIn>,
) -> ApiResult<Json<Project>> {
    let existing = load_accessible(&state, &user, parse_id(&id)?).await?;
    let name = body
        .name
        .as_deref()
        .map(clean_text)
        .unwrap_or(existing.name);
    let description = body
        .description
        .as_deref()
        .map(clean_text)
        .unwrap_or(existing.description);
    Validator::new()
        .check(
            !name.is_empty() && name.chars().count() <= 100,
            "name",
            "must be 1-100 characters",
        )
        .check(
            description.chars().count() <= 1000,
            "description",
            "must be at most 1000 characters",
        )
        .finish()?;
    let p: Project = sqlx::query_as(&format!(
        "UPDATE projects SET name = $1, description = $2, updated_at = now() WHERE id = $3 RETURNING {COLS}"
    ))
    .bind(&name)
    .bind(&description)
    .bind(existing.id)
    .fetch_one(&state.db)
    .await?;
    activity::record(
        &state.db,
        Some(user.id),
        "project.updated",
        Some(p.slug.clone()),
        json!({ "project_id": p.id }),
    )
    .await;
    state.live.publish_event(
        p.id,
        "project.updated",
        json!(p),
        json!({ "kind": "system", "user_id": user.id }),
    );
    Ok(Json(p))
}

pub async fn delete(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let p = load_accessible(&state, &user, parse_id(&id)?).await?;
    sqlx::query("DELETE FROM projects WHERE id = $1")
        .bind(p.id)
        .execute(&state.db)
        .await?;
    activity::record(
        &state.db,
        Some(user.id),
        "project.deleted",
        Some(p.slug.clone()),
        json!({ "project_id": p.id }),
    )
    .await;
    state.live.publish_event(
        p.id,
        "project.deleted",
        json!({ "id": p.id, "slug": p.slug }),
        json!({ "kind": "system", "user_id": user.id }),
    );
    Ok(StatusCode::NO_CONTENT)
}
