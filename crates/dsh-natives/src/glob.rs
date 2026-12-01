use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::UNIX_EPOCH;

use globset::{Glob, GlobBuilder};
use ignore::WalkBuilder;
use napi::bindgen_prelude::*;
use napi_derive::napi;

use crate::{aborted_error, paths};

#[napi(object)]
pub struct GlobRequest {
    pub pattern: String,
    pub cwd: String,
    pub path: Option<String>,
    pub max_results: u32,
    pub cancel: Option<u32>,
}

#[napi(object)]
pub struct GlobResponse {
    pub paths: Vec<String>,
    pub total: u32,
    pub root: String,
}

fn build_glob(pattern: &str) -> Result<Glob> {
    GlobBuilder::new(pattern)
        .backslash_escape(true)
        .build()
        .map_err(|error| Error::new(Status::InvalidArg, format!("pattern rejected: {error}")))
}

fn run(req: &GlobRequest, cancel: &AtomicBool) -> Result<GlobResponse> {
    let cwd = PathBuf::from(&req.cwd);
    let root = match req.path.as_deref() {
        Some(given) => paths::resolve(&cwd, given),
        None => cwd.clone(),
    };
    let matcher = build_glob(&req.pattern)?.compile_matcher();

    let mut walker = WalkBuilder::new(&root);
    walker
        .hidden(false)
        .ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .parents(false)
        .filter_entry(|entry| {
            entry
                .file_name()
                .to_str()
                .map(|name| !paths::is_vcs_dir(name))
                .unwrap_or(true)
        });

    let mut found: Vec<(String, u64)> = Vec::new();
    for entry in walker.build() {
        if cancel.load(Ordering::Relaxed) {
            return Err(aborted_error("glob"));
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }
        let display = paths::relative(&cwd, entry.path());
        if !matcher.is_match(&display) {
            continue;
        }
        let modified = entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|delta| delta.as_nanos() as u64)
            .unwrap_or(0);
        found.push((display, modified));
    }

    found.sort_by(|left, right| left.1.cmp(&right.1).then_with(|| left.0.cmp(&right.0)));
    let total = found.len() as u32;
    let cap = req.max_results.max(1) as usize;
    found.truncate(cap);

    Ok(GlobResponse {
        paths: found.into_iter().map(|(path, _)| path).collect(),
        total,
        root: match req.path.as_deref() {
            Some(given) => paths::relative(&cwd, &paths::resolve(&cwd, given)),
            None => ".".to_string(),
        },
    })
}

blocking_task!(GlobTask, GlobRequest, run, GlobResponse);

#[napi(ts_return_type = "Promise<GlobResponse>")]
pub fn glob(request: GlobRequest) -> AsyncTask<GlobTask> {
    AsyncTask::new(GlobTask { request })
}

