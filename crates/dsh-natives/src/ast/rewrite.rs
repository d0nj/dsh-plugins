use napi::bindgen_prelude::*;
use napi_derive::napi;

use ast_grep_core::matcher::Pattern;
use ast_grep_core::tree_sitter::StrDoc;
use ast_grep_core::AstGrep;

use crate::ast::lang::{language_by_id, language_for_path, LangSpec, Native};

#[napi(object)]
pub struct AstRewriteRequest {
    pub text: String,
    pub pattern: String,
    pub rewrite: String,
    pub lang: Option<String>,
    pub path: Option<String>,
    pub max_replacements: u32,
    pub cancel: Option<u32>,
}

#[napi(object)]
pub struct AstRewriteResponse {
    pub content: String,
    pub replacements: u32,
}

fn resolve_spec(lang: Option<&str>, path: Option<&str>) -> Result<&'static LangSpec> {
    if let Some(id) = lang {
        if !id.trim().is_empty() {
            return language_by_id(id).ok_or_else(|| {
                Error::new(
                    Status::InvalidArg,
                    format!("lang rejected: \"{id}\" is not a language this build supports"),
                )
            });
        }
    }
    let Some(path) = path else {
        return Err(Error::new(
            Status::InvalidArg,
            "either lang or path must name a language".to_string(),
        ));
    };
    language_for_path(path).ok_or_else(|| {
        Error::new(
            Status::InvalidArg,
            format!("lang rejected: no language is known for \"{path}\""),
        )
    })
}

pub(crate) fn run(req: &AstRewriteRequest, _cancel: &std::sync::atomic::AtomicBool) -> Result<AstRewriteResponse> {
    let spec = resolve_spec(req.lang.as_deref(), req.path.as_deref())?;
    let native: Native = spec.native();
    let pattern = Pattern::try_new(&req.pattern, native.clone())
        .map_err(|error| Error::new(Status::InvalidArg, format!("pattern rejected: {error}")))?;
    let pending_newline = spec.id == "markdown" && !req.text.ends_with('\n');
    let source = if pending_newline {
        format!("{}\n", req.text)
    } else {
        req.text.clone()
    };
    let doc = StrDoc::try_new(&source, native)
        .map_err(|error| Error::new(Status::GenericFailure, format!("parse failed: {error}")))?;
    let mut ast = AstGrep::doc(doc);
    let edits = ast.root().replace_all(&pattern, req.rewrite.as_str());
    let replacements = edits.len() as u32;
    if replacements == 0 {
        return Ok(AstRewriteResponse {
            content: req.text.clone(),
            replacements: 0,
        });
    }
    let cap = req.max_replacements.max(1);
    if replacements > cap {
        return Err(Error::new(
            Status::InvalidArg,
            format!("too many replacements: {replacements} exceeds the cap of {cap}"),
        ));
    }
    for edit in edits.into_iter().rev() {
        ast.edit(edit)
            .map_err(|error| Error::new(Status::GenericFailure, format!("rewrite failed: {error}")))?;
    }
    let generated = ast.generate();
    let content = match generated.strip_suffix('\n') {
        Some(stripped) if pending_newline => stripped.to_string(),
        _ => generated,
    };
    Ok(AstRewriteResponse {
        content,
        replacements,
    })
}

blocking_task!(AstRewriteTask, AstRewriteRequest, run, AstRewriteResponse);

#[napi(ts_return_type = "Promise<AstRewriteResponse>")]
pub fn ast_rewrite(request: AstRewriteRequest) -> AsyncTask<AstRewriteTask> {
    AsyncTask::new(AstRewriteTask { request })
}
