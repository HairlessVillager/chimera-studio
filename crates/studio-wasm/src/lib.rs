//! C-ABI wasm bindings of `studio-core` for a Web Worker. No wasm-bindgen and no imports: JSON in
//! and out through this module's memory, audio as an f32 buffer.
//!
//! Calls: write the input with `studio_alloc` and pass (ptr, len); a call returns 0 on success and
//! leaves its JSON result (or `{"error": ...}`) at `studio_result_ptr()/studio_result_len()`.
//! `studio_render` also leaves the phrase's samples at `studio_audio_ptr()/studio_audio_len()`.
//! Both stay valid until the next call.

// Link the upstream real-time engine ABI into the same WASM module.
pub use chimera_wasm::engine_render;

use std::sync::Mutex;
use studio_core::{MandarinLexicon as Lexicon, Project, RenderRequest, analyze, render};

struct State {
    lex: Lexicon,
    result: Vec<u8>,
    audio: Vec<f32>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    let mut g = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let s = g.get_or_insert_with(|| State { lex: Lexicon::new(), result: Vec::new(), audio: Vec::new() });
    f(s)
}

/// # Safety
/// `p` must point to `n` readable bytes.
unsafe fn input<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if n == 0 { &[] } else { unsafe { std::slice::from_raw_parts(p, n) } }
}

fn finish(s: &mut State, r: Result<serde_json::Value, String>) -> u32 {
    let (v, status) = match r {
        Ok(v) => (v, 0),
        Err(e) => (serde_json::json!({ "error": e }), 1),
    };
    s.result = serde_json::to_vec(&v).unwrap_or_default();
    status
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_alloc(n: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(n.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` must come from `studio_alloc(n)` and not be freed yet.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn studio_free(p: *mut u8, n: usize) {
    unsafe { drop(Vec::from_raw_parts(p, 0, n.max(1))) }
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_result_ptr() -> *const u8 {
    with(|s| s.result.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_result_len() -> usize {
    with(|s| s.result.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_audio_ptr() -> *const f32 {
    with(|s| s.audio.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn studio_audio_len() -> usize {
    with(|s| s.audio.len())
}

/// Load the Mandarin lexicon ("字<TAB>zi4" lines, upstream's public/data/mandarin.txt).
///
/// # Safety
/// `p` must point to `n` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn studio_load_lexicon(p: *const u8, n: usize) -> u32 {
    let text = String::from_utf8_lossy(unsafe { input(p, n) }).into_owned();
    with(|s| {
        s.lex.load(&text);
        finish(s, Ok(serde_json::json!({ "loaded": s.lex.is_loaded() })))
    })
}

/// Project JSON → analysis JSON (phrases with their render requests, note readings).
///
/// # Safety
/// `p` must point to `n` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn studio_analyze(p: *const u8, n: usize) -> u32 {
    let bytes = unsafe { input(p, n) };
    with(|s| {
        let r = serde_json::from_slice::<Project>(bytes).map_err(|e| format!("project: {e}")).and_then(|proj| serde_json::to_value(analyze(&proj, &s.lex)).map_err(|e| e.to_string()));
        finish(s, r)
    })
}

/// Render request JSON → rendered phrase (JSON curves; samples in the audio buffer).
///
/// # Safety
/// `p` must point to `n` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn studio_render(p: *const u8, n: usize) -> u32 {
    let bytes = unsafe { input(p, n) };
    with(|s| {
        let r = serde_json::from_slice::<RenderRequest>(bytes).map_err(|e| format!("request: {e}")).and_then(|req| {
            let mut out = render(&req);
            s.audio = std::mem::take(&mut out.audio);
            serde_json::to_value(out).map_err(|e| e.to_string())
        });
        if r.is_err() {
            s.audio.clear();
        }
        finish(s, r)
    })
}

/// Plan a phrase for real-time playback without synthesizing it.
///
/// # Safety
/// `p` must point to `n` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn studio_preview(p: *const u8, n: usize) -> u32 {
    let bytes = unsafe { input(p, n) };
    with(|s| {
        let r = serde_json::from_slice::<RenderRequest>(bytes).map_err(|e| e.to_string()).and_then(|req| {
            serde_json::to_value(studio_core::render::preview(&req)).map_err(|e| e.to_string())
        });
        finish(s, r)
    })
}
