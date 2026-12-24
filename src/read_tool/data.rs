//! Decoded text for Code Mode. Preserve line endings, never render line numbers.
use super::{BatchReadEntry, ReadRequest, read_file};
use crate::encoding::{EncodingDecision, StreamDecodeFailure, validate_file_encoding};
use crate::model::{DATA_BYTES, ToolContent, ToolResponse, json_len};
use serde_json::{Value, json};
use std::path::Path;

pub(super) fn batch(mut request: ReadRequest, entries: Vec<BatchReadEntry>) -> ToolResponse {
    let mut files = Vec::with_capacity(entries.len());
    let mut bytes = 0;
    for entry in entries {
        request.file_path = Some(entry.path);
        request.offset = entry.offset;
        request.limit = entry.limit;
        request.encoding = entry.encoding;
        let result = read_file(request.clone());
        let file = match result.data {
            Some(value) => value,
            None => match result.content.first() {
                Some(ToolContent::Text(message)) => {
                    json!({"path": request.file_path,"error":message})
                }
                _ => return ToolResponse::error("Unexpected non-text batch result."),
            },
        };
        bytes += json_len(&file);
        if bytes > DATA_BYTES {
            return ToolResponse::error(
                "Batch exceeds 1 MiB. Request fewer files or shorter ranges.",
            );
        }
        files.push(file);
    }
    let mut batch = json!({});
    batch["files"] = Value::Array(files);
    ToolResponse::data(batch)
}

pub(super) fn read(path: &Path, display: &str, request: &ReadRequest) -> ToolResponse {
    let start = request.offset.unwrap_or(1);
    let limit = request.limit.unwrap_or(usize::MAX);
    if start == 0 || limit == 0 {
        return ToolResponse::error("offset and limit must be positive.");
    }
    let validated = match validate_file_encoding(path, request.encoding.as_deref()) {
        Ok(EncodingDecision::Text(v)) => v,
        Ok(EncodingDecision::Binary) => {
            return ToolResponse::error("data=true requires a text file.");
        }
        Ok(EncodingDecision::Rejected(e)) => return ToolResponse::error(e.message(display)),
        Err(e) => return ToolResponse::error(crate::paths::io_error_message(path, &e)),
    };
    let end = start.saturating_add(limit);
    let mut line = 1usize;
    let mut text = String::new();
    let mut complete_bytes = 0;
    let mut overflow = false;
    let result = validated.stream_text(path, |chunk| {
        for part in chunk.split_inclusive('\n') {
            if line >= start {
                if text.len() + part.len() > DATA_BYTES {
                    overflow = true;
                    text.truncate(complete_bytes);
                    return false;
                }
                text.push_str(part);
            }
            if part.ends_with('\n') {
                line += 1;
                complete_bytes = text.len();
                if line >= end {
                    return false;
                }
            }
        }
        true
    });
    if let Err(err) = result {
        return ToolResponse::error(match err {
            StreamDecodeFailure::Io(e) => crate::paths::io_error_message(path, &e),
            StreamDecodeFailure::Malformed => validated.malformed_rejection().message(display),
        });
    }
    if overflow && text.is_empty() {
        return ToolResponse::error(
            "A text line exceeds 1 MiB. Use a narrower search or hex view.",
        );
    }
    let next = if overflow {
        Some(line)
    } else {
        // The line-numbered view counts an empty logical line after a final LF.
        // That row has no bytes left to return in a raw text slice.
        let last = validated
            .total_lines
            .saturating_sub(usize::from(validated.has_trailing_newline));
        (end <= last).then_some(end)
    };
    let mut result = json!({
        "path":display, "encoding":validated.detected.source_encoding.unwrap_or("utf-8"),
        "offset":start, "totalLines":validated.total_lines, "nextOffset":next
    });
    result["text"] = Value::String(text);
    ToolResponse::data(result)
}
