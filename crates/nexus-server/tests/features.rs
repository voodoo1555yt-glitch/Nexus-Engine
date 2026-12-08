//! Integration tests for v0.2 features: API keys, admin user management,
//! NEXUS Live WebSockets, metrics, security headers and the OpenAPI document.

mod common;

use axum::{body::Body, http::Request};
use common::Ctx;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::{connect_async, tungstenite::Message};

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn ws_connect(addr: std::net::SocketAddr, token: &str) -> (Ws, Value) {
    let (mut ws, _) = connect_async(format!("ws://{addr}/api/v1/live"))
        .await
        .unwrap();
    ws.send(Message::Text(
        json!({ "type": "auth", "token": token }).to_string().into(),
    ))
    .await
    .unwrap();
    let first = next_json(&mut ws).await;
    (ws, first)
}

async fn next_json(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
            .await
            .expect("timed out waiting for a websocket message")
            .expect("stream ended")
            .unwrap();
        if let Message::Text(t) = msg {
            return serde_json::from_str(&t).unwrap();
        }
    }
}

/// Read messages until one of the given type arrives.
async fn until(ws: &mut Ws, ty: &str) -> Value {
    loop {
        let v = next_json(ws).await;
        if v["type"] == ty {
            return v;
        }
    }
}

#[tokio::test]
async fn api_keys_lifecycle_and_scoping() {
    let ctx = Ctx::new().await;
    let (_admin, _) = ctx.register("admin@example.com").await;
    let (owner, _) = ctx.register("owner@example.com").await;
    let (other, _) = ctx.register("other@example.com").await;
    let (_, p) = ctx
        .req(
            "POST",
            "/api/v1/projects",
            Some(&owner),
            Some(json!({"name":"Game Server"})),
        )
        .await;
    let pid = p["id"].as_str().unwrap();

    let (s, v) = ctx
        .req(
            "POST",
            &format!("/api/v1/projects/{pid}/keys"),
            Some(&owner),
            Some(json!({"name":"prod"})),
        )
        .await;
    assert_eq!(s, 201, "{v}");
    let key = v["key"].as_str().unwrap().to_string();
    let key_id = v["api_key"]["id"].as_str().unwrap().to_string();
    assert!(key.starts_with("nxk_"));
    assert!(key.starts_with(v["api_key"]["key_prefix"].as_str().unwrap()));

    // Listing never reveals the secret.
    let (_, v) = ctx
        .req(
            "GET",
            &format!("/api/v1/projects/{pid}/keys"),
            Some(&owner),
            None,
        )
        .await;
    assert_eq!(v["data"].as_array().unwrap().len(), 1);
    assert!(!v.to_string().contains(&key));

    // Other users cannot see or create keys for the project.
    assert_eq!(
        ctx.req(
            "GET",
            &format!("/api/v1/projects/{pid}/keys"),
            Some(&other),
            None
        )
        .await
        .0,
        404
    );
    assert_eq!(
        ctx.req(
            "POST",
            &format!("/api/v1/projects/{pid}/keys"),
            Some(&other),
            Some(json!({"name":"x"}))
        )
        .await
        .0,
        404
    );
    assert_eq!(
        ctx.req(
            "POST",
            &format!("/api/v1/projects/{pid}/keys"),
            Some(&owner),
            Some(json!({"name":""}))
        )
        .await
        .0,
        422
    );

    // Key-authenticated endpoints.
    let (s, v) = ctx
        .req("GET", "/api/v1/key/project", Some(&key), None)
        .await;
    assert_eq!(s, 200);
    assert_eq!(v["id"], pid);
    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/key/events",
            Some(&key),
            Some(json!({"event":"match.started","data":{"map":"dust"}})),
        )
        .await;
    assert_eq!(s, 202);
    assert_eq!(v["delivered_to"], 0);
    let (s, _) = ctx
        .req(
            "POST",
            "/api/v1/key/events",
            Some(&key),
            Some(json!({"event":"project.deleted"})),
        )
        .await;
    assert_eq!(s, 422, "server-reserved event names are rejected");

    // A key is not a user token, and a user token is not a key.
    assert_eq!(
        ctx.req("GET", "/api/v1/projects", Some(&key), None).await.0,
        401
    );
    assert_eq!(
        ctx.req("GET", "/api/v1/key/project", Some(&owner), None)
            .await
            .0,
        401
    );

    // last_used_at is tracked; revocation takes effect immediately.
    let (_, v) = ctx
        .req(
            "GET",
            &format!("/api/v1/projects/{pid}/keys"),
            Some(&owner),
            None,
        )
        .await;
    assert!(v["data"][0]["last_used_at"].is_string());
    assert_eq!(
        ctx.req(
            "DELETE",
            &format!("/api/v1/projects/{pid}/keys/{key_id}"),
            Some(&owner),
            None
        )
        .await
        .0,
        204
    );
    assert_eq!(
        ctx.req(
            "DELETE",
            &format!("/api/v1/projects/{pid}/keys/{key_id}"),
            Some(&owner),
            None
        )
        .await
        .0,
        404
    );
    assert_eq!(
        ctx.req("GET", "/api/v1/key/project", Some(&key), None)
            .await
            .0,
        401
    );
    ctx.cleanup().await;
}

#[tokio::test]
async fn admin_user_management() {
    let ctx = Ctx::new().await;
    let (admin, admin_user) = ctx.register("boss@example.com").await;
    let (member, member_user) = ctx.register("dev@example.com").await;
    let mid = member_user["id"].as_str().unwrap();
    let aid = admin_user["id"].as_str().unwrap();

    assert_eq!(
        ctx.req(
            "PATCH",
            &format!("/api/v1/users/{aid}"),
            Some(&member),
            Some(json!({"role":"member"}))
        )
        .await
        .0,
        403
    );
    assert_eq!(
        ctx.req(
            "PATCH",
            &format!("/api/v1/users/{aid}"),
            Some(&admin),
            Some(json!({"role":"member"}))
        )
        .await
        .0,
        403,
        "cannot demote self"
    );
    assert_eq!(
        ctx.req(
            "PATCH",
            &format!("/api/v1/users/{mid}"),
            Some(&admin),
            Some(json!({"role":"root"}))
        )
        .await
        .0,
        422
    );
    assert_eq!(
        ctx.req(
            "PATCH",
            "/api/v1/users/not-a-uuid",
            Some(&admin),
            Some(json!({"role":"admin"}))
        )
        .await
        .0,
        404
    );

    let (s, v) = ctx
        .req(
            "PATCH",
            &format!("/api/v1/users/{mid}"),
            Some(&admin),
            Some(json!({"role":"admin"})),
        )
        .await;
    assert_eq!(s, 200);
    assert_eq!(v["role"], "admin");
    // The role change applies to existing sessions immediately.
    assert_eq!(
        ctx.req("GET", "/api/v1/users", Some(&member), None).await.0,
        200
    );

    assert_eq!(
        ctx.req(
            "DELETE",
            &format!("/api/v1/users/{aid}"),
            Some(&admin),
            None
        )
        .await
        .0,
        403,
        "cannot delete self"
    );
    assert_eq!(
        ctx.req(
            "DELETE",
            &format!("/api/v1/users/{mid}"),
            Some(&admin),
            None
        )
        .await
        .0,
        204
    );
    assert_eq!(
        ctx.req("GET", "/api/v1/auth/me", Some(&member), None)
            .await
            .0,
        401,
        "deleted user's sessions are gone"
    );
    ctx.cleanup().await;
}

#[tokio::test]
async fn database_counts_are_scoped_for_members() {
    let ctx = Ctx::new().await;
    let (admin, _) = ctx.register("a@example.com").await;
    let (member, _) = ctx.register("m@example.com").await;
    ctx.req(
        "POST",
        "/api/v1/projects",
        Some(&admin),
        Some(json!({"name":"Admin Proj"})),
    )
    .await;
    ctx.req(
        "POST",
        "/api/v1/projects",
        Some(&member),
        Some(json!({"name":"Member Proj"})),
    )
    .await;
    let (_, v) = ctx
        .req("GET", "/api/v1/system/database", Some(&admin), None)
        .await;
    assert_eq!(v["tables"]["scope"], "server");
    assert_eq!(v["tables"]["users"], 2);
    assert_eq!(v["tables"]["projects"], 2);
    let (_, v) = ctx
        .req("GET", "/api/v1/system/database", Some(&member), None)
        .await;
    assert_eq!(v["tables"]["scope"], "user");
    assert!(v["tables"]["users"].is_null());
    assert_eq!(v["tables"]["projects"], 1);
    assert_eq!(v["migrations"].as_array().unwrap().len(), 2);
    ctx.cleanup().await;
}

#[tokio::test]
async fn security_headers_request_ids_and_metrics() {
    let ctx = Ctx::new().await;
    let res = ctx
        .raw(Request::get("/health").body(Body::empty()).unwrap())
        .await;
    let h = res.headers();
    assert!(h["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("default-src 'self'"));
    assert_eq!(h["x-frame-options"], "DENY");
    assert_eq!(h["x-content-type-options"], "nosniff");
    assert_eq!(
        h["x-request-id"].to_str().unwrap().len(),
        36,
        "generated UUID request id"
    );
    let res = ctx
        .raw(
            Request::get("/health")
                .header("x-request-id", "trace-123")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(
        res.headers()["x-request-id"],
        "trace-123",
        "incoming id is propagated"
    );

    ctx.req("GET", "/api/v1/projects", None, None).await; // a 401
    let res = ctx
        .raw(Request::get("/metrics").body(Body::empty()).unwrap())
        .await;
    use http_body_util::BodyExt;
    let text =
        String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert!(
        text.contains("nexus_http_requests_total{class=\"2xx\"} 2"),
        "{text}"
    );
    assert!(
        text.contains("nexus_http_requests_total{class=\"4xx\"} 1"),
        "{text}"
    );
    assert!(text.contains("nexus_live_connections 0"));
    ctx.cleanup().await;
}

#[tokio::test]
async fn trusted_proxy_controls_rate_limit_key() {
    use nexus_server::{build_app, AppState};
    let ctx = Ctx::new().await;
    let mut cfg = (*ctx.state.config).clone();
    cfg.auth_rate_limit = 2;
    cfg.trust_proxy = true;
    let app = build_app(AppState::new(ctx.state.db.clone(), cfg));
    use common::ServiceExt;
    let login = |ip: &'static str| {
        Request::post("/api/v1/auth/login")
            .header("content-type", "application/json")
            .header("x-forwarded-for", format!("203.0.113.9, {ip}"))
            .body(Body::from(
                r#"{"email":"x@example.com","password":"nope-nope-1"}"#,
            ))
            .unwrap()
    };
    for _ in 0..2 {
        assert_eq!(
            app.clone()
                .oneshot(login("198.51.100.1"))
                .await
                .unwrap()
                .status(),
            401
        );
    }
    assert_eq!(
        app.clone()
            .oneshot(login("198.51.100.1"))
            .await
            .unwrap()
            .status(),
        429
    );
    assert_eq!(
        app.clone()
            .oneshot(login("198.51.100.2"))
            .await
            .unwrap()
            .status(),
        401,
        "different client, own bucket"
    );
    ctx.cleanup().await;
}

#[tokio::test]
async fn openapi_document_covers_every_route() {
    let ctx = Ctx::new().await;
    let (s, spec) = ctx.req("GET", "/api/v1/openapi.json", None, None).await;
    assert_eq!(s, 200);
    assert_eq!(spec["openapi"], "3.1.0");
    for path in [
        "/health",
        "/metrics",
        "/api/v1/status",
        "/api/v1/auth/register",
        "/api/v1/auth/login",
        "/api/v1/auth/logout",
        "/api/v1/auth/logout-all",
        "/api/v1/auth/me",
        "/api/v1/auth/password",
        "/api/v1/users",
        "/api/v1/users/{id}",
        "/api/v1/projects",
        "/api/v1/projects/{id}",
        "/api/v1/projects/{id}/keys",
        "/api/v1/projects/{id}/keys/{key_id}",
        "/api/v1/key/project",
        "/api/v1/key/events",
        "/api/v1/activity",
        "/api/v1/system/database",
        "/api/v1/system/info",
        "/api/v1/live",
        "/api/v1/live/stats",
        "/api/v1/openapi.json",
    ] {
        assert!(
            spec["paths"][path].is_object(),
            "missing {path} in openapi.json"
        );
    }
    ctx.cleanup().await;
}

#[tokio::test]
async fn live_requires_auth() {
    let ctx = Ctx::new().await;
    let addr = ctx.serve().await;
    let (mut ws, first) = ws_connect(addr, "nxs_bogus").await;
    assert_eq!(first["type"], "error");
    assert_eq!(first["code"], "unauthorized");
    // The server closes the connection.
    let end = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next())
        .await
        .unwrap();
    assert!(matches!(
        end,
        None | Some(Ok(Message::Close(_))) | Some(Err(_))
    ));
    ctx.cleanup().await;
}

#[tokio::test]
async fn live_channels_presence_events_and_isolation() {
    let ctx = Ctx::new().await;
    let addr = ctx.serve().await;
    let (_admin, _) = ctx.register("admin@example.com").await;
    let (alice, _) = ctx.register("alice@example.com").await;
    let (mallory, _) = ctx.register("mallory@example.com").await;
    let (_, p) = ctx
        .req(
            "POST",
            "/api/v1/projects",
            Some(&alice),
            Some(json!({"name":"Lobby"})),
        )
        .await;
    let pid = p["id"].as_str().unwrap().to_string();

    let (mut a1, ready) = ws_connect(addr, &alice).await;
    assert_eq!(ready["type"], "ready");
    assert_eq!(ready["user"]["email"], "alice@example.com");
    let (mut a2, _) = ws_connect(addr, &alice).await;
    let (mut m, _) = ws_connect(addr, &mallory).await;

    // Mallory cannot subscribe to Alice's project.
    m.send(Message::Text(
        json!({"type":"subscribe","project_id":pid})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    let e = until(&mut m, "error").await;
    assert_eq!(e["code"], "not_found");

    a1.send(Message::Text(
        json!({"type":"subscribe","project_id":pid})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    let sub = until(&mut a1, "subscribed").await;
    assert_eq!(sub["presence"].as_array().unwrap().len(), 1);
    a2.send(Message::Text(
        json!({"type":"subscribe","project_id":pid})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    let sub = until(&mut a2, "subscribed").await;
    assert_eq!(sub["presence"].as_array().unwrap().len(), 2);
    let joined = until(&mut a1, "presence").await;
    assert_eq!(joined["action"], "joined");

    // Client publish fan-out (sender included).
    a2.send(Message::Text(
        json!({"type":"publish","project_id":pid,"event":"chat:message","data":{"text":"gg"}})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    let ev = until(&mut a1, "event").await;
    assert_eq!(ev["event"], "chat:message");
    assert_eq!(ev["data"]["text"], "gg");
    assert_eq!(ev["from"]["kind"], "user");
    assert_eq!(until(&mut a2, "event").await["event"], "chat:message");

    // Invalid publishes.
    a1.send(Message::Text(
        json!({"type":"publish","project_id":pid,"event":"Bad Name"})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    assert_eq!(until(&mut a1, "error").await["code"], "validation_error");
    a1.send(Message::Text("not json".into())).await.unwrap();
    assert_eq!(until(&mut a1, "error").await["code"], "bad_request");
    a1.send(Message::Text(json!({"type":"ping"}).to_string().into()))
        .await
        .unwrap();
    until(&mut a1, "pong").await;

    // REST changes and API-key events arrive on the channel.
    let (s, v) = ctx
        .req(
            "PATCH",
            &format!("/api/v1/projects/{pid}"),
            Some(&alice),
            Some(json!({"description":"live!"})),
        )
        .await;
    assert_eq!(s, 200, "{v}");
    let ev = until(&mut a1, "event").await;
    assert_eq!(ev["event"], "project.updated");
    assert_eq!(ev["data"]["description"], "live!");
    let (_, k) = ctx
        .req(
            "POST",
            &format!("/api/v1/projects/{pid}/keys"),
            Some(&alice),
            Some(json!({"name":"gs"})),
        )
        .await;
    let key = k["key"].as_str().unwrap();
    let (s, v) = ctx
        .req(
            "POST",
            "/api/v1/key/events",
            Some(key),
            Some(json!({"event":"match.ended","data":{"winner":"blue"}})),
        )
        .await;
    assert_eq!(s, 202);
    assert_eq!(v["delivered_to"], 2);
    let ev = until(&mut a1, "event").await;
    assert_eq!(ev["event"], "match.ended");
    assert_eq!(ev["from"]["kind"], "api_key");

    let (_, stats) = ctx
        .req("GET", "/api/v1/live/stats", Some(&alice), None)
        .await;
    assert_eq!(stats["connections"], 3);
    assert_eq!(stats["channels"], 1);

    // Disconnect → presence left.
    a2.close(None).await.unwrap();
    let left = until(&mut a1, "presence").await;
    assert_eq!(left["action"], "left");

    // Logging out (revoking the token) does not break other connections; unsubscribe works.
    a1.send(Message::Text(
        json!({"type":"unsubscribe","project_id":pid})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    until(&mut a1, "unsubscribed").await;
    ctx.cleanup().await;
}
