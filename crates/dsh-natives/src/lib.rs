use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use napi::bindgen_prelude::*;
use napi_derive::napi;

#[macro_use]
mod macros;

mod ast;
mod diff;
mod edit;
mod glob;
mod grep;
mod paths;
mod read;
mod text;

static NEXT_TOKEN: AtomicU32 = AtomicU32::new(1);

fn tokens() -> &'static Mutex<HashMap<u32, Arc<AtomicBool>>> {
    static TOKENS: OnceLock<Mutex<HashMap<u32, Arc<AtomicBool>>>> = OnceLock::new();
    TOKENS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[napi]
pub fn begin_call() -> u32 {
    let id = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
    tokens()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(id, Arc::new(AtomicBool::new(false)));
    id
}

#[napi]
pub fn cancel_call(id: u32) {
    if let Some(flag) = tokens()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&id)
    {
        flag.store(true, Ordering::Relaxed);
    }
}

#[napi]
pub fn end_call(id: u32) {
    tokens()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .remove(&id);
}

pub(crate) fn token_of(id: Option<u32>) -> Arc<AtomicBool> {
    let Some(id) = id else {
        return Arc::new(AtomicBool::new(false));
    };
    tokens()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&id)
        .cloned()
        .unwrap_or_else(|| Arc::new(AtomicBool::new(false)))
}

pub(crate) fn aborted_error(operation: &str) -> Error {
    Error::new(
        Status::GenericFailure,
        format!("{operation} was aborted before completion (tool timeout or caller cancellation)"),
    )
}

#[napi]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

pub use diff::{diff_changed, diff_hunks, DiffHunk};
pub use ast::{
    ast_grep, ast_rewrite, decompress_zstd, grammar_dir_path, grammar_status, set_grammar_dir, summarize_code, AstGrepRequest,
    AstGrepResponse, AstRewriteRequest, AstRewriteResponse, GrammarStatus, SummaryRequest, SummaryResponse,
    SummarySegment,
};
pub use edit::{edit_content, EditRequest, EditResponse};
pub use glob::{glob, GlobRequest, GlobResponse};
pub use grep::{grep, GrepHit, GrepRequest, GrepResponse};
pub use read::{read_window, ReadLine, ReadRequest, ReadResponse};

#[napi]
pub fn ast_languages() -> Vec<String> {
    ast::supported_language_ids()
}
