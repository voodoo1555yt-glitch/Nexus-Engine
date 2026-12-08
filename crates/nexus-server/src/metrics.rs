//! Minimal Prometheus metrics (text exposition format) without extra dependencies.

use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Instant,
};

use axum::{
    extract::{Request, State},
    http::header,
    middleware::Next,
    response::{IntoResponse, Response},
};

use crate::{state::AppState, VERSION};

const BUCKETS_MS: [u64; 8] = [5, 10, 25, 50, 100, 250, 1000, 5000];

#[derive(Default)]
pub struct Metrics {
    by_class: [AtomicU64; 5],
    duration_us_sum: AtomicU64,
    buckets: [AtomicU64; 8],
    count: AtomicU64,
}

impl Metrics {
    pub fn observe(&self, status: u16, elapsed_us: u64) {
        let class = ((status / 100) as usize).clamp(1, 5) - 1;
        self.by_class[class].fetch_add(1, Ordering::Relaxed);
        self.count.fetch_add(1, Ordering::Relaxed);
        self.duration_us_sum
            .fetch_add(elapsed_us, Ordering::Relaxed);
        for (i, b) in BUCKETS_MS.iter().enumerate() {
            if elapsed_us <= b * 1000 {
                self.buckets[i].fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}

pub async fn track(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let start = Instant::now();
    let res = next.run(req).await;
    state
        .metrics
        .observe(res.status().as_u16(), start.elapsed().as_micros() as u64);
    res
}

pub async fn render(State(state): State<AppState>) -> Response {
    let m = &state.metrics;
    let mut out = String::new();
    out.push_str(
        "# HELP nexus_build_info NEXUS Core build information.\n# TYPE nexus_build_info gauge\n",
    );
    out.push_str(&format!("nexus_build_info{{version=\"{VERSION}\"}} 1\n"));
    out.push_str("# HELP nexus_http_requests_total HTTP responses by status class.\n# TYPE nexus_http_requests_total counter\n");
    for (i, c) in m.by_class.iter().enumerate() {
        out.push_str(&format!(
            "nexus_http_requests_total{{class=\"{}xx\"}} {}\n",
            i + 1,
            c.load(Ordering::Relaxed)
        ));
    }
    out.push_str("# HELP nexus_http_request_duration_seconds Request latency.\n# TYPE nexus_http_request_duration_seconds histogram\n");
    for (i, b) in BUCKETS_MS.iter().enumerate() {
        out.push_str(&format!(
            "nexus_http_request_duration_seconds_bucket{{le=\"{}\"}} {}\n",
            *b as f64 / 1000.0,
            m.buckets[i].load(Ordering::Relaxed)
        ));
    }
    let count = m.count.load(Ordering::Relaxed);
    out.push_str(&format!(
        "nexus_http_request_duration_seconds_bucket{{le=\"+Inf\"}} {count}\n"
    ));
    out.push_str(&format!(
        "nexus_http_request_duration_seconds_sum {}\n",
        m.duration_us_sum.load(Ordering::Relaxed) as f64 / 1e6
    ));
    out.push_str(&format!(
        "nexus_http_request_duration_seconds_count {count}\n"
    ));
    out.push_str(
        "# HELP nexus_uptime_seconds Process uptime.\n# TYPE nexus_uptime_seconds gauge\n",
    );
    out.push_str(&format!(
        "nexus_uptime_seconds {}\n",
        state.started_at.elapsed().as_secs()
    ));
    out.push_str("# HELP nexus_live_connections Open NEXUS Live WebSocket connections.\n# TYPE nexus_live_connections gauge\n");
    out.push_str(&format!(
        "nexus_live_connections {}\n",
        state.live.connection_count()
    ));
    out.push_str("# HELP nexus_live_channels Active NEXUS Live project channels.\n# TYPE nexus_live_channels gauge\n");
    out.push_str(&format!(
        "nexus_live_channels {}\n",
        state.live.channel_count()
    ));
    out.push_str("# HELP nexus_db_pool_connections Database pool connections.\n# TYPE nexus_db_pool_connections gauge\n");
    out.push_str(&format!(
        "nexus_db_pool_connections{{state=\"open\"}} {}\n",
        state.db.size()
    ));
    out.push_str(&format!(
        "nexus_db_pool_connections{{state=\"idle\"}} {}\n",
        state.db.num_idle()
    ));
    ([(header::CONTENT_TYPE, "text/plain; version=0.0.4")], out).into_response()
}
