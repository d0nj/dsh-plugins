use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use grep::regex::RegexMatcherBuilder;
use grep::searcher::{Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::overrides::OverrideBuilder;
use ignore::WalkBuilder;
use napi::bindgen_prelude::*;
use napi_derive::napi;

use crate::{aborted_error, paths, text};

#[napi(object)]
pub struct GrepRequest {
    pub pattern: String,
    pub cwd: String,
    pub path: Option<String>,
    pub include: Option<String>,
    pub max_matches: u32,
    pub max_line_bytes: u32,
    pub cancel: Option<u32>,
}

#[napi(object)]
#[derive(Clone)]
pub struct GrepHit {
    pub path: String,
    pub line_number: u32,
    pub line: String,
}

#[napi(object)]
pub struct GrepResponse {
    pub hits: Vec<GrepHit>,
    pub total: u32,
}

struct HitSink {
    cwd: PathBuf,
    current: PathBuf,
    max_matches: usize,
    max_line_bytes: usize,
    hits: Vec<GrepHit>,
    total: u32,
}

impl Sink for HitSink {
    type Error = std::io::Error;

    fn matched(
        &mut self,
        _searcher: &Searcher,
        mat: &SinkMatch,
    ) -> std::result::Result<bool, Self::Error> {
        self.total = self.total.saturating_add(1);
        if self.hits.len() < self.max_matches {
            let line = match std::str::from_utf8(mat.bytes()) {
                Ok(decoded) => text::preview_line(text::strip_eol(decoded), self.max_line_bytes),
                Err(_) => "(line is not valid UTF-8)".to_string(),
            };
            self.hits.push(GrepHit {
                path: paths::relative(&self.cwd, &self.current),
                line_number: mat.line_number().unwrap_or(0) as u32,
                line,
            });
        }
        Ok(true)
    }
}

fn run(req: &GrepRequest, cancel: &AtomicBool) -> Result<GrepResponse> {
    let cwd = PathBuf::from(&req.cwd);
    let root = match req.path.as_deref() {
        Some(given) => paths::resolve(&cwd, given),
        None => cwd.clone(),
    };

    let matcher = RegexMatcherBuilder::new()
        .build(&req.pattern)
        .map_err(|error| Error::new(Status::InvalidArg, format!("pattern rejected: {error}")))?;

    let mut walker = WalkBuilder::new(&root);
    if let Some(include) = req.include.as_deref() {
        let mut overrides = OverrideBuilder::new(&cwd);
        overrides
            .add(include)
            .map_err(|error| Error::new(Status::InvalidArg, format!("include rejected: {error}")))?;
        let built = overrides
            .build()
            .map_err(|error| Error::new(Status::InvalidArg, format!("include rejected: {error}")))?;
        walker.overrides(built);
    }
    walker.filter_entry(|entry| {
        entry
            .file_name()
            .to_str()
            .map(|name| !paths::is_vcs_dir(name))
            .unwrap_or(true)
    });

    let mut sink = HitSink {
        cwd: cwd.clone(),
        current: root.clone(),
        max_matches: req.max_matches.max(1) as usize,
        max_line_bytes: req.max_line_bytes.max(1) as usize,
        hits: Vec::new(),
        total: 0,
    };
    let mut searcher = SearcherBuilder::new().line_number(true).build();

    for entry in walker.build() {
        if cancel.load(Ordering::Relaxed) {
            return Err(aborted_error("grep"));
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                return Err(Error::new(
                    Status::GenericFailure,
                    format!("search failed: {error}"),
                ))
            }
        };
        if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }
        sink.current = entry.path().to_path_buf();
        searcher
            .search_path(&matcher, entry.path(), &mut sink)
            .map_err(|error| {
                Error::new(Status::GenericFailure, format!("search failed: {error}"))
            })?;
    }

    Ok(GrepResponse {
        hits: sink.hits,
        total: sink.total,
    })
}

blocking_task!(GrepTask, GrepRequest, run, GrepResponse);

#[napi(ts_return_type = "Promise<GrepResponse>")]
pub fn grep(request: GrepRequest) -> AsyncTask<GrepTask> {
    AsyncTask::new(GrepTask { request })
}
