mod assets;
pub mod auth;
pub mod catalog;
mod config;
mod database;
mod media;
pub mod registry;

use axum::{
    Router,
    extract::Request,
    http::{Method, StatusCode, header::*},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    serve::ListenerExt,
};
use config::Config;
use tokio::{net::TcpListener, signal};

pub async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config = Config::load()?;
    let engine = media::load()?;
    let pool = match &config.database_url {
        Some(url) => Some(database::connect(url).await?),
        None => None,
    };
    let result = serve(config, pool.clone(), engine).await;
    if let Some(pool) = pool {
        pool.close().await;
    }
    result?;
    eprintln!("Axum Public stopped");
    Ok(())
}

async fn serve(
    config: Config,
    pool: Option<sqlx::PgPool>,
    engine: media::Service,
) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", config.port)).await?;
    let origin = config.origin;
    let root = std::sync::Arc::new(std::fs::File::open(&config.media_root)?);
    let mut warmup = None;
    if !cfg!(feature = "contract-fixtures") {
        root.try_lock().map_err(|_| {
            std::io::Error::other("cannot lock MEDIA_ASSETS_ROOT for exclusive Public use")
        })?;
    }
    let mut workers = media::bot::Workers::default();
    let seo = pool.is_some() && config.template.is_some();
    let readiness = pool.clone();
    let app = Router::new()
        .route("/api/v1/health", get(health))
        .route("/api/v1/health/ready", get(move || ready(readiness)))
        .route("/api/v1/health/ready/torrent", get(torrent_ready))
        .route("/api/v1/media/assets/{kind}/{key}", get(assets::serve))
        .route(
            "/api/v1/media/assets/{kind}/{key}/{profile}",
            get(assets::serve),
        )
        .route(
            "/api/v1/media/assets/{kind}/{key}/{profile}/{width}",
            get(assets::serve),
        )
        .with_state(root.clone())
        .merge(
            pool.map(|pool| {
                auth::router(
                    pool.clone(),
                    origin.clone(),
                    config.session,
                    workers.pending.clone(),
                )
                .merge(media::router(
                    pool,
                    engine,
                    &mut warmup,
                    &mut workers,
                    config.media_root.join("external"),
                    config.template,
                    origin.clone(),
                ))
            })
            .unwrap_or_else(|| Router::new().fallback(not_found)),
        )
        .method_not_allowed_fallback(not_found)
        .layer(middleware::from_fn(move |req: Request, next: Next| {
            let origin = origin.clone();
            async move {
                let api = req
                    .uri()
                    .path()
                    .split('/')
                    .nth(1)
                    .is_some_and(|p| p.eq_ignore_ascii_case("api"));
                if seo && !api && matches!(*req.method(), Method::GET | Method::HEAD) {
                    return next.run(req).await;
                }
                http(req, next, origin).await
            }
        }));

    eprintln!(
        "Axum Public listening on {} media={:?}",
        listener.local_addr()?,
        config.media_root
    );
    // Send small streamed bodies without waiting for an ACK of the headers.
    let listener = listener.tap_io(|stream| {
        if let Err(error) = stream.set_nodelay(true) {
            eprintln!("TCP_NODELAY failed: {error}");
        }
    });
    let cancel = workers.cancel.clone();
    let result = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown().await;
        cancel.cancel();
        if let Some(task) = warmup {
            task.abort();
            let _ = task.await;
        }
    })
    .await;
    workers.stop().await;
    result
}

async fn shutdown() {
    #[cfg(unix)]
    {
        let mut term =
            signal::unix::signal(signal::unix::SignalKind::terminate()).expect("SIGTERM");
        tokio::select! {
            _ = signal::ctrl_c() => (),
            _ = term.recv() => (),
        }
    }
    #[cfg(not(unix))]
    signal::ctrl_c().await.expect("Ctrl-C");
}

const JSON: &str = "application/json; charset=utf-8";

async fn health() -> impl IntoResponse {
    ([(CONTENT_TYPE, JSON)], r#"{"data":{"status":"ok"}}"#)
}

// Public advertises local-only playback, independently of discovery and storage.
const READINESS_HEADERS: [(HeaderName, &str); 2] =
    [(CONTENT_TYPE, JSON), (CACHE_CONTROL, "no-store")];

async fn ready(pool: Option<sqlx::PgPool>) -> impl IntoResponse {
    if let Some(pool) = pool
        && !matches!(
            tokio::time::timeout(
                std::time::Duration::from_secs(2),
                sqlx::query_scalar::<_, i32>("select 1").fetch_one(&pool)
            )
            .await,
            Ok(Ok(1))
        )
    {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            READINESS_HEADERS,
            r#"{"error":{"code":"SERVICE_UNAVAILABLE","message":"Database unavailable"}}"#,
        );
    }
    (
        StatusCode::OK,
        READINESS_HEADERS,
        r#"{"data":{"status":"ready","features":{"torrent":{"status":"disabled"}}}}"#,
    )
}

async fn torrent_ready() -> impl IntoResponse {
    (READINESS_HEADERS, r#"{"data":{"status":"disabled"}}"#)
}

async fn not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [(CONTENT_TYPE, JSON)],
        r#"{"error":{"code":"RESOURCE_NOT_FOUND","message":"Not Found"}}"#,
    )
        .into_response()
}

async fn http(req: Request, next: Next, origin: HeaderValue) -> Response {
    let method = req.method().clone();
    let path = req
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map_or("unmatched", |p| p.as_str())
        .to_owned();
    let mut response = if method == Method::OPTIONS {
        let mut res = StatusCode::NO_CONTENT.into_response();
        let headers = res.headers_mut();
        headers.insert(
            VARY,
            HeaderValue::from_static("Origin, Access-Control-Request-Headers"),
        );
        headers.insert(
            ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET,HEAD,PUT,PATCH,POST,DELETE"),
        );
        if let Some(value) = req.headers().get(ACCESS_CONTROL_REQUEST_HEADERS) {
            headers.insert(ACCESS_CONTROL_ALLOW_HEADERS, value.clone());
        }
        res
    } else {
        let mut res = next.run(req).await;
        res.headers_mut()
            .append(VARY, HeaderValue::from_static("Origin"));
        res
    };
    let headers = response.headers_mut();
    headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    headers.insert(
        ACCESS_CONTROL_ALLOW_CREDENTIALS,
        HeaderValue::from_static("true"),
    );
    headers.insert(
        ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Retry-After,ETag,Content-Location"),
    );
    eprintln!("Axum {method} {path} {}", response.status());
    response
}
pub use assets::avatar_cleanup::cleanup_avatars;
pub use assets::cleanup::cleanup_catalog;
pub use media::probe_torrent_discovery;
pub use media::sync::sync_catalog;
