use napi::bindgen_prelude::*;
use napi_derive::napi;

use crate::read::{dominant_crlf, normalize_newlines, restore_newlines};

#[napi(object)]
pub struct EditRequest {
    pub text: String,
    pub old_string: String,
    pub new_string: String,
    pub replace_all: bool,
    pub cancel: Option<u32>,
}

#[napi(object)]
pub struct EditResponse {
    pub outcome: String,
    pub content: String,
    pub replacements: u32,
}

fn count_occurrences(haystack: &str, needle: &str) -> u32 {
    let mut count = 0u32;
    let mut from = 0usize;
    while let Some(found) = haystack[from..].find(needle) {
        count = count.saturating_add(1);
        from += found + needle.len();
        if from >= haystack.len() {
            break;
        }
    }
    count
}

fn run(req: &EditRequest, _cancel: &std::sync::atomic::AtomicBool) -> Result<EditResponse> {
    if req.old_string.is_empty() || req.old_string == req.new_string {
        return Err(Error::new(
            Status::InvalidArg,
            "old_string and new_string must differ",
        ));
    }

    let crlf = dominant_crlf(&req.text);
    let text = normalize_newlines(&req.text);
    let old = normalize_newlines(&req.old_string);
    let new = normalize_newlines(&req.new_string);

    let replacements = count_occurrences(&text, &old);
    if replacements == 0 {
        return Ok(EditResponse {
            outcome: "notFound".to_string(),
            content: String::new(),
            replacements: 0,
        });
    }
    if replacements > 1 && !req.replace_all {
        return Ok(EditResponse {
            outcome: "ambiguous".to_string(),
            content: String::new(),
            replacements,
        });
    }

    let replaced = text.replace(&old, &new);
    Ok(EditResponse {
        outcome: "ok".to_string(),
        content: restore_newlines(&replaced, crlf),
        replacements,
    })
}

blocking_task!(EditTask, EditRequest, run, EditResponse);

#[napi(ts_return_type = "Promise<EditResponse>")]
pub fn edit_content(request: EditRequest) -> AsyncTask<EditTask> {
    AsyncTask::new(EditTask { request })
}
