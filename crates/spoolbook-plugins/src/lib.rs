//! SpoolBook plug-ins (spec §6h).
//!
//! A plug-in is a small package: `plugin.json` says who made it, which settings
//! it has and what it wants to reach; `main.js` is its code, which anyone can
//! read; `reagents/` can hold filaments and
//! `enchantments/` slicer settings, and a pack of those needs no code.
//!
//! Code runs in a program of its own ([`engine`]), in a JavaScript engine without
//! files, network or a way to load anything. All it can do is ask SpoolBook, and the
//! [`manager`] answers only what the manifest named and the person allowed.
//! Data goes in and out through `spoolbook-data`.

pub mod enchantment;
pub mod engine;
pub mod list;
pub mod manager;
pub mod manifest;
pub mod net;
pub mod package;
mod process;

pub use manager::{Manager, World};
pub use manifest::Manifest;
pub use package::Package;
