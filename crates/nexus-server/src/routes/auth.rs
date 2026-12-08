use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::{
    activity,
    auth::{generate_token, hash_password, verify_password, AuthUser, ClientIp, DUMMY_HASH},
    error::{ApiError, ApiResult},
    state::AppState,
    validate::{clean_text, is_valid_email, parse_uuid, password_problem, ApiJson, Validator},
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct UserOut {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub role: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct AuthResponse {
    token: String,
    token_type: &'static str,
    expires_at: DateTime<Utc>,
    user: UserOut,
}

#[derive(Deserialize)]
pub struct RegisterIn {
    email: String,
    password: String,
    display_name: Option<String>,
}

#[derive(Deserialize)]
pub struct LoginIn {
    email: String,
    password: String,
}

async fn issue_session(state: &AppState, user: UserOut) -> ApiResult<AuthResponse> {
    let (token, hash) = generate_token();
    let expires_at = Utc::now()
        + chrono::Duration::from_std(state.config.token_ttl).unwrap_or(chrono::Duration::hours(24));
    sqlx::query("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)")
        .bind(user.id)
        .bind(hash)
        .bind(expires_at)
        .execute(&state.db)
        .await?;
    // Opportunistic cleanup of expired sessions.
    let _ = sqlx::query("DELETE FROM sessions WHERE expires_at < now()")
        .execute(&state.db)
        .await;
    Ok(AuthResponse {
        token,
        token_type: "Bearer",
        expires_at,
        user,
    })
}

pub async fn register(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    ApiJson(body): ApiJson<RegisterIn>,
) -> ApiResult<(StatusCode, Json<AuthResponse>)> {
    state.auth_limiter.check(ip)?;
    if !state.config.allow_registration {
        return Err(ApiError::Forbidden(
            "registration is disabled on this server".into(),
        ));
    }
    let email = body.email.trim().to_lowercase();
    let display_name = clean_text(body.display_name.as_deref().unwrap_or(""));
    let display_name = if display_name.is_empty() {
        email.split('@').next().unwrap_or("user").to_string()
    } else {
        display_name
    };
    let pw_problem = password_problem(&body.password);
    Validator::new()
        .check(
            is_valid_email(&email),
            "email",
            "must be a valid email address",
        )
        .check(pw_problem.is_none(), "password", pw_problem.unwrap_or(""))
        .check(
            display_name.chars().count() <= 80,
            "display_name",
            "must be at most 80 characters",
        )
        .finish()?;

    let hash = hash_password(body.password).await?;
    let mut tx = state.db.begin().await?;
    // Serialise first-user detection so exactly one bootstrap admin is created.
    sqlx::query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM users")
        .fetch_one(&mut *tx)
        .await?;
    let role = if count == 0 { "admin" } else { "member" };
    let user: UserOut = sqlx::query_as(
        "INSERT INTO users (email, display_name, password_hash, role) VALUES ($1, $2, $3, $4)
         RETURNING id, email, display_name, role, created_at",
    )
    .bind(&email)
    .bind(&display_name)
    .bind(&hash)
    .bind(role)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| match ApiError::from(e) {
        ApiError::Conflict(_) => {
            ApiError::Conflict("an account with this email already exists".into())
        }
        other => other,
    })?;
    tx.commit().await?;

    activity::record(
        &state.db,
        Some(user.id),
        "user.registered",
        Some(email.clone()),
        json!({ "role": role }),
    )
    .await;
    let resp = issue_session(&state, user).await?;
    Ok((StatusCode::CREATED, Json(resp)))
}

pub async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    ApiJson(body): ApiJson<LoginIn>,
) -> ApiResult<Json<AuthResponse>> {
    state.auth_limiter.check(ip)?;
    let email = body.email.trim().to_lowercase();
    if email.is_empty() || body.password.is_empty() || body.password.len() > 1024 {
        return Err(ApiError::InvalidCredentials);
    }
    let row: Option<(Uuid, String, String, String, DateTime<Utc>, String)> = sqlx::query_as(
        "SELECT id, email, display_name, role, created_at, password_hash FROM users WHERE lower(email) = $1",
    )
    .bind(&email)
    .fetch_optional(&state.db)
    .await?;

    let Some((id, email, display_name, role, created_at, hash)) = row else {
        // Spend comparable time to avoid leaking which emails exist.
        let _ = verify_password(body.password, DUMMY_HASH.to_string()).await;
        activity::record(&state.db, None, "auth.login_failed", Some(email), json!({})).await;
        return Err(ApiError::InvalidCredentials);
    };
    if !verify_password(body.password, hash).await? {
        activity::record(
            &state.db,
            Some(id),
            "auth.login_failed",
            Some(email),
            json!({}),
        )
        .await;
        return Err(ApiError::InvalidCredentials);
    }
    activity::record(
        &state.db,
        Some(id),
        "auth.login",
        Some(email.clone()),
        json!({}),
    )
    .await;
    let user = UserOut {
        id,
        email,
        display_name,
        role,
        created_at,
    };
    Ok(Json(issue_session(&state, user).await?))
}

pub async fn logout(State(state): State<AppState>, user: AuthUser) -> ApiResult<StatusCode> {
    sqlx::query("DELETE FROM sessions WHERE id = $1")
        .bind(user.session_id)
        .execute(&state.db)
        .await?;
    activity::record(&state.db, Some(user.id), "auth.logout", None, json!({})).await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn logout_all(
    State(state): State<AppState>,
    user: AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let res = sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(user.id)
        .execute(&state.db)
        .await?;
    activity::record(
        &state.db,
        Some(user.id),
        "auth.logout_all",
        None,
        json!({ "revoked": res.rows_affected() }),
    )
    .await;
    Ok(Json(json!({ "revoked_sessions": res.rows_affected() })))
}

pub async fn me(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<UserOut>> {
    let u: UserOut =
        sqlx::query_as("SELECT id, email, display_name, role, created_at FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&state.db)
            .await?;
    Ok(Json(u))
}

#[derive(Deserialize)]
pub struct ChangePasswordIn {
    current_password: String,
    new_password: String,
}

/// Change password. Revokes every other session of the user.
pub async fn change_password(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    user: AuthUser,
    ApiJson(body): ApiJson<ChangePasswordIn>,
) -> ApiResult<StatusCode> {
    state.auth_limiter.check(ip)?;
    let problem = password_problem(&body.new_password);
    Validator::new()
        .check(problem.is_none(), "new_password", problem.unwrap_or(""))
        .finish()?;
    let (hash,): (String,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1")
        .bind(user.id)
        .fetch_one(&state.db)
        .await?;
    if !verify_password(body.current_password, hash).await? {
        return Err(ApiError::field("current_password", "is incorrect"));
    }
    let new_hash = hash_password(body.new_password).await?;
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2")
        .bind(new_hash)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND id <> $2")
        .bind(user.id)
        .bind(user.session_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    activity::record(
        &state.db,
        Some(user.id),
        "auth.password_changed",
        None,
        json!({}),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// Admin only: list users.
pub async fn list_users(
    State(state): State<AppState>,
    user: AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    user.require_admin()?;
    let users: Vec<UserOut> = sqlx::query_as(
        "SELECT id, email, display_name, role, created_at FROM users ORDER BY created_at",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "data": users })))
}

#[derive(Deserialize)]
pub struct UpdateUserIn {
    role: String,
}

/// Admin only: change a user's role. Admins cannot change their own role (prevents lock-out).
pub async fn update_user(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    ApiJson(body): ApiJson<UpdateUserIn>,
) -> ApiResult<Json<UserOut>> {
    user.require_admin()?;
    let id = parse_uuid(&id, "user")?;
    Validator::new()
        .check(
            body.role == "admin" || body.role == "member",
            "role",
            "must be 'admin' or 'member'",
        )
        .finish()?;
    if id == user.id {
        return Err(ApiError::Forbidden(
            "you cannot change your own role".into(),
        ));
    }
    let u: UserOut = sqlx::query_as(
        "UPDATE users SET role = $1, updated_at = now() WHERE id = $2
         RETURNING id, email, display_name, role, created_at",
    )
    .bind(&body.role)
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound("user"))?;
    activity::record(
        &state.db,
        Some(user.id),
        "user.role_changed",
        Some(u.email.clone()),
        json!({ "role": body.role }),
    )
    .await;
    Ok(Json(u))
}

/// Admin only: delete a user (their sessions, projects and keys cascade).
pub async fn delete_user(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    user.require_admin()?;
    let id = parse_uuid(&id, "user")?;
    if id == user.id {
        return Err(ApiError::Forbidden(
            "you cannot delete your own account here".into(),
        ));
    }
    let email: Option<String> =
        sqlx::query_scalar("DELETE FROM users WHERE id = $1 RETURNING email")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let email = email.ok_or(ApiError::NotFound("user"))?;
    activity::record(
        &state.db,
        Some(user.id),
        "user.deleted",
        Some(email),
        json!({ "user_id": id }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}
