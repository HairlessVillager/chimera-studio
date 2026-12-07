//! A note-and-curve singing editor over the CHIMERA engine.
//!
//! The flow is: a [`Project`] (notes with lyrics, parameter curves) → [`analyze`] splits it into
//! phrases at rests and reads the lyrics, giving one self-contained [`RenderRequest`] per phrase →
//! [`render`] sings one phrase on a fresh voice. Because the engine is deterministic and every
//! phrase starts from silence, a phrase's audio depends only on its request: a host can cache
//! renders by request and re-render only the phrases an edit touched, on as many threads as it has.
//!
//! Upstream (`chimera`) is used read-only, through its public API; see `UPSTREAM.md` for what this
//! crate relies on.

pub mod curves;
pub mod lyrics;
pub mod params;
pub mod project;
pub mod render;

pub use project::{Analysis, NoteInfo, PhraseJob, Project, VoiceSettings, analyze};
pub use chimera::phonetics::mandarin::MandarinLexicon;
pub use render::{RenderRequest, Rendered, mix, render};
