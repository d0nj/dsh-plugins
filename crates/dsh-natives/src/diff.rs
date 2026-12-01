use napi::bindgen_prelude::*;
use napi_derive::napi;
use similar::{ChangeTag, TextDiff};

#[napi(object)]
pub struct DiffHunk {
    pub old_text: Option<String>,
    pub new_text: String,
}

#[napi]
pub fn diff_hunks(before: String, after: String, context: u32) -> Result<Vec<DiffHunk>> {
    let diff = TextDiff::from_lines(before.as_str(), after.as_str());
    let radius = context as usize;
    let mut hunks: Vec<DiffHunk> = Vec::new();

    for group in diff.grouped_ops(radius) {
        let mut old_lines: Vec<String> = Vec::new();
        let mut new_lines: Vec<String> = Vec::new();
        for op in group {
            for change in diff.iter_changes(&op) {
                let text = change.value().trim_end_matches('\n').to_string();
                match change.tag() {
                    ChangeTag::Delete => old_lines.push(text),
                    ChangeTag::Insert => new_lines.push(text),
                    ChangeTag::Equal => {
                        old_lines.push(text.clone());
                        new_lines.push(text);
                    }
                }
            }
        }
        if old_lines.is_empty() && new_lines.is_empty() {
            continue;
        }
        hunks.push(DiffHunk {
            old_text: if old_lines.is_empty() {
                None
            } else {
                Some(old_lines.join("\n"))
            },
            new_text: new_lines.join("\n"),
        });
    }

    Ok(hunks)
}

#[napi]
pub fn diff_changed(before: String, after: String) -> bool {
    before != after
}
