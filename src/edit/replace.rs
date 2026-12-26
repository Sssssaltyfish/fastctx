//! Two-pass batch replacement with full blast-radius counting and per-file CAS commits.

use super::document::TextDocument;
use super::locks::{FilePathLock, PathIdentity};
use super::{ReplaceEdit, ReplaceRequest, ReplaceService, edit_token_budget, plural};
use crate::budget::{
    GLOBAL_TOKEN_BUDGET_ENV, assemble_text, estimate_tokens, tool_token_budget_for_required,
};
use crate::glob_filter::{GlobPatterns, PathGlobFilter};
use crate::model::ToolResponse;
use crate::skip_report::{SkipTally, terminal_with_skips};
use regex::{Captures, Regex, RegexBuilder};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

/// The paths a walk never entered: those worth listing, and how many there were.
#[derive(Clone, Copy)]
struct Unreachable<'a> {
    issues: &'a [Issue],
    total: usize,
}

const MAX_CANDIDATES: usize = 10_000;
const MAX_STORED_PREVIEWS: usize = 100_000;

#[derive(Debug)]
struct AnalyzedFile {
    path: String,
    name_identity: PathIdentity,
    identity: PathIdentity,
    revision: String,
    matches: usize,
    steps: Vec<usize>,
    previews: Vec<String>,
    previews_truncated: bool,
    used_fallback: bool,
}

#[derive(Debug, serde::Serialize)]
struct Issue {
    path: String,
    message: String,
}

#[derive(Debug)]
struct ReportGroup {
    lines: Vec<String>,
}

pub(super) fn replace(
    editor: &ReplaceService,
    request: ReplaceRequest,
    max_file_size_mib: u64,
) -> ToolResponse {
    if let Some(changes) = request.changes {
        if changes.is_empty()
            || request.path != "."
            || !request.data
            || request.pattern.is_some()
            || request.replacement.is_some()
            || request.edits.is_some()
            || request.paths.is_some()
            || request.glob.is_some()
            || request.literal.is_some()
            || request.literal_replacement.is_some()
            || request.case_insensitive.is_some()
            || request.dot_all.is_some()
            || request.max_replacements.is_some()
            || request.expect.is_some()
            || request.dry_run.is_some()
            || request.encoding.is_some()
            || request.fallback_encoding.is_some()
        {
            return ToolResponse::error(
                "Use only a nonempty changes list, path '.' and structured output for whole-file writes.",
            );
        }
        return super::write::write_files(editor, changes, max_file_size_mib);
    }
    let budget = match edit_token_budget() {
        Ok(budget) => budget,
        Err(error) => return ToolResponse::error(error),
    };
    if request.path.is_empty() {
        return ToolResponse::error(
            "The path parameter is required. Give the file or directory to edit.",
        );
    }
    let root = match resolve_root(&request.path) {
        Ok(root) => root,
        Err(error) => return ToolResponse::error(error),
    };
    let single_file = root.is_file();
    if single_file && request.fallback_encoding.is_some() {
        return ToolResponse::error(
            "The fallback_encoding parameter only applies to directory targets; use encoding for a single file.",
        );
    }
    if !single_file && request.encoding.is_some() {
        return ToolResponse::error(
            "The encoding parameter only applies to single-file targets; use fallback_encoding for a directory.",
        );
    }
    if let Some(encoding) = request.encoding.as_deref()
        && let Err(rejection) = crate::encoding::canonical_encoding_label(encoding)
    {
        return ToolResponse::error(rejection.message(&crate::paths::display_path(&root)));
    }
    if let Some(encoding) = request.fallback_encoding.as_deref()
        && let Err(rejection) = crate::encoding::canonical_encoding_label(encoding)
    {
        return ToolResponse::error(rejection.message(&crate::paths::display_path(&root)));
    }
    let edits = match compile_edits(&request) {
        Ok(edits) => edits,
        Err(error) => return ToolResponse::error(error),
    };
    let glob = match build_glob(request.glob.as_ref()) {
        Ok(glob) => glob,
        Err(error) => return ToolResponse::error(error),
    };
    let mut collected =
        match crate::traversal::collect_project_candidates(&root, glob.as_ref(), None) {
            Ok(collected) => collected,
            Err(error) => return ToolResponse::error(error),
        };
    if let Some(paths) = &request.paths {
        if single_file || !(1..=MAX_CANDIDATES).contains(&paths.len()) {
            return ToolResponse::error("paths requires a directory and 1–10000 exact files.");
        }
        // Intersect with the normal walk. Never interpret a literal filename as a glob,
        // or write a partial selection if an input is missing, ignored or outside the root.
        let mut selected = BTreeSet::new();
        for path in paths {
            match crate::path_codec::parse_input_path(path).and_then(crate::paths::session_path) {
                Ok(file) => {
                    selected.insert(file);
                }
                Err(error) => return ToolResponse::error(error),
            }
        }
        collected.items.retain(|item| selected.remove(&item.native));
        if let Some(missing) = selected.first() {
            return ToolResponse::error(format!(
                "Not in replacement candidates: {}. Nothing was written.",
                crate::path_codec::display_path(missing)
            ));
        }
    }
    // Paths the walk never entered hide an unknown number of files. For a tool
    // that writes, that is a coverage hole, not a footnote.
    let unreachable_issues = collected
        .skipped
        .listed()
        .map(|path| Issue {
            path: path.display.to_string(),
            message: path.reason.to_string(),
        })
        .collect::<Vec<_>>();
    let unreachable = Unreachable {
        issues: &unreachable_issues,
        total: collected.skipped.total(),
    };
    let mut analyzed = Vec::new();
    let mut skipped = Vec::new();
    let mut planning_failures = Vec::new();
    let mut seen_identities = BTreeMap::new();
    let mut total_matches = 0_usize;
    let dry_run = request.dry_run.unwrap_or(false);
    let mut edit_counts = request.edits.as_ref().map(|_| vec![0usize; edits.len()]);
    let mut preview_slots = if request.data || !dry_run {
        0
    } else {
        budget
            .saturating_mul(4)
            .saturating_add(32)
            .clamp(1, MAX_STORED_PREVIEWS)
    };
    let mut candidates = Vec::new();
    for candidate in collected.items {
        let steps: Vec<_> = edits
            .iter()
            .enumerate()
            .filter_map(|(index, edit)| {
                edit.glob
                    .as_ref()
                    .is_none_or(|g| g.is_match(candidate.relative_match.as_ref()))
                    .then_some(index)
            })
            .collect();
        if steps.is_empty() {
            continue;
        }
        if candidates.len() == MAX_CANDIDATES {
            return ToolResponse::error(
                "Too many candidate files: over 10000 matched. Narrow the path or glob.",
            );
        }
        let display = crate::paths::display_path(&candidate.native);
        if crate::paths::parse_input_path(&display) != candidate.native {
            return ToolResponse::error(format!(
                "Cannot safely address {} for replacement. Nothing was written.",
                candidate.display
            ));
        }
        candidates.push((display, steps));
    }
    for (display, steps) in candidates {
        let opened = open_candidate(
            &display,
            request.encoding.as_deref(),
            request.fallback_encoding.as_deref(),
            max_file_size_mib,
        );
        let (document, used_fallback) = match opened {
            Ok(opened) => opened,
            Err(error) if is_binary_error(&error) => {
                if single_file {
                    return ToolResponse::error(error);
                }
                skipped.push(Issue {
                    path: display,
                    message: "binary file".to_string(),
                });
                continue;
            }
            Err(error) if is_skippable_error(&error) => {
                if single_file {
                    return ToolResponse::error(error);
                }
                skipped.push(Issue {
                    path: display,
                    message: short_issue(&error),
                });
                continue;
            }
            Err(error) => {
                if single_file {
                    return ToolResponse::error(error);
                }
                planning_failures.push(Issue {
                    path: display,
                    message: error,
                });
                continue;
            }
        };
        let name_identity = match PathIdentity::for_name(document.target_path()) {
            Ok(identity) => identity,
            Err(error) => {
                if single_file {
                    return ToolResponse::error(error);
                }
                planning_failures.push(Issue {
                    path: display,
                    message: error,
                });
                continue;
            }
        };
        let identity = match PathIdentity::for_existing(document.target_path()) {
            Ok(identity) => identity,
            Err(error) => {
                if single_file {
                    return ToolResponse::error(error);
                }
                planning_failures.push(Issue {
                    path: display,
                    message: error,
                });
                continue;
            }
        };
        if let Some(previous) = seen_identities.insert(identity.clone(), steps.clone()) {
            if previous != steps {
                return ToolResponse::error(format!(
                    "Different edit scopes resolve to the same file at {display}. Narrow the globs. Nothing was written."
                ));
            }
            continue;
        }
        let mut analysis = Changes::new(edits.len(), preview_slots);
        if let Err(message) = analysis.process(&document, &edits, &steps, max_file_size_mib, false)
        {
            // Later rules depend on the failed step. A partial count cannot
            // establish that the whole request is within the caller's limit.
            if single_file || request.max_replacements.is_some() || request.expect.is_some() {
                return ToolResponse::error(message);
            }
            planning_failures.push(Issue {
                path: document.display_path(),
                message,
            });
            continue;
        }
        let matches = analysis.total();
        if matches == 0 {
            continue;
        }
        preview_slots = preview_slots.saturating_sub(analysis.previews.len());
        total_matches = total_matches.saturating_add(matches);
        if dry_run {
            analysis.accumulate(&mut edit_counts);
        }
        analyzed.push(AnalyzedFile {
            path: display,
            name_identity,
            identity,
            revision: document.revision(),
            matches,
            steps,
            previews_truncated: matches > analysis.previews.len(),
            previews: analysis.previews,
            used_fallback,
        });
    }

    if let Some(expected) = request.expect {
        if !planning_failures.is_empty() || !skipped.is_empty() || unreachable.total != 0 {
            return ToolResponse::error(format!(
                "Cannot verify expect={expected}: {} failed, {} skipped, {} unreachable. Nothing was written.",
                planning_failures.len(),
                skipped.len(),
                unreachable.total
            ));
        }
        if total_matches != expected {
            return ToolResponse::error(format!(
                "Found {total_matches} matches, expected {expected}. Nothing was written."
            ));
        }
    }
    if let Some(maximum) = request.max_replacements
        && total_matches > maximum
    {
        return ToolResponse::error(format!(
            "Refusing to write: {total_matches} matches exceed max_replacements={maximum}. Raise the cap or narrow the pattern; nothing was written."
        ));
    }

    let fallback_label = request
        .fallback_encoding
        .as_deref()
        .and_then(|value| crate::encoding::canonical_encoding_label(value).ok());
    if dry_run {
        if request.data {
            return data_report(
                true,
                total_matches,
                edit_counts,
                analyzed.iter().map(|f| (f.path.as_str(), f.matches)),
                &planning_failures,
                skipped.len(),
                unreachable.total,
            );
        }
        return format_dry_run(
            &analyzed,
            &skipped,
            &planning_failures,
            unreachable,
            total_matches,
            budget,
            fallback_label,
        );
    }

    let mut successes = Vec::new();
    let mut failures = planning_failures;
    let mut written_replacements = 0_usize;
    let mut ordered = analyzed.iter().enumerate().collect::<Vec<_>>();
    ordered.sort_by(|(_, left), (_, right)| {
        left.identity
            .cmp(&right.identity)
            .then_with(|| left.path.as_bytes().cmp(right.path.as_bytes()))
    });
    for (original_index, file) in ordered {
        let path = Path::new(&file.path);
        let name_process_lock = editor.path_locks.for_identity(&file.name_identity);
        let _name_process_guard = name_process_lock.lock().unwrap();
        let _name_file_guard = match FilePathLock::acquire(&file.name_identity, path) {
            Ok(guard) => guard,
            Err(error) => {
                failures.push(Issue {
                    path: file.path.clone(),
                    message: error,
                });
                continue;
            }
        };
        let target_process_lock = editor.path_locks.for_identity(&file.identity);
        let _target_process_guard = target_process_lock.lock().unwrap();
        let _target_file_guard = match FilePathLock::acquire(&file.identity, path) {
            Ok(guard) => guard,
            Err(error) => {
                failures.push(Issue {
                    path: file.path.clone(),
                    message: error,
                });
                continue;
            }
        };
        let document = match TextDocument::open(
            &file.path,
            if single_file {
                request.encoding.as_deref()
            } else if file.used_fallback {
                request.fallback_encoding.as_deref()
            } else {
                None
            },
            max_file_size_mib,
        ) {
            Ok(document) => document,
            Err(error) => {
                failures.push(Issue {
                    path: file.path.clone(),
                    message: error,
                });
                continue;
            }
        };
        let current_identity = match PathIdentity::for_existing(document.target_path()) {
            Ok(identity) => identity,
            Err(error) => {
                failures.push(Issue {
                    path: file.path.clone(),
                    message: error,
                });
                continue;
            }
        };
        if current_identity != file.identity {
            failures.push(Issue {
                path: file.path.clone(),
                message: format!(
                    "{} changed on disk during the edit; nothing was written. Re-read it and retry.",
                    file.path
                ),
            });
            continue;
        }
        if document.revision() != file.revision {
            failures.push(Issue {
                path: file.path.clone(),
                message: format!(
                    "{} changed on disk during the edit; nothing was written. Re-read it and retry.",
                    file.path
                ),
            });
            continue;
        }
        let mut changes = Changes::new(edits.len(), 0);
        let bytes = match changes.process(&document, &edits, &file.steps, max_file_size_mib, true) {
            Ok(bytes) => bytes,
            Err(error) => {
                failures.push(Issue {
                    path: file.path.clone(),
                    message: error,
                });
                continue;
            }
        };
        if changes.total() != file.matches {
            failures.push(Issue {
                path: file.path.clone(),
                message: format!(
                    "{} changed on disk during the edit; nothing was written. Re-read it and retry.",
                    file.path
                ),
            });
            continue;
        }
        if let Some(bytes) = bytes
            && bytes != document.original_bytes()
            && let Err(error) = document.commit(&bytes)
        {
            failures.push(Issue {
                path: file.path.clone(),
                message: error,
            });
            continue;
        }
        changes.accumulate(&mut edit_counts);
        successes.push((original_index, file.path.clone(), file.matches));
        written_replacements = written_replacements.saturating_add(file.matches);
    }

    successes.sort_by_key(|(index, _, _)| *index);
    let successes = successes
        .into_iter()
        .map(|(_, path, matches)| (path, matches))
        .collect::<Vec<_>>();
    failures.sort_by(|left, right| {
        left.path
            .as_bytes()
            .cmp(right.path.as_bytes())
            .then_with(|| left.message.as_bytes().cmp(right.message.as_bytes()))
    });

    if request.data {
        return data_report(
            false,
            written_replacements,
            edit_counts,
            successes
                .iter()
                .map(|(path, count)| (path.as_str(), *count)),
            &failures,
            skipped.len(),
            unreachable.total,
        );
    }
    format_apply(
        &successes,
        &skipped,
        &failures,
        unreachable,
        written_replacements,
        budget,
        &fallback_note(&analyzed, fallback_label),
    )
}

fn data_report<'a>(
    dry_run: bool,
    count: usize,
    edit_counts: Option<Vec<usize>>,
    rows: impl ExactSizeIterator<Item = (&'a str, usize)>,
    failures: &[Issue],
    skipped: usize,
    unreachable: usize,
) -> ToolResponse {
    use serde_json::json;
    let file_count = rows.len();
    let mut left = crate::model::DATA_BYTES;
    let mut fits = |v: &serde_json::Value| {
        let size = crate::model::json_len(v) + 1;
        if size > left {
            return false;
        }
        left -= size;
        true
    };
    let issues: Vec<_> = failures
        .iter()
        .map(|v| json!(v))
        .take_while(&mut fits)
        .collect();
    let files: Vec<_> = rows
        .map(|(path, count)| json!({"path":path,"count":count}))
        .take_while(fits)
        .collect();
    let mut result = json!({"dryRun":dry_run,"count":count,"fileCount":file_count,"files":files,"failed":failures.len(),"failures":issues,"skipped":skipped,"unreachable":unreachable,"truncated":file_count!=files.len() || failures.len()!=issues.len()});
    if let Some(counts) = edit_counts {
        result["editCounts"] = json!(counts);
    }
    ToolResponse::data(result)
}

struct Changes {
    counts: Vec<usize>,
    previews: Vec<String>,
    preview_limit: usize,
}

impl Changes {
    fn new(edit_count: usize, preview_limit: usize) -> Self {
        Self {
            counts: vec![0; edit_count],
            previews: Vec::new(),
            preview_limit,
        }
    }

    fn total(&self) -> usize {
        self.counts.iter().copied().sum()
    }

    fn accumulate(&self, totals: &mut Option<Vec<usize>>) {
        if let Some(totals) = totals {
            for (total, count) in totals.iter_mut().zip(&self.counts) {
                *total += count;
            }
        }
    }

    // Both passes use the same pipeline. Only intermediate matches need a
    // buffer during planning. Keep the original bytes untouched for commit.
    fn process(
        &mut self,
        original: &TextDocument,
        edits: &[CompiledEdit<'_>],
        steps: &[usize],
        limit: u64,
        writing: bool,
    ) -> Result<Option<Vec<u8>>, String> {
        let mut intermediate = None;
        for (position, &index) in steps.iter().enumerate() {
            let document = intermediate.as_ref().unwrap_or(original);
            let last = position + 1 == steps.len();
            let output = process_replacement(
                document,
                &edits[index],
                limit,
                writing || !last,
                index,
                self,
            )
            .map_err(|err| {
                if edits.len() > 1 {
                    format!("Edit {}: {err}", index + 1)
                } else {
                    err
                }
            })?;
            if last {
                return Ok(output
                    .bytes
                    .or_else(|| intermediate.map(TextDocument::into_bytes)));
            }
            if self.counts[index] > 0 {
                intermediate =
                    Some(original.intermediate(output.bytes.expect("intermediate result"))?);
            }
        }
        unreachable!("every candidate has at least one applicable edit")
    }
}

struct ReplacementOutput {
    bytes: Option<Vec<u8>>,
    len: usize,
}

impl ReplacementOutput {
    fn new(capacity: usize, materialize: bool) -> Self {
        Self {
            bytes: materialize.then(|| Vec::with_capacity(capacity)),
            len: 0,
        }
    }

    fn extend(&mut self, bytes: &[u8], path: &str, max_result_size_mib: u64) -> Result<(), String> {
        self.len = checked_result_size(self.len, bytes.len(), path, max_result_size_mib)?;
        if let Some(output) = &mut self.bytes {
            output.extend_from_slice(bytes);
        }
        Ok(())
    }

    fn remove_suffix(&mut self, suffix: &[u8]) {
        let suffix_is_present = self
            .bytes
            .as_ref()
            .is_none_or(|output| output.ends_with(suffix));
        if suffix_is_present && self.len >= suffix.len() {
            self.len -= suffix.len();
            if let Some(output) = &mut self.bytes {
                output.truncate(self.len);
            }
        }
    }
}

fn process_replacement(
    document: &TextDocument,
    edit: &CompiledEdit<'_>,
    max_result_size_mib: u64,
    materialize: bool,
    index: usize,
    changes: &mut Changes,
) -> Result<ReplacementOutput, String> {
    let mut captures = edit.regex.captures_iter(document.logical_text()).peekable();
    if captures.peek().is_none() {
        return Ok(ReplacementOutput::new(0, false));
    }
    let mut output = ReplacementOutput::new(document.original_bytes().len(), materialize);
    let mut previous_raw = 0_usize;
    let mut previous_logical = 0_usize;
    let mut preview_line = 1;
    let mut preview_offset = 0;
    let path = document.display_path();
    let mut result_ends_newline = false;
    let mut raw_cursor = document.raw_offset_cursor()?;
    for captures in captures {
        let matched = captures.get(0).expect("every capture set has group zero");
        let expanded = if edit.literal_replacement {
            std::borrow::Cow::Borrowed(edit.replacement)
        } else {
            std::borrow::Cow::Owned(expand(&captures, edit.replacement))
        };
        if matched.start() == matched.end() && expanded.is_empty() {
            continue;
        }
        changes.counts[index] += 1;
        if changes.previews.len() < changes.preview_limit {
            preview_line += document.logical_text()[preview_offset..matched.start()]
                .bytes()
                .filter(|byte| *byte == b'\n')
                .count();
            preview_offset = matched.start();
            let prefix = if changes.counts.len() > 1 {
                format!("[{}] ", index + 1)
            } else {
                String::new()
            };
            changes.previews.push(format!(
                "{prefix}{preview_line}: {} -> {}",
                preview_text(matched.as_str()),
                preview_text(&expanded)
            ));
        }
        let raw_start = raw_cursor.advance_to(matched.start())?;
        let raw_end = raw_cursor.advance_to(matched.end())?;
        output.extend(
            &document.original_bytes()[previous_raw..raw_start],
            &path,
            max_result_size_mib,
        )?;
        let unchanged = &document.logical_text()[previous_logical..matched.start()];
        observe_tail(unchanged, &mut result_ends_newline);
        let encoded = document.encode_for_target(&expanded)?;
        output.extend(&encoded, &path, max_result_size_mib)?;
        observe_tail(&expanded, &mut result_ends_newline);
        previous_raw = raw_end;
        previous_logical = matched.end();
    }
    output.extend(
        &document.original_bytes()[previous_raw..],
        &path,
        max_result_size_mib,
    )?;
    observe_tail(
        &document.logical_text()[previous_logical..],
        &mut result_ends_newline,
    );

    let newline = document.encode_for_target("\n")?;
    if document.trailing_newline() && !result_ends_newline {
        output.extend(&newline, &path, max_result_size_mib)?;
    } else if !document.trailing_newline() && result_ends_newline {
        // With no original trailing newline, only encoded replacement text can introduce this
        // final boundary, so the validation-only pass can prove the same suffix without bytes.
        output.remove_suffix(&newline);
    }
    Ok(output)
}

fn checked_result_size(
    current: usize,
    additional: usize,
    path: &str,
    max_result_size_mib: u64,
) -> Result<usize, String> {
    let projected = current.saturating_add(additional);
    let maximum_bytes = max_result_size_mib.saturating_mul(1024 * 1024);
    if u64::try_from(projected).unwrap_or(u64::MAX) > maximum_bytes {
        return Err(format!(
            "Refusing to write {path}: the result would be {:.1} MiB, over the {max_result_size_mib} MiB safety limit. Narrow the pattern.",
            projected as f64 / 1_048_576.0
        ));
    }
    Ok(projected)
}

fn observe_tail(text: &str, ends_newline: &mut bool) {
    if !text.is_empty() {
        *ends_newline = text.ends_with('\n');
    }
}

fn expand(captures: &Captures<'_>, replacement: &str) -> String {
    let mut expanded = String::new();
    captures.expand(replacement, &mut expanded);
    expanded
}

fn open_candidate(
    path: &str,
    explicit: Option<&str>,
    fallback: Option<&str>,
    max_file_size_mib: u64,
) -> Result<(TextDocument, bool), String> {
    match TextDocument::open(path, explicit, max_file_size_mib) {
        Ok(document) => Ok((document, false)),
        Err(error)
            if explicit.is_none()
                && fallback.is_some()
                && is_encoding_error(&error)
                && !error.contains("byte order mark") =>
        {
            TextDocument::open(path, fallback, max_file_size_mib).map(|document| (document, true))
        }
        Err(error) => Err(error),
    }
}

struct CompiledEdit<'a> {
    regex: Regex,
    replacement: &'a str,
    literal_replacement: bool,
    glob: Option<PathGlobFilter>,
}

fn compile_edits(request: &ReplaceRequest) -> Result<Vec<CompiledEdit<'_>>, String> {
    match (&request.edits, &request.pattern, &request.replacement) {
        (None, Some(pattern), Some(replacement)) => {
            Ok(vec![compile_edit(request, None, pattern, replacement)?])
        }
        (Some(edits), None, None) if (1..=32).contains(&edits.len()) => edits
            .iter()
            .enumerate()
            .map(|(index, edit)| {
                compile_edit(request, Some(edit), &edit.pattern, &edit.replacement)
                    .map_err(|error| format!("Edit {}: {error}", index + 1))
            })
            .collect(),
        _ => Err("Provide either pattern and replacement or 1–32 edits, never both.".to_string()),
    }
}

fn compile_edit<'a>(
    request: &ReplaceRequest,
    edit: Option<&ReplaceEdit>,
    pattern: &str,
    replacement: &'a str,
) -> Result<CompiledEdit<'a>, String> {
    if pattern.is_empty() {
        return Err(
            "An empty pattern matches at every position and is almost always a mistake. Give a non-empty pattern."
                .to_string(),
        );
    }
    let literal = edit
        .and_then(|e| e.literal)
        .or(request.literal)
        .unwrap_or(false);
    let literal_replacement = literal && request.literal_replacement.unwrap_or(false);
    let pattern = if literal {
        regex::escape(pattern)
    } else {
        pattern.to_string()
    };
    let regex = RegexBuilder::new(&pattern)
        .case_insensitive(edit.and_then(|e| e.case_insensitive).or(request.case_insensitive).unwrap_or(false))
        .dot_matches_new_line(edit.and_then(|e| e.dot_all).or(request.dot_all).unwrap_or(false))
        .build()
        .map_err(|error| {
            format!(
                "Invalid regex pattern: {error}\nNote: Rust regex syntax — no lookaround or backreferences; escape literal braces."
            )
        })?;
    let hir = regex_syntax::Parser::new().parse(&pattern).map_err(|error| {
        format!(
            "Invalid regex pattern: {error}\nNote: Rust regex syntax — no lookaround or backreferences; escape literal braces."
        )
    })?;
    if hir.properties().minimum_len() == Some(0)
        && request.max_replacements.is_none()
        && request.expect.is_none()
    {
        return Err("This pattern can match empty (zero-width) and would insert at every position. Set max_replacements to cap the blast radius, then retry.".to_string());
    }
    if !literal_replacement {
        validate_replacement_references(&regex, replacement)?;
    }
    Ok(CompiledEdit {
        regex,
        replacement,
        literal_replacement,
        glob: build_glob(edit.and_then(|e| e.glob.as_ref()))?,
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ReplacementReference<'a> {
    Number(usize),
    Named(&'a str),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ReplacementToken<'a> {
    token: &'a str,
    reference: ReplacementReference<'a>,
}

fn validate_replacement_references(regex: &Regex, replacement: &str) -> Result<(), String> {
    let names = regex.capture_names().flatten().collect::<Vec<_>>();
    for token in replacement_tokens(replacement) {
        let defined = match token.reference {
            ReplacementReference::Number(index) => index < regex.captures_len(),
            ReplacementReference::Named(name) => names.contains(&name),
        };
        if !defined {
            return Err(format!(
                "Replacement references an undefined capture group: {}. The pattern defines {}. Fix the replacement; nothing was written.",
                token.token,
                available_groups(regex, &names)
            ));
        }
    }
    Ok(())
}

fn available_groups(regex: &Regex, names: &[&str]) -> String {
    let numbered = regex.captures_len().saturating_sub(1);
    match (numbered, names) {
        (0, []) => "no capture groups".to_string(),
        (1, []) => "group 1".to_string(),
        (count, []) => format!("groups 1-{count}"),
        (0, [name]) => format!("named group: {name}"),
        (0, names) => format!("named groups: {}", names.join(", ")),
        (1, [name]) => format!("group 1; named group: {name}"),
        (count, [name]) => format!("groups 1-{count}; named group: {name}"),
        (1, names) => format!("group 1; named groups: {}", names.join(", ")),
        (count, names) => format!("groups 1-{count}; named groups: {}", names.join(", ")),
    }
}

fn replacement_tokens(replacement: &str) -> Vec<ReplacementToken<'_>> {
    let bytes = replacement.as_bytes();
    let mut tokens = Vec::new();
    let mut cursor = 0_usize;
    while cursor < bytes.len() {
        let Some(relative) = bytes[cursor..].iter().position(|byte| *byte == b'$') else {
            break;
        };
        let start = cursor + relative;
        if bytes.get(start + 1) == Some(&b'$') {
            cursor = start + 2;
            continue;
        }
        let Some(next) = bytes.get(start + 1).copied() else {
            break;
        };
        let (reference_text, end) = if next == b'{' {
            let content_start = start + 2;
            let Some(relative_end) = bytes[content_start..].iter().position(|byte| *byte == b'}')
            else {
                cursor = start + 1;
                continue;
            };
            let content_end = content_start + relative_end;
            (&replacement[content_start..content_end], content_end + 1)
        } else {
            let content_start = start + 1;
            let mut content_end = content_start;
            while bytes
                .get(content_end)
                .is_some_and(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'z' | b'A'..=b'Z' | b'_'))
            {
                content_end += 1;
            }
            if content_end == content_start {
                cursor = start + 1;
                continue;
            }
            (&replacement[content_start..content_end], content_end)
        };
        let reference = reference_text
            .parse::<usize>()
            .map(ReplacementReference::Number)
            .unwrap_or(ReplacementReference::Named(reference_text));
        tokens.push(ReplacementToken {
            token: &replacement[start..end],
            reference,
        });
        cursor = end;
    }
    tokens
}

fn build_glob(patterns: Option<&GlobPatterns>) -> Result<Option<PathGlobFilter>, String> {
    let Some(patterns) = patterns else {
        return Ok(None);
    };
    PathGlobFilter::compile(patterns, false)
        .map(Some)
        .map_err(|error| {
            format!(
                "Invalid glob pattern: {error}. Use forms like \"*.rs\" or \"**/*.{{ts,tsx}}\"."
            )
        })
}

fn resolve_root(input: &str) -> Result<PathBuf, String> {
    let parsed = crate::paths::local_target(input)?;
    let input_display = crate::paths::display_path(&parsed);
    if !parsed.exists() {
        return Err(crate::paths::missing_search_path_message(&input_display));
    }
    fs::metadata(&parsed).map_err(|error| crate::paths::io_error_message(&parsed, &error))?;
    crate::paths::canonical_existing(&parsed)
        .map_err(|error| crate::paths::io_error_message(&parsed, &error))
}

fn format_dry_run(
    analyzed: &[AnalyzedFile],
    skipped: &[Issue],
    failures: &[Issue],
    unreachable: Unreachable<'_>,
    total_matches: usize,
    budget: usize,
    fallback_label: Option<&str>,
) -> ToolResponse {
    let mut groups = analyzed
        .iter()
        .map(|file| {
            let mut lines = vec![file.path.clone()];
            lines.extend(file.previews.iter().cloned());
            ReportGroup { lines }
        })
        .collect::<Vec<_>>();
    groups.extend(issue_groups(skipped, "skipped"));
    groups.extend(issue_groups(failures, "failed"));
    groups.extend(issue_groups(unreachable.issues, "unreachable"));
    let matched_files = analyzed.len();
    let terminal = if total_matches == 0 {
        "(Complete: dry run — no matches found.)".to_string()
    } else {
        format!(
            "(Complete: dry run — {total_matches} {} in {matched_files} {}; nothing written.)",
            plural(total_matches, "match", "matches"),
            plural(matched_files, "file", "files")
        )
    };
    let terminal = downgrade_if_unreachable(terminal, unreachable.total);
    let tally = SkipTally {
        files: skipped.len() + failures.len(),
        unreachable: unreachable.total,
        listed: 0,
    };
    let terminal = terminal_with_skips(&terminal, &tally, 0).unwrap_or(terminal);
    render_report(
        &groups,
        &terminal,
        &fallback_note(analyzed, fallback_label),
        budget,
        analyzed.iter().any(|file| file.previews_truncated),
        || {
            let state = if tally.is_empty() {
                "Complete"
            } else {
                "Partial"
            };
            format!(
                "{state}: dry run, {total_matches} {}",
                plural(total_matches, "match", "matches")
            )
        },
    )
}

fn format_apply(
    successes: &[(String, usize)],
    skipped: &[Issue],
    failures: &[Issue],
    unreachable: Unreachable<'_>,
    replacements: usize,
    budget: usize,
    extra_notes: &[String],
) -> ToolResponse {
    let mut groups = successes
        .iter()
        .map(|(path, count)| ReportGroup {
            lines: vec![format!(
                "{path}: {count} {}",
                plural(*count, "replacement", "replacements")
            )],
        })
        .collect::<Vec<_>>();
    groups.extend(issue_groups(skipped, "skipped"));
    groups.extend(issue_groups(failures, "failed"));
    groups.extend(issue_groups(unreachable.issues, "unreachable"));
    let terminal = if replacements == 0 && failures.is_empty() {
        "(Complete: no matches found; nothing written.)".to_string()
    } else if failures.is_empty() {
        format!(
            "(Complete: {replacements} {} in {} {}.)",
            plural(replacements, "replacement", "replacements"),
            successes.len(),
            plural(successes.len(), "file", "files")
        )
    } else {
        format!(
            "(Partial: {replacements} {} written in {} {}; {} {} failed — see the report above.)",
            plural(replacements, "replacement", "replacements"),
            successes.len(),
            plural(successes.len(), "file", "files"),
            failures.len(),
            plural(failures.len(), "file", "files")
        )
    };
    let terminal = downgrade_if_unreachable(terminal, unreachable.total);
    let tally = SkipTally {
        files: skipped.len(),
        unreachable: unreachable.total,
        listed: 0,
    };
    let terminal = terminal_with_skips(&terminal, &tally, 0).unwrap_or(terminal);
    render_report(&groups, &terminal, extra_notes, budget, false, || {
        let state = if tally.is_empty() && failures.is_empty() {
            "Complete"
        } else {
            "Partial"
        };
        format!(
            "{state}: {replacements} {} written",
            plural(replacements, "replacement", "replacements")
        )
    })
}

/// A run that could not enter every path did not finish the job, however well
/// the files it did reach turned out. `Complete` would overstate the coverage,
/// and for a tool that writes, overstated coverage is the dangerous direction.
fn downgrade_if_unreachable(terminal: String, unreachable: usize) -> String {
    if unreachable == 0 {
        return terminal;
    }
    if let Some(rest) = terminal.strip_prefix("(Complete:") {
        return format!("(Partial:{rest}");
    }
    terminal
}

fn render_report(
    groups: &[ReportGroup],
    terminal: &str,
    extra_notes: &[String],
    budget: usize,
    force_truncated: bool,
    compact: impl FnOnce() -> String,
) -> ToolResponse {
    let all_lines = groups
        .iter()
        .flat_map(|group| group.lines.iter().cloned())
        .collect::<Vec<_>>();
    let mut notes = extra_notes.to_vec();
    notes.push(terminal.to_string());
    let full = assemble_text(&all_lines, &notes);
    if !force_truncated && estimate_tokens(&full) <= budget {
        return ToolResponse::text(full);
    }
    let truncated_terminal = append_terminal_clause(terminal, "list truncated, see the note above");
    let mut shown_lines = Vec::new();
    let mut shown_files = 0_usize;
    for group in groups {
        let start_len = shown_lines.len();
        for line in &group.lines {
            shown_lines.push(line.clone());
            let mut trial_notes = vec![format!(
                "(Note: showing {} of {} files; totals below cover all files.)",
                shown_files + 1,
                groups.len()
            )];
            trial_notes.extend(extra_notes.iter().cloned());
            trial_notes.push(truncated_terminal.clone());
            if estimate_tokens(&assemble_text(&shown_lines, &trial_notes)) > budget {
                shown_lines.pop();
                break;
            }
        }
        if shown_lines.len() > start_len {
            shown_files += 1;
        }
        let mut trial_notes = vec![format!(
            "(Note: showing {shown_files} of {} files; totals below cover all files.)",
            groups.len()
        )];
        trial_notes.extend(extra_notes.iter().cloned());
        trial_notes.push(truncated_terminal.clone());
        if estimate_tokens(&assemble_text(&shown_lines, &trial_notes)) >= budget {
            break;
        }
    }
    let mut truncated_notes = vec![format!(
        "(Note: showing {shown_files} of {} files; totals below cover all files.)",
        groups.len()
    )];
    truncated_notes.extend(extra_notes.iter().cloned());
    truncated_notes.push(truncated_terminal);
    let output = assemble_text(&shown_lines, &truncated_notes);
    if estimate_tokens(&output) <= budget {
        ToolResponse::text(output)
    } else {
        let required = estimate_tokens(&output);
        if let Ok(expanded) = tool_token_budget_for_required(GLOBAL_TOKEN_BUDGET_ENV, required)
            && expanded.value > budget
        {
            return render_report(
                groups,
                terminal,
                extra_notes,
                expanded.value,
                force_truncated,
                compact,
            );
        }
        // An explicit display cap affects only the report. The edit has
        // already run, so never suggest repeating it to recover the list.
        if crate::budget::requested_max_tokens().is_some() {
            let summary = format!(
                "(List omitted.)\n{}",
                terminal.replace(" — see the report above", "")
            );
            return ToolResponse::text(if estimate_tokens(&summary) <= budget {
                summary
            } else {
                compact()
            });
        }
        ToolResponse::error(format!(
            "FASTCTX_TOKEN_BUDGET={budget} is too small to return the required status note. Increase it and retry."
        ))
    }
}

fn issue_groups(issues: &[Issue], label: &str) -> Vec<ReportGroup> {
    issues
        .iter()
        .map(|issue| ReportGroup {
            lines: vec![format!("{} — {label}: {}", issue.path, issue.message)],
        })
        .collect()
}

fn fallback_note(analyzed: &[AnalyzedFile], encoding: Option<&str>) -> Vec<String> {
    let count = analyzed.iter().filter(|file| file.used_fallback).count();
    if count == 0 {
        Vec::new()
    } else {
        let encoding = encoding.unwrap_or("the requested fallback");
        vec![format!(
            "(Note: {count} {} decoded using fallback encoding {encoding}.)",
            plural(count, "file", "files"),
        )]
    }
}

fn append_terminal_clause(terminal: &str, clause: &str) -> String {
    let stem = terminal
        .strip_suffix(".)")
        .expect("replace terminal notes always end with .)");
    format!("{stem}; {clause}.)")
}

fn preview_text(text: &str) -> String {
    let escaped = text
        .replace("\r\n", "\\n")
        .replace('\n', "\\n")
        .replace('\r', "\\r");
    let total = escaped.chars().count();
    let shown = escaped.chars().take(160).collect::<String>();
    if total > 160 {
        format!("{shown}…")
    } else {
        shown
    }
}

fn is_binary_error(error: &str) -> bool {
    error.starts_with("Cannot read binary file as text:")
}

fn is_encoding_error(error: &str) -> bool {
    error.starts_with("Cannot determine the text encoding") || error.starts_with("Cannot decode ")
}

fn is_skippable_error(error: &str) -> bool {
    is_encoding_error(error) || error.starts_with("File too large for line edits:")
}

fn short_issue(error: &str) -> String {
    if error.contains("mixed or inconsistent encodings") {
        "mixed or inconsistent encodings".to_string()
    } else if error.starts_with("Cannot determine the text encoding") {
        "ambiguous encoding".to_string()
    } else if error.starts_with("Cannot decode ") {
        "undecodable".to_string()
    } else {
        error.to_string()
    }
}
