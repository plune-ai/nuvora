use std::process::ExitCode;

fn main() -> ExitCode {
    if std::env::args().skip(1).collect::<Vec<_>>() != ["verify-schema"] {
        eprintln!("Usage: nuvora-store verify-schema");
        return ExitCode::from(2);
    }
    match nuvora_store::verify_shipped_schema() {
        Ok(count) => {
            println!(
                "Verified {count} legacy migrations and the inbox query on an in-memory database."
            );
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("Schema verification failed: {error}");
            ExitCode::FAILURE
        }
    }
}
