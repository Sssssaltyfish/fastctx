//! Text-only Code Mode selections. Chunking is independent of the display budget.
use super::{BatchReadEntry, ReadRequest, batch, data};
use crate::budget::{READ_TOKEN_BUDGET_ENV, estimate_tokens, tool_token_budget};
use crate::encoding::{ByteSource, EncodingDecision, validate_source_encoding};
use crate::file_snapshot::{CaptureDisposition, CaptureFailure, capture_classify};
use crate::model::{DATA_BYTES, ToolContent, ToolResponse, json_len};
use crate::path_codec::PathRecord;
use crate::paths::{display_path, local_target, parse_input_path};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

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
    /// Number of full preview rounds already consumed, relative to each range.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round: Option<usize>,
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
    let fresh = request.cursor.is_none();
    let cursor = request.cursor.take().unwrap_or_default();
    let (mut entries, version_candidates) = match resolve(&request, select) {
        Ok(entries) => entries,
        Err(e) => return ToolResponse::error(e),
    };
    if cursor.index >= entries.len() {
        if cursor.index == 0 && cursor.line.is_none() && cursor.round.is_none() {
            return if request.data {
                ToolResponse::data(json!({"files":[]}))
            } else {
                ToolResponse::text("(No files matched.)")
            };
        }
        return ToolResponse::error("Cursor is outside the selection.");
    }
    if cursor.round.is_some() && (request.data || cursor.line.is_some()) {
        return ToolResponse::error(
            "Preview cursor requires a readable selection without cursor.line.",
        );
    }
    if cursor.round.is_some()
        || (fresh && !request.data && crate::budget::requested_max_tokens().is_some())
    {
        return preview::display(entries, cursor);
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
        structured(request, entries, cursor.index, version_candidates)
    } else {
        display(entries, cursor.index)
    }
}

fn resolve(
    request: &ReadRequest,
    select: Vec<ReadSelection>,
) -> Result<(Vec<BatchReadEntry>, Vec<bool>), String> {
    if request.offset == Some(0) || request.limit == Some(0) {
        return Err("offset and limit must be positive.".into());
    }
    // Eligibility belongs to the original selection, before a transport
    // cursor narrows a range. Hit windows are always read-only.
    let mut candidates = vec![false; select.len()];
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
        candidates[i] = request.offset.unwrap_or(1) == 1;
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
                candidates[i] = e.offset.unwrap_or(1) == 1;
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
    Ok(entries.into_iter().map(|(i, e)| (e, candidates[i])).unzip())
}

// Decode and fingerprint the same immutable capture. Hashing the live path
// after a separate read could label stale text with a newer version.
fn read_versioned(path: &Path, display: &str, request: &ReadRequest) -> Result<Value, String> {
    let encoding = request.encoding.as_deref();
    let candidate = PathRecord::without_metadata(path, path);
    let io_error = |e| crate::paths::io_error_message(path, &e);
    let snapshot = match capture_classify(&candidate, encoding, None, None) {
        Ok(CaptureDisposition::Searchable(snapshot)) => snapshot,
        Ok(CaptureDisposition::BinarySkipped(_)) => return Err("A text file is required.".into()),
        Ok(CaptureDisposition::FileChanged) => {
            return Err(format!("{display} changed while reading."));
        }
        Ok(CaptureDisposition::EncodingRejected { rejection, .. })
        | Err(CaptureFailure::InvalidEncoding(rejection)) => return Err(rejection.message(display)),
        Err(CaptureFailure::Io(e) | CaptureFailure::Snapshot(e)) => return Err(io_error(e)),
        Err(CaptureFailure::Cancelled | CaptureFailure::EpochRetired) => {
            return Err("Reading the file was interrupted.".into());
        }
    };
    let source = ByteSource::Snapshot(&snapshot);
    let validated = match validate_source_encoding(source, encoding).map_err(io_error)? {
        EncodingDecision::Text(v) => v,
        EncodingDecision::Binary => return Err("A text file is required.".into()),
        EncodingDecision::Rejected(e) => return Err(e.message(display)),
    };
    let mut reader = BufReader::new(validated.open_source_reader(source).map_err(io_error)?);
    let offset = request.offset.unwrap_or(1);
    for _ in 1..offset {
        if reader.skip_until(b'\n').map_err(io_error)? == 0 {
            return Err("The file no longer contains the requested continuation.".into());
        }
    }
    // A trailing LF creates an empty display line with no more raw text to read.
    let last = validated
        .total_lines
        .saturating_sub(usize::from(validated.has_trailing_newline));
    let end = offset.saturating_add(request.limit.unwrap_or(usize::MAX));
    let mut bytes = Vec::new();
    let mut bounded = reader.take(DATA_BYTES as u64 + 1);
    if end > last {
        bounded.read_to_end(&mut bytes).map_err(io_error)?;
    } else {
        for _ in offset..end {
            if bounded.read_until(b'\n', &mut bytes).map_err(io_error)? == 0 {
                break;
            }
        }
    }
    let next = if bytes.len() > DATA_BYTES {
        let Some(last) = bytes[..DATA_BYTES].iter().rposition(|&c| c == b'\n') else {
            return Err("A text line exceeds 1 MiB.".into());
        };
        bytes.truncate(last + 1);
        Some(offset + bytes.iter().filter(|&&c| c == b'\n').count())
    } else {
        (end <= last).then_some(end)
    };
    let text =
        String::from_utf8(bytes).map_err(|_| validated.malformed_rejection().message(display))?;
    let mut row = json!({
        "path":display, "encoding":validated.detected.source_encoding.unwrap_or("utf-8"),
        "offset":offset, "totalLines":validated.total_lines, "nextOffset":next
    });
    if end > last {
        row["revision"] = json!(crate::revision::snapshot_revision(&snapshot).map_err(io_error)?);
    }
    row["text"] = Value::String(text);
    Ok(row)
}

fn structured(
    mut request: ReadRequest,
    entries: Vec<BatchReadEntry>,
    start: usize,
    version_candidates: Vec<bool>,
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
            Ok(metadata) if metadata.is_file() && version_candidates[index] => {
                match read_versioned(&path, &e.path, &request) {
                    Ok(row) => ToolResponse::data(row),
                    Err(reason) => ToolResponse::error(reason),
                }
            }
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
        // Use the same reversible spelling that write accepts. Keep the native
        // absolute path for I/O and account for the returned path before paging.
        if crate::ptc_display::enabled() {
            let encoded = crate::path_codec::display_path(&path);
            let shown = if path
                .components()
                .any(|c| c == std::path::Component::ParentDir)
            {
                encoded.as_str()
            } else {
                crate::ptc_display::path(&encoded)
            };
            row["path"] = json!(shown);
        }
        let mut size = json_len(&row) + 1;
        if size > remaining {
            if !files.is_empty() {
                next = Some(ReadCursor {
                    index,
                    ..Default::default()
                });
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
            next = Some(ReadCursor {
                index,
                line: more,
                round: None,
            });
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
                let cursor = serde_json::to_string(&ReadCursor {
                    index: next,
                    line,
                    round: None,
                })
                .unwrap();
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

mod preview;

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
    fn versions_are_for_raw_whole_files_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = display_path(&dir.path().join("lines.txt"));
        let raw = b"\xef\xbb\xbfalpha\r\nbeta\r\n";
        fs::write(&path, raw).unwrap();
        let out = run(json!({"data":true,"select":[
            path, {"path":path,"offset":2}, {"path":path,"limit":1},
            {"path":path,"line":1,"endLine":2},
            {"path":path,"offset":1,"limit":2},{"path":path,"limit":10}
        ]}))
        .data
        .unwrap();
        let rows = out["files"].as_array().unwrap();
        assert_eq!(rows[0]["revision"], crate::revision::revision(raw));
        assert_eq!(rows[0]["text"], "alpha\r\nbeta\r\n");
        assert_eq!(rows[3]["text"], rows[0]["text"]);
        assert!(rows[1..4].iter().all(|row| row.get("revision").is_none()));
        assert_eq!(rows[2]["text"], "alpha\r\n");
        assert_eq!(rows[2]["nextOffset"], 2);
        assert_eq!(rows[4], rows[0]);
        assert_eq!(rows[5], rows[0]);
    }

    #[test]
    fn full_file_pages_expose_same_size_edits_between_reads() {
        let dir = tempfile::tempdir().unwrap();
        let path = display_path(&dir.path().join("big.txt"));
        let mut body = format!("{}\n", "x".repeat(60_000)).repeat(20);
        fs::write(&path, &body).unwrap();
        let mut args = json!({"data":true, "select":[path], "limit":20});
        let first = run(args.clone()).data.unwrap();
        args["cursor"] = first["nextCursor"].clone();
        let second = run(args.clone()).data.unwrap();
        assert_eq!(
            first["files"][0]["revision"],
            crate::revision::revision(body.as_bytes())
        );
        assert_eq!(
            second["files"][0]["revision"],
            first["files"][0]["revision"]
        );
        assert!(second["files"][0]["nextOffset"].is_null());
        body.replace_range(0..1, "y");
        fs::write(&path, &body).unwrap();
        let changed = run(args).data.unwrap();
        assert_ne!(
            changed["files"][0]["revision"],
            first["files"][0]["revision"]
        );
        assert_eq!(changed["files"][0]["text"], second["files"][0]["text"]);
    }

    #[test]
    fn bounded_preview_rounds_resume_relative_to_each_window() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = crate::paths::canonical_existing(dir.path()).unwrap();
        for name in ["first", "second", "third"] {
            let lines = (1..=36)
                .map(|i| format!("{name} item {i}"))
                .collect::<Vec<_>>();
            fs::write(cwd.join(name), lines.join("\n")).unwrap();
        }
        let ptc = std::sync::Arc::new(crate::session::SessionEnvironment::new(
            cwd,
            vec![("FASTCTX_PTC".into(), "1".into())],
        ));
        ptc.activate(|| {
            let mut args = json!({"select":[
                {"path":"first","offset":2,"limit":30},
                {"path":"second","offset":11,"limit":12},
                {"path":"third","offset":33},
                {"path":"absent"}
            ]});
            let mut rows = HashMap::<String, Vec<usize>>::new();
            let mut diagnostics = 0;
            let mut partial_round = false;
            let mut finished = false;
            for page in 0..50 {
                let cap = if page == 0 { 80 } else { 27 };
                let response =
                    crate::budget::REQUESTED_MAX_TOKENS.sync_scope(Some(cap), || run(args.clone()));
                assert!(!response.is_error, "{response:?}");
                let ToolContent::Text(body) = &response.content[0] else {
                    panic!()
                };
                assert!(estimate_tokens(body) <= cap, "{body}");
                diagnostics += usize::from(body.contains("absent"));
                for row in body.lines() {
                    if let Some((n, text)) = row.split_once('\t') {
                        let (name, num) = text.split_once(" item ").unwrap();
                        assert_eq!(n, num);
                        rows.entry(name.to_owned())
                            .or_default()
                            .push(n.parse().unwrap());
                    }
                }
                if page == 0 {
                    assert_eq!(rows.len(), 3, "{body}");
                }
                let Some((_, tail)) = body.rsplit_once("cursor:") else {
                    finished = true;
                    break;
                };
                args["cursor"] = serde_json::from_str(tail.trim_end_matches(']')).unwrap();
                assert!(args["cursor"]["round"].is_number());
                partial_round |= args["cursor"]["index"] != 0;
            }
            assert!(finished && partial_round);
            assert_eq!(diagnostics, 1);
            assert_eq!(rows["first"], (2..=31).collect::<Vec<_>>());
            assert_eq!(rows["second"], (11..=22).collect::<Vec<_>>());
            assert_eq!(rows["third"], (33..=36).collect::<Vec<_>>());
        });
    }

    #[test]
    fn oversized_preview_line_does_not_block_other_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = crate::paths::canonical_existing(dir.path()).unwrap();
        fs::write(
            cwd.join("wide"),
            format!("skip\n{}\nafter", "Xy!".repeat(800)),
        )
        .unwrap();
        fs::write(cwd.join("small"), "visible").unwrap();
        let ptc = std::sync::Arc::new(crate::session::SessionEnvironment::new(
            cwd,
            vec![("FASTCTX_PTC".into(), "1".into())],
        ));
        ptc.activate(|| {
            let mut args = json!({"select":[{"path":"wide","offset":2},"small"]});
            let response =
                crate::budget::REQUESTED_MAX_TOKENS.sync_scope(Some(60), || run(args.clone()));
            let ToolContent::Text(body) = &response.content[0] else {
                panic!()
            };
            assert!(estimate_tokens(body) <= 60);
            assert!(
                body.contains("wide\n2\t[omitted") && body.contains("small\n1\tvisible"),
                "{body}"
            );
            let (_, tail) = body.rsplit_once("cursor:").unwrap();
            args["cursor"] = serde_json::from_str(tail.trim_end_matches(']')).unwrap();
            let resumed = run(args);
            let ToolContent::Text(last) = &resumed.content[0] else {
                panic!()
            };
            assert_eq!(last, "wide\n3\tafter");
        });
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
