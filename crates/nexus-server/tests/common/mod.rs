#![allow(dead_code)]
use axum::{body::Body, http::Request, Router};
use http_body_util::BodyExt;
use nexus_server::{build_app, state::connect_and_migrate, AppState, Config};
use serde_json::{json, Value};
use sqlx::{Connection, PgConnection};
pub use tower::ServiceExt;

pub struct Ctx {
    pub app: Router,
    admin_url: String,
    db_name: String,
    pub state: AppState,
}
fn base_url() -> String {
    std::env::var("TEST_DATABASE_URL").expect(
        "TEST_DATABASE_URL must be set, e.g. postgres://nexus:password@localhost/nexus_test (role needs CREATEDB)",
    )
}

impl Ctx {
    /// Serve the app on a real TCP socket (needed for WebSockets).
    pub async fn serve(&self) -> std::net::SocketAddr {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = self.app.clone();
        tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            .unwrap();
        });
        addr
    }

    pub async fn raw(&self, req: Request<Body>) -> axum::response::Response {
        self.app.clone().oneshot(req).await.unwrap()
    }

    pub async fn new() -> Self {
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

    pub async fn cleanup(self) {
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

    pub async fn req(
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

    pub async fn register(&self, email: &str) -> (String, Value) {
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
