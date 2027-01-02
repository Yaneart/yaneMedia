#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    yanemedia_server::cleanup_avatars().await
}
