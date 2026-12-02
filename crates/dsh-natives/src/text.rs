pub fn strip_eol(text: &str) -> &str {
    text.strip_suffix('\n')
        .map(|t| t.strip_suffix('\r').unwrap_or(t))
        .unwrap_or(text)
}

pub fn truncate_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

pub fn preview_line(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    format!("{} (line truncated)", truncate_utf8(text, max_bytes))
}

pub fn first_line_preview(text: &str, max_chars: usize) -> String {
    let first = text.split('\n').next().unwrap_or("");
    let trimmed = first.trim_end();
    let mut preview: String = trimmed.chars().take(max_chars).collect();
    let cut = trimmed.chars().count() > max_chars;
    let more_lines = text.contains('\n');
    if cut || more_lines {
        preview.push_str(" …");
    }
    preview
}
