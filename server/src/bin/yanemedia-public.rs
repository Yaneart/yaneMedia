use yanemedia_server::{Mode, run};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    run(Mode::Public).await
}
