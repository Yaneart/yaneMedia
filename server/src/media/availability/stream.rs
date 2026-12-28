use super::*;
use axum::{body::Body, response::IntoResponse};
use futures_util::FutureExt;
use std::convert::Infallible;
use tokio::sync::mpsc;

// Engine 0.1.0 calls back synchronously. At most nine provider completions
// before the last one, plus eight partial VideoHUB results.
const MAX_PENDING: usize = 9 + 8;

pub(super) type Frame = Result<String, &'static str>;

pub(super) fn snapshot(state: &str, data: Value) -> String {
    json!({"availability":data,"state":state}).to_string()
}

pub(in crate::media) async fn stream(
    State(app): State<Arc<App>>,
    Path(key): Path<String>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let episode = Episode::parse(raw.as_deref().unwrap_or_default())?;
    let (tx, rx) = mpsc::channel(MAX_PENDING);
    // The response owns all work. No producer task outlives a dropped body.
    let work = async move {
        let data = match resolve(&app, &key, episode, &headers, Some(&tx)).await {
            Ok(data) => Ok(snapshot("complete", data)),
            Err(Problem::Missing) => Err("Media not found"),
            Err(Problem::Unavailable(s) | Problem::Bad(s)) => Err(s),
            Err(_) => Err("Internal server error"),
        };
        let _ = tx.send(data).await;
    };
    Ok((
        [
            ("content-type", "text/event-stream"),
            ("connection", "keep-alive"),
            (
                "cache-control",
                "private, no-cache, no-store, must-revalidate, max-age=0, no-transform",
            ),
            ("pragma", "no-cache"),
            ("expire", "0"),
            ("x-accel-buffering", "no"),
        ],
        body(rx, work),
    )
        .into_response())
}

fn body(
    mut rx: mpsc::Receiver<Frame>,
    producer: impl Future<Output = ()> + Send + 'static,
) -> Body {
    let mut work = Box::pin(producer.fuse());
    let mut id = 0;
    let body = futures_util::stream::poll_fn(move |cx| {
        let _ = work.as_mut().poll(cx);
        rx.poll_recv(cx).map(|item| {
            item.map(|data| {
                id += 1;
                let (event, data) = match &data {
                    Ok(s) => ("", s.as_str()),
                    Err(message) => ("event: error\n", *message),
                };
                Ok::<_, Infallible>(format!("{event}id: {id}\ndata: {data}\n\n"))
            })
        })
    });
    Body::from_stream(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    #[tokio::test]
    async fn full_queue_drains_before_terminal_event_and_stops_at_eof() {
        let (tx, rx) = mpsc::channel(MAX_PENDING);
        let mut body = body(rx, async move {
            for _ in 0..MAX_PENDING {
                tx.try_send(Ok(snapshot("pending", Value::Null))).unwrap();
            }
            assert_eq!(tx.capacity(), 0);
            tx.send(Err("Media not found")).await.unwrap();
        });
        for id in 1..=MAX_PENDING {
            let data = body.frame().await.unwrap().unwrap().into_data().unwrap();
            assert_eq!(
                data,
                format!("id: {id}\ndata: {}\n\n", snapshot("pending", Value::Null))
            );
        }
        let data = body.frame().await.unwrap().unwrap().into_data().unwrap();
        assert_eq!(
            data,
            format!(
                "event: error\nid: {}\ndata: Media not found\n\n",
                MAX_PENDING + 1
            )
        );
        assert!(body.frame().await.is_none());
    }
}
