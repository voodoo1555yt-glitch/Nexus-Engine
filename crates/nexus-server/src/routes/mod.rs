mod auth;
mod keys;
pub(crate) mod projects;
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
        .route(
            "/users/{id}",
            axum::routing::patch(auth::update_user).delete(auth::delete_user),
        )
        .route("/projects/{id}/keys", get(keys::list).post(keys::create))
        .route(
            "/projects/{id}/keys/{key_id}",
            axum::routing::delete(keys::revoke),
        )
        .route("/key/project", get(keys::key_project))
        .route("/key/events", post(keys::key_publish))
        .route("/live", get(crate::live::ws_handler))
        .route("/live/stats", get(system::live_stats))
        .route("/openapi.json", get(system::openapi))
        .route("/system/database", get(system::database))
        .route("/system/info", get(system::info))
        .fallback(|| async { ApiError::NotFound("route") });

    let mut root = Router::new()
        .route("/health", get(system::health))
        .nest("/api/v1", api);
    if state.config.metrics_enabled {
        root = root.route("/metrics", get(crate::metrics::render));
    }
    root.with_state(state)
}
