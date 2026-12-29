//! Atomic Dictation for Windows, the speech engine. Everything in the library
//! is pure and testable on any OS; `main.rs` adds the microphone (cpal/WASAPI)
//! and sherpa-onnx.
pub mod chunk;
pub mod integrity;
pub mod model;
pub mod protocol;
pub mod resample;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
