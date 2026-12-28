//! SpoolBook core library.
//!
//! Everything the app does lives here so it can be tested without a UI:
//! the library folder ([`store`], [`library`]), Lore layers ([`lore`]),
//! the record types ([`model`]) and OrcaSlicer profile handling ([`orca`]).

pub mod cloud;
pub mod error;
#[cfg(feature = "index")]
pub mod index;
pub mod library;
pub mod lore;
pub mod model;
pub mod moving;
pub mod orca;
pub mod slug;
pub mod store;

pub use error::{Error, Result};
