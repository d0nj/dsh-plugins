use napi::bindgen_prelude::*;
use napi_derive::napi;

use crate::text;

#[napi(object)]
pub struct ReadRequest {
    pub content: String,
    pub offset: u32,
    pub limit: u32,
    pub max_line_length: u32,
    pub max_bytes: u32,
    pub cancel: Option<u32>,
}

#[napi(object)]
#[derive(Clone)]
pub struct ReadLine {
    pub number: u32,
    pub text: String,
}

#[napi(object)]
pub struct ReadResponse {
    pub lines: Vec<ReadLine>,
    pub total_lines: u32,
}

fn render_line(line: &str, max_line_length: usize) -> String {
    if line.chars().count() <= max_line_length {
        return line.to_string();
    }
    let cut: String = line.chars().take(max_line_length).collect();
    format!("{cut}... (line truncated to {max_line_length} chars)")
}

fn run(req: &ReadRequest, _cancel: &std::sync::atomic::AtomicBool) -> Result<ReadResponse> {
    let offset = req.offset.max(1) as usize;
    let limit = req.limit.max(1) as usize;
    let max_line_length = req.max_line_length.max(1) as usize;
    let max_bytes = req.max_bytes.max(1) as usize;

    let content = req.content.as_str();
    let bytes = content.as_bytes();
    let mut lines: Vec<ReadLine> = Vec::new();
    let mut total_lines: u32 = 0;
    let mut used_bytes: usize = 0;
    let mut start = 0usize;

    while start < bytes.len() {
        let end = memchr_newline(bytes, start);
        let raw = &content[start..end];
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        total_lines = total_lines.saturating_add(1);
        let number = total_lines as usize;
        if number >= offset && lines.len() < limit {
            let rendered = render_line(line, max_line_length);
            let cost = if lines.is_empty() {
                rendered.len()
            } else {
                rendered.len() + 1
            };
            if used_bytes + cost <= max_bytes {
                used_bytes += cost;
                lines.push(ReadLine {
                    number: total_lines,
                    text: rendered,
                });
            }
        }
        if end == bytes.len() {
            break;
        }
        start = end + 1;
    }

    Ok(ReadResponse { lines, total_lines })
}

fn memchr_newline(bytes: &[u8], from: usize) -> usize {
    match bytes[from..].iter().position(|byte| *byte == b'\n') {
        Some(offset) => from + offset,
        None => bytes.len(),
    }
}

blocking_task!(ReadTask, ReadRequest, run, ReadResponse);

#[napi(ts_return_type = "Promise<ReadResponse>")]
pub fn read_window(request: ReadRequest) -> AsyncTask<ReadTask> {
    AsyncTask::new(ReadTask { request })
}

pub fn normalize_newlines(input: &str) -> String {
    input.replace("\r\n", "\n")
}

pub fn dominant_crlf(input: &str) -> bool {
    let sample: &str = text::truncate_utf8(input, 4096);
    let crlf = sample.matches("\r\n").count();
    let lf = sample.matches('\n').count();
    crlf > lf - crlf
}

pub fn restore_newlines(input: &str, crlf: bool) -> String {
    if crlf {
        input.replace('\n', "\r\n")
    } else {
        input.to_string()
    }
}
