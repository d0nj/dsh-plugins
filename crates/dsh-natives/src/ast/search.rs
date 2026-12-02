use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use ast_grep_core::matcher::Pattern;
use ast_grep_core::tree_sitter::StrDoc;
use ast_grep_core::AstGrep;
use globset::{Glob, GlobBuilder};
use ignore::WalkBuilder;
use napi::bindgen_prelude::*;
use napi_derive::napi;

use crate::ast::lang::{language_by_id, language_for_path, LangSpec, Native};
use crate::{aborted_error, paths, text};

const MATCH_PREVIEW_CHARS: usize = 400;
const META_PREVIEW_CHARS: usize = 200;

#[napi(object)]
pub struct AstGrepRequest {
    pub pattern: String,
    pub cwd: String,
    pub path: Option<String>,
    pub lang: Option<String>,
    pub include: Option<String>,
    pub limit: u32,
    pub skip: u32,
    pub max_files: u32,
    pub cancel: Option<u32>,
}

#[napi(object)]
#[derive(Clone)]
pub struct AstMetaVariable {
    pub name: String,
    pub text: String,
}

#[napi(object)]
#[derive(Clone)]
pub struct AstMatch {
    pub path: String,
    pub text: String,
    pub start_line: u32,
    pub start_column: u32,
    pub end_line: u32,
    pub end_column: u32,
    pub span_lines: u32,
    pub byte_start: u32,
    pub byte_end: u32,
    pub meta: Vec<AstMetaVariable>,
}

#[napi(object)]
#[derive(Clone)]
pub struct AstWarning {
    pub path: String,
    pub message: String,
}

#[napi(object)]
pub struct AstGrepResponse {
    pub matches: Vec<AstMatch>,
    pub total: u32,
    pub files_searched: u32,
    pub files_with_matches: u32,
    pub limit_reached: bool,
    pub truncated_files: bool,
    pub warnings: Vec<AstWarning>,
    pub unsupported: Vec<String>,
}

pub fn meta_names(pattern: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut chars = pattern.char_indices().peekable();
    while let Some((_, character)) = chars.next() {
        if character != '$' {
            continue;
        }
        let mut name = String::new();
        while let Some((_, next)) = chars.peek() {
            if next.is_alphanumeric() || *next == '_' {
                name.push(*next);
                chars.next();
            } else {
                break;
            }
        }
        if name.is_empty() || name == "_" {
            continue;
        }
        if !names.iter().any(|existing| existing == &name) {
            names.push(name);
        }
    }
    names
}

fn build_include(include: &str) -> Result<Glob> {
    GlobBuilder::new(include)
        .backslash_escape(true)
        .build()
        .map_err(|error| Error::new(Status::InvalidArg, format!("include rejected: {error}")))
}

fn compile_pattern(pattern: &str, spec: &'static LangSpec) -> Result<Pattern> {
    let native: Native = spec.native();
    Pattern::try_new(pattern, native)
        .map_err(|error| Error::new(Status::InvalidArg, format!("pattern rejected: {error}")))
}

struct Collect<'a> {
    text: &'a str,
    spec: &'static LangSpec,
    pattern: &'a Pattern,
    names: &'a [String],
    path: &'a str,
    offset: usize,
    limit: usize,
}

impl Collect<'_> {
    fn run(self, out: &mut Vec<AstMatch>, seen: &mut u32) -> Result<()> {
        let Collect {
            text,
            spec,
            pattern,
            names,
            path,
            offset,
            limit,
        } = self;
        let doc = StrDoc::try_new(text, spec.native())
            .or_else(|_| {
                let padded = format!("{text}\n");
                StrDoc::try_new(padded.as_str(), spec.native())
            })
            .map_err(|error| Error::new(Status::GenericFailure, format!("parse failed: {error}")))?;
        let ast = AstGrep::doc(doc);
        for matched in ast.root().find_all(pattern) {
            *seen = seen.saturating_add(1);
            let index = (*seen - 1) as usize;
            if index < offset || out.len() >= limit {
                continue;
            }
            let start = matched.start_pos();
            let end = matched.end_pos();
            let range = matched.range();
            let mut meta: Vec<AstMetaVariable> = Vec::new();
            for name in names {
                if let Some(node) = matched.get_env().get_match(name) {
                    meta.push(AstMetaVariable {
                        name: name.clone(),
                        text: text::first_line_preview(node.text().as_ref(), META_PREVIEW_CHARS),
                    });
                }
            }
            let start_line = (start.line() + 1) as u32;
            let end_line = (end.line() + 1) as u32;
            out.push(AstMatch {
                path: path.to_string(),
                text: text::first_line_preview(matched.text().as_ref(), MATCH_PREVIEW_CHARS),
                start_line,
                start_column: (start.byte_point().1 + 1) as u32,
                end_line,
                end_column: (end.byte_point().1 + 1) as u32,
                span_lines: end_line.saturating_sub(start_line) + 1,
                byte_start: range.start as u32,
                byte_end: range.end as u32,
                meta,
            });
        }
        Ok(())
    }
}

pub(crate) fn run(req: &AstGrepRequest, cancel: &AtomicBool) -> Result<AstGrepResponse> {
    let cwd = PathBuf::from(&req.cwd);
    let root = match req.path.as_deref() {
        Some(given) => paths::resolve(&cwd, given),
        None => cwd.clone(),
    };
    let explicit = match req.lang.as_deref() {
        Some(id) if !id.trim().is_empty() => match language_by_id(id) {
            Some(spec) => Some(spec),
            None => {
                return Err(Error::new(
                    Status::InvalidArg,
                    format!("lang rejected: \"{id}\" is not a language this build supports"),
                ))
            }
        },
        _ => None,
    };
    let include = match req.include.as_deref() {
        Some(pattern) if !pattern.trim().is_empty() => Some(build_include(pattern)?.compile_matcher()),
        _ => None,
    };

    let mut patterns: HashMap<&'static str, Pattern> = HashMap::new();
    let names = meta_names(&req.pattern);
    let limit = req.limit.max(1) as usize;
    let offset = req.skip as usize;
    let max_files = req.max_files.max(1) as usize;

    let mut walker = WalkBuilder::new(&root);
    walker.filter_entry(|entry| {
        entry
            .file_name()
            .to_str()
            .map(|name| !paths::is_vcs_dir(name))
            .unwrap_or(true)
    });

    let mut matches: Vec<AstMatch> = Vec::new();
    let mut warnings: Vec<AstWarning> = Vec::new();
    let mut unsupported: Vec<String> = Vec::new();
    let mut total: u32 = 0;
    let mut files_searched: u32 = 0;
    let mut files_with_matches: u32 = 0;
    let mut truncated_files = false;

    for entry in walker.build() {
        if cancel.load(Ordering::Relaxed) {
            return Err(aborted_error("ast_grep"));
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                warnings.push(AstWarning {
                    path: String::new(),
                    message: error.to_string(),
                });
                continue;
            }
        };
        if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }
        let absolute = entry.path();
        let display = paths::relative(&cwd, absolute);
        if let Some(glob) = include.as_ref() {
            if !glob.is_match(&display) {
                continue;
            }
        }
        let spec = match explicit.or_else(|| language_for_path(&display)) {
            Some(spec) => spec,
            None => {
                if unsupported.len() < 20 {
                    unsupported.push(display);
                }
                continue;
            }
        };
        if files_searched as usize >= max_files {
            truncated_files = true;
            break;
        }
        let text = match std::fs::read_to_string(absolute) {
            Ok(text) => text,
            Err(error) => {
                warnings.push(AstWarning {
                    path: display,
                    message: format!("unreadable: {error}"),
                });
                continue;
            }
        };
        if text.len() > 4 * 1024 * 1024 {
            warnings.push(AstWarning {
                path: display,
                message: "skipped: larger than 4 MiB".to_string(),
            });
            continue;
        }
        files_searched = files_searched.saturating_add(1);
        if !patterns.contains_key(spec.id) {
            patterns.insert(spec.id, compile_pattern(&req.pattern, spec)?);
        }
        let before = matches.len();
        let mut seen: u32 = 0;
        Collect {
            text: &text,
            spec,
            pattern: patterns.get(spec.id).expect("pattern compiled above"),
            names: &names,
            path: &display,
            offset: offset.saturating_sub(total as usize),
            limit,
        }
        .run(&mut matches, &mut seen)?;
        total = total.saturating_add(seen);
        if matches.len() > before {
            files_with_matches = files_with_matches.saturating_add(1);
        }
    }

    Ok(AstGrepResponse {
        matches,
        total,
        files_searched,
        files_with_matches,
        limit_reached: total as usize > offset + limit,
        truncated_files,
        warnings,
        unsupported,
    })
}

blocking_task!(AstGrepTask, AstGrepRequest, run, AstGrepResponse);

#[napi(ts_return_type = "Promise<AstGrepResponse>")]
pub fn ast_grep(request: AstGrepRequest) -> AsyncTask<AstGrepTask> {
    AsyncTask::new(AstGrepTask { request })
}
