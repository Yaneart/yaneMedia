#[tokio::main]
async fn main() -> std::process::ExitCode {
    match yanemedia_server::sync_catalog().await {
        Ok(report) => {
            println!("Catalog sync completed.\n{report:#}");
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("Catalog sync failed: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}
