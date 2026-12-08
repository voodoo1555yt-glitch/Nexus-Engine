mod auth;
mod projects;
mod system;

use axum::{
    routing::{get, post},
    Router,
};

use crate::{error::ApiError, state::AppState};

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/status", get(system::health))
        .route("/auth/register", post(auth::register))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/logout-all", post(auth::logout_all))
        .route("/auth/me", get(auth::me))
        .route("/auth/password", post(auth::change_password))
        .route("/projects", get(projects::list).post(projects::create))
        .route(
            "/projects/{id}",
            get(projects::get_one)
                .patch(projects::update)
                .delete(projects::delete),
        )
        .route("/activity", get(system::activity))
        .route("/users", get(auth::list_users))
        .route("/system/database", get(system::database))
        .route("/system/info", get(system::info))
        .fallback(|| async { ApiError::NotFound("route") });

    Router::new()
        .route("/health", get(system::health))
        .nest("/api/v1", api)
        .with_state(state)
}
