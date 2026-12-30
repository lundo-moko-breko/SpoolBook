//! The engine on its own, for this crate's tests. SpoolBook starts itself with
//! the same argument instead.
fn main() {
    if !spoolbook_plugins::engine::run_if_asked() {
        eprintln!("SpoolBook starts this by itself.");
    }
}
