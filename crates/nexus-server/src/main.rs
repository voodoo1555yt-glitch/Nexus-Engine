use std::net::SocketAddr;

use nexus_server::{build_app, state::connect_and_migrate, AppState, Config};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info")),
        )
        .init();

    let config = match Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("nexus-server: configuration error: {e}");
            eprintln!("hint: copy .env.example to .env and export it, or set DATABASE_URL");
            std::process::exit(2);
        }
    };

    let db = match connect_and_migrate(&config).await {
        Ok(db) => db,
        Err(e) => {
            eprintln!("nexus-server: could not connect to database / run migrations: {e}");
            std::process::exit(3);
        }
    };

    let bind = config.bind;
    let app = build_app(AppState::new(db, config));
    let listener = tokio::net::TcpListener::bind(bind)
        .await
        .unwrap_or_else(|e| {
            eprintln!("nexus-server: cannot bind {bind}: {e}");
            std::process::exit(4);
        });
    tracing::info!(
        "NEXUS Core v{} listening on http://{}",
        nexus_server::VERSION,
        bind
    );
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
        tracing::info!("shutting down");
    })
    .await
    .expect("server error");
}
