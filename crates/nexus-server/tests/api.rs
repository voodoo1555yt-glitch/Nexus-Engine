//! Integration tests: exercise the real router against a real PostgreSQL.
//!
//! Requires `TEST_DATABASE_URL` pointing at a database whose role has
//! CREATEDB; each test creates (and drops) its own isolated database.

use axum::{body::Body, http::Request, Router};
use http_body_util::BodyExt;
use nexus_server::{build_app, state::connect_and_migrate, AppState, Config};
use serde_json::{json, Value};
use sqlx::{Connection, PgConnection};
use tower::ServiceExt;

struct Ctx {
    app: Router,
    admin_url: String,
    db_name: String,
    state: AppState,
}

fn base_url() -> String {
    std::env::var("TEST_DATABASE_URL").expect(
        "TEST_DATABASE_URL must be set, e.g. postgres://nexus:password@localhost/nexus_test (role needs CREATEDB)",
    )
}

impl Ctx {
    async fn new() -> Self {
        let admin_url = base_url();
        let db_name = format!("nexus_t_{}", uuid::Uuid::new_v4().simple());
        let mut conn = PgConnection::connect(&admin_url)
            .await
            .expect("connect to TEST_DATABASE_URL");
        sqlx::query(&format!("CREATE DATABASE {db_name}"))
            .execute(&mut conn)
            .await
            .unwrap();
        conn.close().await.ok();
        let (prefix, _) = admin_url.rsplit_once('/').unwrap();
        let url = format!("{prefix}/{db_name}");
        let config = Config::for_tests(url);
        let pool = connect_and_migrate(&config).await.expect("migrate");
        let state = AppState::new(pool, config);
        Ctx {
            app: build_app(state.clone()),
            admin_url,
            db_name,
            state,
        }
    }

    async fn cleanup(self) {
        self.state.db.close().await;
        let mut conn = PgConnection::connect(&self.admin_url).await.unwrap();
        sqlx::query(&format!(
            "DROP DATABASE IF EXISTS {} WITH (FORCE)",
            self.db_name
        ))
        .execute(&mut conn)
        .await
        .ok();
    }

    async fn req(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (u16, Value) {
        let mut b = Request::builder().method(method).uri(path);
        if let Some(t) = token {
            b = b.header("authorization", format!("Bearer {t}"));
        }
        let req = match body {
            Some(v) => b
                .header("content-type", "application/json")
                .body(Body::from(v.to_string()))
                .unwrap(),
            None => b.body(Body::empty()).unwrap(),
        };
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status().as_u16();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let v = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap_or(Value::Null)
        };
        (status, v)
    }

    async fn register(&self, email: &str) -> (String, Value) {
        let (s, v) = self
            .req(
                "POST",
                "/api/v1/auth/register",
                None,
                Some(json!({ "email": email, "password": "s3cure-passphrase" })),
            )
            .await;
        assert_eq!(s, 201, "register failed: {v}");
        (v["token"].as_str().unwrap().to_string(), v["user"].clone())
    }
}

#[tokio::test]
async fn health_reports_database_up() {
    let ctx = Ctx::new().await;
    let (s, v) = ctx.req("GET", "/health", None, None).await;
    assert_eq!(s, 200);
    assert_eq!(v["status"], "ok");
    assert_eq!(v["database"]["status"], "up");
    ctx.cleanup().await;
}

#[tokio::test]
async fn health_reports_database_down_when_pool_closed() {
    let ctx = Ctx::new().await;
    ctx.state.db.close().await;
    let (s, v) = ctx.req("GET", "/health", None, None).await;
    assert_eq!(s, 503);
    assert_eq!(v["status"], "degraded");
    assert_eq!(v["database"]["status"], "down");
    ctx.cleanup().await;
}

#[tokio::test]
async fn register_login_me_logout() {
    let ctx = Ctx::new().await;
    let (token, user) = ctx.register("Alice@Example.com").await;
    assert_eq!(user["email"], "alice@example.com");
    assert_eq!(user["role"], "admin", "first user is bootstrap admin");
    assert!(user.get("password_hash").is_none());

    let (s, v) = ctx.req("GET", "/api/v1/auth/me", Some(&token), None).await;
    assert_eq!(s, 200);
    assert_eq!(v["email"], "alice@example.com");

    // Duplicate email (case-insensitive)
    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/auth/register",
            None,
            Some(json!({"email":"ALICE@example.com","password":"s3cure-passphrase"})),
        )
        .await;
    assert_eq!(s, 409);
    assert_eq!(v["error"]["code"], "conflict");

    // Wrong password
    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({"email":"alice@example.com","password":"wrong-password-1"})),
        )
        .await;
    assert_eq!(s, 401);
    assert_eq!(v["error"]["code"], "invalid_credentials");

    // Unknown user gives the same error
    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({"email":"nobody@example.com","password":"whatever-123"})),
        )
        .await;
    assert_eq!(s, 401);
    assert_eq!(v["error"]["code"], "invalid_credentials");

    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({"email":"alice@example.com","password":"s3cure-passphrase"})),
        )
        .await;
    assert_eq!(s, 200);
    let token2 = v["token"].as_str().unwrap().to_string();
    assert_ne!(token, token2);

    let (s, _) = ctx
        .req("POST", "/api/v1/auth/logout", Some(&token2), None)
        .await;
    assert_eq!(s, 204);
    let (s, _) = ctx.req("GET", "/api/v1/auth/me", Some(&token2), None).await;
    assert_eq!(s, 401, "revoked token must not work");
    let (s, _) = ctx.req("GET", "/api/v1/auth/me", Some(&token), None).await;
    assert_eq!(s, 200, "other session unaffected");

    // Tokens are stored hashed, never in plaintext.
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM sessions WHERE token_hash = $1")
        .bind(&token)
        .fetch_one(&ctx.state.db)
        .await
        .unwrap();
    assert_eq!(n, 0);
    ctx.cleanup().await;
}

#[tokio::test]
async fn registration_validation_errors_are_structured() {
    let ctx = Ctx::new().await;
    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/auth/register",
            None,
            Some(json!({"email":"not-an-email","password":"short"})),
        )
        .await;
    assert_eq!(s, 422);
    assert_eq!(v["error"]["code"], "validation_error");
    assert!(v["error"]["details"]["email"].is_string());
    assert!(v["error"]["details"]["password"].is_string());

    let res = ctx
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/register")
                .header("content-type", "application/json")
                .body(Body::from("{not json"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 400);
    ctx.cleanup().await;
}

#[tokio::test]
async fn unauthenticated_and_malformed_tokens_rejected() {
    let ctx = Ctx::new().await;
    let (s, v) = ctx.req("GET", "/api/v1/projects", None, None).await;
    assert_eq!(s, 401);
    assert_eq!(v["error"]["code"], "unauthorized");
    let (s, _) = ctx
        .req("GET", "/api/v1/projects", Some("garbage"), None)
        .await;
    assert_eq!(s, 401);
    let fake = format!("nxs_{}", "0".repeat(64));
    let (s, _) = ctx.req("GET", "/api/v1/projects", Some(&fake), None).await;
    assert_eq!(s, 401);
    ctx.cleanup().await;
}

#[tokio::test]
async fn project_crud_and_isolation() {
    let ctx = Ctx::new().await;
    let (admin, _) = ctx.register("admin@example.com").await;
    let (bob, bob_user) = ctx.register("bob@example.com").await;
    let (carol, _) = ctx.register("carol@example.com").await;
    assert_eq!(bob_user["role"], "member");

    let (s, p) = ctx
        .req(
            "POST",
            "/api/v1/projects",
            Some(&bob),
            Some(json!({"name":"Arena Shooter","description":"multiplayer"})),
        )
        .await;
    assert_eq!(s, 201, "{p}");
    assert_eq!(p["slug"], "arena-shooter");
    let id = p["id"].as_str().unwrap().to_string();

    // Duplicate slug for same owner -> 409
    let (s, _) = ctx
        .req(
            "POST",
            "/api/v1/projects",
            Some(&bob),
            Some(json!({"name":"Arena Shooter"})),
        )
        .await;
    assert_eq!(s, 409);
    // Same slug for a different owner is fine
    let (s, _) = ctx
        .req(
            "POST",
            "/api/v1/projects",
            Some(&carol),
            Some(json!({"name":"Arena Shooter"})),
        )
        .await;
    assert_eq!(s, 201);

    // Validation
    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/projects",
            Some(&bob),
            Some(json!({"name":"", "slug":"Bad Slug"})),
        )
        .await;
    assert_eq!(s, 422);
    assert!(v["error"]["details"]["name"].is_string());
    assert!(v["error"]["details"]["slug"].is_string());

    // Read / list
    let (s, v) = ctx
        .req("GET", &format!("/api/v1/projects/{id}"), Some(&bob), None)
        .await;
    assert_eq!(s, 200);
    assert_eq!(v["name"], "Arena Shooter");
    let (_, v) = ctx.req("GET", "/api/v1/projects", Some(&bob), None).await;
    assert_eq!(v["total"], 1);
    let (_, v) = ctx
        .req("GET", "/api/v1/projects?q=arena", Some(&admin), None)
        .await;
    assert_eq!(v["total"], 2, "admin sees all projects");
    let (s, _) = ctx
        .req("GET", "/api/v1/projects?limit=1000", Some(&bob), None)
        .await;
    assert_eq!(s, 422);

    // Isolation: carol cannot see/modify/delete bob's project
    let (s, _) = ctx
        .req("GET", &format!("/api/v1/projects/{id}"), Some(&carol), None)
        .await;
    assert_eq!(s, 404);
    let (s, _) = ctx
        .req(
            "PATCH",
            &format!("/api/v1/projects/{id}"),
            Some(&carol),
            Some(json!({"name":"pwned"})),
        )
        .await;
    assert_eq!(s, 404);
    let (s, _) = ctx
        .req(
            "DELETE",
            &format!("/api/v1/projects/{id}"),
            Some(&carol),
            None,
        )
        .await;
    assert_eq!(s, 404);

    // Update
    let (s, v) = ctx
        .req(
            "PATCH",
            &format!("/api/v1/projects/{id}"),
            Some(&bob),
            Some(json!({"description":"updated"})),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(v["description"], "updated");
    assert_eq!(v["name"], "Arena Shooter");

    // Bad id
    let (s, _) = ctx
        .req("GET", "/api/v1/projects/not-a-uuid", Some(&bob), None)
        .await;
    assert_eq!(s, 404);

    // Delete
    let (s, _) = ctx
        .req(
            "DELETE",
            &format!("/api/v1/projects/{id}"),
            Some(&bob),
            None,
        )
        .await;
    assert_eq!(s, 204);
    let (s, _) = ctx
        .req("GET", &format!("/api/v1/projects/{id}"), Some(&bob), None)
        .await;
    assert_eq!(s, 404);

    // Activity captured, scoped per user
    let (s, v) = ctx.req("GET", "/api/v1/activity", Some(&bob), None).await;
    assert_eq!(s, 200);
    let actions: Vec<&str> = v["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["action"].as_str().unwrap())
        .collect();
    assert!(actions.contains(&"project.created"));
    assert!(actions.contains(&"project.deleted"));
    assert!(v["data"]
        .as_array()
        .unwrap()
        .iter()
        .all(|a| a["user_email"] == "bob@example.com"));
    ctx.cleanup().await;
}

#[tokio::test]
async fn admin_only_endpoints() {
    let ctx = Ctx::new().await;
    let (admin, _) = ctx.register("root@example.com").await;
    let (member, _) = ctx.register("member@example.com").await;
    let (s, v) = ctx.req("GET", "/api/v1/users", Some(&member), None).await;
    assert_eq!(s, 403);
    assert_eq!(v["error"]["code"], "forbidden");
    let (s, v) = ctx.req("GET", "/api/v1/users", Some(&admin), None).await;
    assert_eq!(s, 200);
    assert_eq!(v["data"].as_array().unwrap().len(), 2);
    ctx.cleanup().await;
}

#[tokio::test]
async fn system_database_and_info() {
    let ctx = Ctx::new().await;
    let (t, _) = ctx.register("ops@example.com").await;
    let (s, _) = ctx.req("GET", "/api/v1/system/database", None, None).await;
    assert_eq!(s, 401);
    let (s, v) = ctx
        .req("GET", "/api/v1/system/database", Some(&t), None)
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["tables"]["users"], 1);
    assert_eq!(v["migrations"][0]["version"], 1);
    let (s, v) = ctx.req("GET", "/api/v1/system/info", Some(&t), None).await;
    assert_eq!(s, 200);
    assert_eq!(v["allow_registration"], true);
    ctx.cleanup().await;
}

#[tokio::test]
async fn change_password_revokes_other_sessions() {
    let ctx = Ctx::new().await;
    let (t1, _) = ctx.register("pw@example.com").await;
    let (_, v) = ctx
        .req(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({"email":"pw@example.com","password":"s3cure-passphrase"})),
        )
        .await;
    let t2 = v["token"].as_str().unwrap().to_string();
    let (s, _) = ctx
        .req(
            "POST",
            "/api/v1/auth/password",
            Some(&t1),
            Some(json!({"current_password":"bad","new_password":"another-pass-42"})),
        )
        .await;
    assert_eq!(s, 422);
    let (s, _) = ctx
        .req(
            "POST",
            "/api/v1/auth/password",
            Some(&t1),
            Some(json!({"current_password":"s3cure-passphrase","new_password":"another-pass-42"})),
        )
        .await;
    assert_eq!(s, 204);
    assert_eq!(
        ctx.req("GET", "/api/v1/auth/me", Some(&t1), None).await.0,
        200
    );
    assert_eq!(
        ctx.req("GET", "/api/v1/auth/me", Some(&t2), None).await.0,
        401
    );
    let (s, _) = ctx
        .req(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({"email":"pw@example.com","password":"another-pass-42"})),
        )
        .await;
    assert_eq!(s, 200);
    ctx.cleanup().await;
}

#[tokio::test]
async fn unknown_api_route_is_structured_404() {
    let ctx = Ctx::new().await;
    let (s, v) = ctx.req("GET", "/api/v1/nope", None, None).await;
    assert_eq!(s, 404);
    assert_eq!(v["error"]["code"], "not_found");
    ctx.cleanup().await;
}
