#[tokio::main]
async fn main() -> Result<(), &'static str> {
    yanemedia_server::probe_torrent_discovery().await
}
