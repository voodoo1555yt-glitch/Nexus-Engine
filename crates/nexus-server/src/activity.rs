//! Activity log: an append-only audit trail of user actions.

use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

/// Record an activity entry. Failures are logged but never fail the request.
pub async fn record(
    db: &PgPool,
    user_id: Option<Uuid>,
    action: &str,
    target: Option<String>,
    metadata: Value,
) {
    let res = sqlx::query(
        "INSERT INTO activity (user_id, action, target, metadata) VALUES ($1, $2, $3, $4)",
    )
    .bind(user_id)
    .bind(action)
    .bind(target)
    .bind(metadata)
    .execute(db)
    .await;
    if let Err(e) = res {
        tracing::warn!(error = %e, action, "failed to record activity");
    }
}
