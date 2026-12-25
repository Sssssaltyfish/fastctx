//! Text-only Code Mode selections. Chunking is independent of the display budget.
use super::{BatchReadEntry, ReadRequest, batch, data};
use crate::budget::{READ_TOKEN_BUDGET_ENV, estimate_tokens, tool_token_budget};
use crate::model::{DATA_BYTES, ToolContent, ToolResponse, json_len};
use crate::paths::{display_path, local_target, parse_input_path};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(untagged, deny_unknown_fields)]
pub enum ReadSelection {
    Pattern(String),
    Range(BatchReadEntry),
    Hit {
        path: String,
        line: usize,
        #[serde(rename = "endLine")]
        end_line: Option<usize>,
    },
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReadCursor {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

pub(super) fn read(mut request: ReadRequest, select: Vec<ReadSelection>) -> ToolResponse {
    if request.file_path.is_some()
        || request.files.is_some()
        || request.paths.is_some()
        || request.pages.is_some()
        || request.view.is_some()
        || request.pdf_mode.is_some()
    {
        return ToolResponse::error(
            "select is an alternative to file_path, files and paths for text reads only.",
        );
    }
    let cursor = request.cursor.take().unwrap_or_default();
    let mut entries = match resolve(&request, select) {
        Ok(entries) => entries,
        Err(e) => return ToolResponse::error(e),
    };
    if cursor.index >= entries.len() {
        if cursor.index == 0 && cursor.line.is_none() {
            return if request.data {
                ToolResponse::data(json!({"files":[]}))
            } else {
                ToolResponse::text("(No files matched.)")
            };
        }
        return ToolResponse::error("Cursor is outside the selection.");
    }
    if let Some(line) = cursor.line {
        let entry = &mut entries[cursor.index];
        let start = entry.offset.unwrap_or(1);
        if line < start || entry.limit.is_some_and(|n| line - start >= n) {
            return ToolResponse::error("Cursor is outside the requested line range.");
        }
        entry.limit = entry.limit.map(|n| n - (line - start));
        entry.offset = Some(line);
    }
    if request.data {
        structured(request, entries, cursor.index)
    } else {
        display(entries, cursor.index)
    }
}

fn resolve(
    request: &ReadRequest,
    select: Vec<ReadSelection>,
) -> Result<Vec<BatchReadEntry>, String> {
    if request.offset == Some(0) || request.limit == Some(0) {
        return Err("offset and limit must be positive.".into());
    }
    let mut entries = Vec::new();
    let mut hits: HashMap<String, Vec<(usize, usize, usize)>> = HashMap::new();
    let patterns = select
        .iter()
        .enumerate()
        .filter_map(|(i, item)| {
            if let ReadSelection::Pattern(pattern) = item {
                Some((i, pattern.as_str()))
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    for (i, path) in crate::file_selection::expand(&patterns)? {
        entries.push((
            i,
            BatchReadEntry {
                path,
                offset: request.offset,
                limit: request.limit,
                encoding: request.encoding.clone(),
            },
        ));
    }
    for (i, item) in select.into_iter().enumerate() {
        match item {
            ReadSelection::Pattern(_) => (),
            ReadSelection::Range(mut e) => {
                e.offset = e.offset.or(request.offset);
                e.limit = e.limit.or(request.limit);
                e.encoding = e.encoding.or_else(|| request.encoding.clone());
                if e.offset == Some(0) || e.limit == Some(0) {
                    return Err("offset and limit must be positive.".into());
                }
                e.path = display_path(&local_target(&e.path)?);
                entries.push((i, e));
            }
            ReadSelection::Hit {
                path,
                line,
                end_line,
            } => {
                let end = end_line.unwrap_or(line);
                if line == 0 || end < line {
                    return Err("A grep hit requires 1 <= line <= endLine.".into());
                }
                let start = line.saturating_sub(request.before.unwrap_or(0)).max(1);
                let stop = end.saturating_add(request.after.unwrap_or(0));
                let path = crate::path_codec::parse_input_path(&path)
                    .and_then(crate::paths::session_path)?;
                let display = display_path(&path);
                if parse_input_path(&display) != path {
                    return Err("Cannot represent a search path as a text filename.".into());
                }
                hits.entry(display).or_default().push((start, stop, i));
            }
        }
    }
    if hits.is_empty()
        && (request.before.is_some() || request.after.is_some())
        && !entries.is_empty()
    {
        return Err("before and after require grep hits.".into());
    }
    if !hits.is_empty() && (request.offset.is_some() || request.limit.is_some()) {
        return Err("Use before and after instead of offset or limit for grep hits.".into());
    }
    // Merge overlapping windows even if the caller ranked hits out of source order.
    // A merged window keeps the earliest original position of its constituent hits.
    for (path, mut windows) in hits {
        windows.sort_unstable();
        let mut windows = windows.into_iter().peekable();
        while let Some((start, mut stop, mut index)) = windows.next() {
            while let Some((_, last, i)) = windows.next_if(|&(first, _, _)| first <= stop) {
                stop = stop.max(last);
                index = index.min(i);
            }
            entries.push((
                index,
                BatchReadEntry {
                    path: path.clone(),
                    offset: Some(start),
                    limit: Some(stop - start + 1),
                    encoding: request.encoding.clone(),
                },
            ));
        }
    }
    entries.sort_by_key(|(i, _)| *i);
    Ok(entries.into_iter().map(|(_, e)| e).collect())
}

fn structured(
    mut request: ReadRequest,
    entries: Vec<BatchReadEntry>,
    start: usize,
) -> ToolResponse {
    // Reserve response envelope and the longest possible cursor (two usize fields).
    let mut remaining = DATA_BYTES - 128;
    let mut files = Vec::new();
    let mut next = None;
    for (index, e) in entries.into_iter().enumerate().skip(start) {
        request.offset = e.offset;
        request.limit = e.limit;
        request.encoding = e.encoding;
        let path = parse_input_path(&e.path);
        let mut response = match std::fs::metadata(&path) {
            Ok(metadata) if metadata.is_file() => data::read(&path, &e.path, &request),
            Ok(_) => ToolResponse::error(format!("Not a regular text file: {}", e.path)),
            Err(err) => ToolResponse::error(crate::paths::io_error_message(&path, &err)),
        };
        let mut row = match response.data.take() {
            Some(row) => row,
            None => match response.content.into_iter().next() {
                Some(ToolContent::Text(error)) => json!({"path":e.path,"error":error}),
                _ => return ToolResponse::error("Unexpected non-text selection result."),
            },
        };
        let mut size = json_len(&row) + 1;
        if size > remaining {
            if !files.is_empty() {
                next = Some(ReadCursor { index, line: None });
                break;
            }
            // Raw bytes can fit the read buffer while JSON escaping overflows the wire budget.
            // A split must end on a complete line, preserving its original line terminator.
            let Value::String(mut text) = row["text"].take() else {
                return ToolResponse::error("Selection error exceeds 1 MiB.");
            };
            // Reserve space for the continuation line number replacing null and the
            // string quotes. Count escapes exactly, without re-encoding every prefix.
            let allowance = remaining.saturating_sub(json_len(&row) + 24);
            let mut cost = 0;
            let mut keep = 0;
            let mut line = e.offset.unwrap_or(1);
            for (pos, b) in text.bytes().enumerate() {
                cost += match b {
                    b'"' | b'\\' | b'\n' | b'\r' | b'\t' | 8 | 12 => 2,
                    0..=31 => 6,
                    _ => 1,
                };
                if cost > allowance {
                    break;
                }
                if b == b'\n' {
                    keep = pos + 1;
                    line += 1;
                }
            }
            if keep == 0 {
                return ToolResponse::error(
                    "One encoded text line exceeds the 1 MiB response budget.",
                );
            }
            text.truncate(keep);
            row["nextOffset"] = json!(line);
            row["text"] = Value::String(text);
            size = json_len(&row) + 1;
        }
        remaining -= size;
        let end = e
            .offset
            .unwrap_or(1)
            .saturating_add(e.limit.unwrap_or(usize::MAX));
        let more = row["nextOffset"]
            .as_u64()
            .map(|n| n as usize)
            .filter(|&line| line < end);
        files.push(row);
        if more.is_some() {
            next = Some(ReadCursor { index, line: more });
            break;
        }
    }
    let mut result = json!({});
    result["files"] = Value::Array(files);
    if let Some(cursor) = next {
        result["nextCursor"] = json!(cursor);
    }
    ToolResponse::data(result)
}

fn display(entries: Vec<BatchReadEntry>, start: usize) -> ToolResponse {
    let budget = match tool_token_budget(READ_TOKEN_BUDGET_ENV) {
        Ok(b) => b,
        Err(e) => return ToolResponse::error(e),
    };
    let mut body = String::new();
    let mut previous = None;
    let total = entries.len();
    for (index, entry) in entries.iter().enumerate().skip(start) {
        let prepared = batch::prepare_entry(entry, budget.value);
        let candidate = |segment: String, line: Option<usize>| {
            let next = if line.is_some() { index } else { index + 1 };
            let separator = if body.is_empty() { "" } else { "\n\n" };
            let mut output = format!("{body}{separator}{segment}");
            let end = output.len();
            if next < total {
                let cursor = serde_json::to_string(&ReadCursor { index: next, line }).unwrap();
                output.push_str(&format!("\n\n[Partial: repeat with cursor:{cursor}]"));
            }
            (estimate_tokens(&output) <= budget.value).then_some((output, end))
        };
        let page = match prepared.outcome {
            batch::PreparedOutcome::Message(message) => candidate(
                format!(
                    "=== {} ===\n{message}",
                    crate::ptc_display::path(&prepared.path)
                ),
                None,
            ),
            batch::PreparedOutcome::Content(content) => {
                let count = content.lines.len();
                let prefix = |n| {
                    let next = (n < count || !content.slice_complete)
                        .then_some(content.first.saturating_add(n));
                    candidate(batch::content_segment(&prepared.path, &content, n), next)
                };
                if count == 0 {
                    None
                } else if let Some(full) = prefix(count) {
                    if !content.slice_complete {
                        return ToolResponse::text(full.0);
                    }
                    Some(full)
                } else {
                    let (mut lo, mut hi, mut best) = (1, count - 1, None);
                    while lo <= hi {
                        let n = lo + (hi - lo) / 2;
                        if let Some((out, _)) = prefix(n) {
                            best = Some(out);
                            lo = n + 1;
                        } else {
                            hi = n - 1;
                        }
                    }
                    if let Some(out) = best {
                        return ToolResponse::text(out);
                    }
                    None
                }
            }
        };
        let Some((output, end)) = page else {
            return previous.map_or_else(|| batch::budget_too_small(budget), ToolResponse::text);
        };
        body = output[..end].to_owned();
        previous = Some(output);
    }
    ToolResponse::text(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn run(args: Value) -> ToolResponse {
        super::super::read_file(serde_json::from_value(args).unwrap())
    }

    #[test]
    fn mixed_ranges_and_large_batches_preserve_order_and_explicit_limits() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| display_path(&dir.path().join(name));
        for n in 0..40 {
            fs::write(file(&format!("{n:02}.txt")), format!("first\n{n}\nlast")).unwrap();
        }
        let result = run(json!({
            "data":true, "offset":2, "limit":1,
            "select":[{"path":file("00.txt"),"offset":1}, file("*.txt"),
                      {"path":file("00.txt"),"offset":3}, {"path":file("missing")}]
        }))
        .data
        .unwrap();
        let files = result["files"].as_array().unwrap();
        assert_eq!(files.len(), 43);
        assert_eq!(files[0]["text"], "first\n");
        assert_eq!(files[1]["text"], "0\n");
        assert_eq!(files[40]["text"], "39\n");
        assert_eq!(files[41]["text"], "last");
        assert!(files[42]["error"].is_string());
        assert!(result.get("nextCursor").is_none());
        assert_eq!(
            run(json!({"data":true,"select":[]})).data.unwrap()["files"],
            json!([])
        );
    }

    #[test]
    fn unsorted_hits_merge_windows_without_merging_unrelated_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let path = display_path(&dir.path().join("[ab].txt"));
        fs::write(&path, "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12").unwrap();
        let selection = json!([
            {"path":path,"line":5,"endLine":6},
            {"path":path,"line":11},
            {"path":path,"line":1},
            {"path":path,"line":3}
        ]);
        let result = run(json!({"data":true, "select":selection, "before":1,"after":1}))
            .data
            .unwrap();
        let files = result["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0]["text"], "1\n2\n3\n4\n5\n6\n7\n");
        assert_eq!(files[1]["text"], "10\n11\n12");
        assert!(run(json!({"select":selection,"limit":1})).is_error);
        assert!(run(json!({"select":[{"path":path,"line":5,"endLine":4}]})).is_error);
        assert!(run(json!({"select":[{"path":path,"line":0}]})).is_error);
    }

    #[test]
    fn escaped_page_resumes_inside_one_range_then_advances_to_next_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = display_path(&dir.path().join("big.txt"));
        let next = display_path(&dir.path().join("next.txt"));
        let line = format!("{}\r\n", "\\".repeat(60_000));
        fs::write(&path, format!("skip\n{}past-limit", line.repeat(13))).unwrap();
        fs::write(&next, "other").unwrap();
        let mut args = json!({
            "data":true, "select":[{"path":path,"offset":2,"limit":13}, next]
        });
        let a = run(args.clone()).data.unwrap();
        assert!(json_len(&a) <= DATA_BYTES);
        assert_eq!(a["nextCursor"]["index"], 0);
        assert_eq!(a["nextCursor"]["line"], a["files"][0]["nextOffset"]);
        args["cursor"] = a["nextCursor"].clone();
        let b = run(args).data.unwrap();
        assert!(json_len(&b) <= DATA_BYTES);
        assert_eq!(b["files"][0]["offset"], a["nextCursor"]["line"]);
        let joined = a["files"][0]["text"].as_str().unwrap().to_owned()
            + b["files"][0]["text"].as_str().unwrap();
        assert_eq!(joined.len(), line.len() * 13);
        assert!(joined == line.repeat(13));
        assert_eq!(b["files"][1]["text"], "other");
        assert!(b.get("nextCursor").is_none());
    }

    #[test]
    fn readable_cursor_continues_the_same_bounded_window() {
        let dir = tempfile::tempdir().unwrap();
        let path = display_path(&dir.path().join("lines.txt"));
        let lines = (1..=80).map(|i| format!("row {i}")).collect::<Vec<_>>();
        fs::write(&path, lines.join("\n")).unwrap();
        let mut args = json!({"select":[{"path":path,"offset":3,"limit":70}]});
        let mut numbers = Vec::new();
        for _ in 0..40 {
            let _cap = crate::budget::ResponseBudgetCeiling::install(160);
            let result = run(args.clone());
            assert!(!result.is_error, "{result:?}");
            let ToolContent::Text(output) = &result.content[0] else {
                panic!()
            };
            assert!(estimate_tokens(output) <= 160);
            numbers.extend(output.lines().filter_map(|l| {
                l.split_once("\trow ")
                    .map(|(_, n)| n.parse::<usize>().unwrap())
            }));
            let Some((_, tail)) = output.rsplit_once("cursor:") else {
                break;
            };
            args["cursor"] = serde_json::from_str(tail.trim_end_matches(']')).unwrap();
        }
        assert_eq!(numbers, (3..=72).collect::<Vec<_>>());
    }
}
