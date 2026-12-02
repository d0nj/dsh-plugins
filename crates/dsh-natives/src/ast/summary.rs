use napi::bindgen_prelude::*;
use napi_derive::napi;
use tree_sitter::{Node, Tree};

use crate::ast::lang::{language_by_id, language_for_path};

const MAX_DEPTH: usize = 32;

#[napi(object)]
pub struct SummaryRequest {
    pub text: String,
    pub lang: Option<String>,
    pub path: Option<String>,
    pub min_body_lines: u32,
    pub unfold_until_lines: u32,
    pub cancel: Option<u32>,
}

#[napi(object)]
#[derive(Clone)]
pub struct SummarySegment {
    pub start_line: u32,
    pub end_line: u32,
    pub kind: String,
    pub label: String,
}

#[napi(object)]
pub struct SummaryResponse {
    pub segments: Vec<SummarySegment>,
    pub total_lines: u32,
    pub elided_lines: u32,
    pub language: String,
}

fn resolve_language(
    lang: Option<&str>,
    path: Option<&str>,
) -> std::result::Result<(String, tree_sitter::Language), napi::Error> {
    if let Some(id) = lang.filter(|value| !value.trim().is_empty()) {
        if let Some(spec) = language_by_id(id) {
            return Ok((spec.id.to_string(), spec.native().get_language()));
        }
        if let Some(loaded) = super::grammar::load_wasm_language(id) {
            return Ok((id.to_string(), loaded));
        }
        return Err(Error::new(
            Status::InvalidArg,
            format!("lang rejected: \"{id}\" is not linked and no grammar is installed for it"),
        ));
    }
    let Some(path) = path else {
        return Err(Error::new(
            Status::InvalidArg,
            "either lang or path must name a language".to_string(),
        ));
    };
    let spec = language_for_path(path).ok_or_else(|| {
        Error::new(
            Status::InvalidArg,
            format!("lang rejected: no linked language is known for \"{path}\"; pass lang for a WebAssembly grammar"),
        )
    })?;
    Ok((spec.id.to_string(), spec.native().get_language()))
}

fn walk_elisions(node: Node, min_body_lines: u32, depth: usize, out: &mut Vec<(u32, u32, String)>) {
    if depth >= MAX_DEPTH {
        return;
    }
    if let Some(body) = node.child_by_field_name("body") {
        let start = body.start_position().row as u32 + 1;
        let end = body.end_position().row as u32 + 1;
        if end.saturating_sub(start) + 1 >= min_body_lines {
            out.push((start.saturating_add(1), end.saturating_sub(1), node.kind().to_string()));
            return;
        }
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.is_named() {
            walk_elisions(child, min_body_lines, depth + 1, out);
        }
    }
}

pub(crate) fn run(req: &SummaryRequest, _cancel: &std::sync::atomic::AtomicBool) -> Result<SummaryResponse> {
    let (language_id, language) = resolve_language(req.lang.as_deref(), req.path.as_deref())?;
    let total_lines = req.text.lines().count() as u32;
    if total_lines <= req.unfold_until_lines {
        return Ok(SummaryResponse {
            segments: vec![SummarySegment {
                start_line: 1,
                end_line: total_lines,
                kind: "kept".to_string(),
                label: String::new(),
            }],
            total_lines,
            elided_lines: 0,
            language: language_id,
        });
    }

    let padded;
    let source = if req.text.ends_with('\n') {
        req.text.as_str()
    } else {
        padded = format!("{}\n", req.text);
        padded.as_str()
    };
    let tree: Tree = super::grammar::parse_source(&language, source)
        .map_err(|error| Error::new(Status::GenericFailure, format!("parse failed: {error}")))?;

    let mut elisions: Vec<(u32, u32, String)> = Vec::new();
    walk_elisions(tree.root_node(), req.min_body_lines.max(1), 0, &mut elisions);
    elisions.retain(|(start, end, _)| end >= start);
    elisions.sort_by_key(|(start, _, _)| *start);

    let mut merged: Vec<(u32, u32, String)> = Vec::new();
    for (start, end, label) in elisions {
        match merged.last_mut() {
            Some((_, last_end, last_label)) if start <= *last_end + 1 => {
                *last_end = (*last_end).max(end);
                *last_label = label;
            }
            _ => merged.push((start, end, label)),
        }
    }

    let mut segments: Vec<SummarySegment> = Vec::new();
    let mut line: u32 = 1;
    let mut elided_lines: u32 = 0;
    for (start, end, label) in merged {
        if start > line {
            segments.push(SummarySegment {
                start_line: line,
                end_line: start - 1,
                kind: "kept".to_string(),
                label: String::new(),
            });
        }
        segments.push(SummarySegment {
            start_line: start,
            end_line: end,
            kind: "elided".to_string(),
            label,
        });
        elided_lines += end - start + 1;
        line = end + 1;
    }
    if line <= total_lines {
        segments.push(SummarySegment {
            start_line: line,
            end_line: total_lines,
            kind: "kept".to_string(),
            label: String::new(),
        });
    }

    Ok(SummaryResponse {
        segments,
        total_lines,
        elided_lines,
        language: language_id,
    })
}

blocking_task!(SummaryTask, SummaryRequest, run, SummaryResponse);

#[napi(ts_return_type = "Promise<SummaryResponse>")]
pub fn summarize_code(request: SummaryRequest) -> AsyncTask<SummaryTask> {
    AsyncTask::new(SummaryTask { request })
}
