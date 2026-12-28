#[tokio::main]
async fn main() -> std::process::ExitCode {
    match yanemedia_server::cleanup_catalog().await {
        Ok(report) => {
            println!("{report:#}");
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("Catalog cleanup failed: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}
