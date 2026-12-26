//! Code Mode presentation for merged foreground output only.

use super::encoding::DecodedLines;
use super::output::budget_too_small_message;
use crate::budget::{
    RUN_TOKEN_BUDGET_ENV, TokenBudget, error_budget_hint, estimate_tokens,
    tool_token_budget_for_required,
};

const MIN_TOKENS: usize = 16;

#[derive(Clone, Copy)]
pub(super) struct Budget {
    success: TokenBudget,
    failure: TokenBudget,
}

impl Budget {
    /// Validate both outcomes before spawning, including any background status
    /// that the server will add to the formatted text.
    pub(super) fn new(requested: Option<usize>) -> Result<Self, String> {
        if requested.is_some_and(|n| n < MIN_TOKENS) {
            return Err(format!("max_tokens must be at least {MIN_TOKENS}."));
        }
        let configured = error_budget_hint(RUN_TOKEN_BUDGET_ENV);
        let success = configured.min(requested.unwrap_or(256));
        let failure = configured.min(requested.unwrap_or(1024));
        let budget = tool_token_budget_for_required(
            RUN_TOKEN_BUDGET_ENV,
            configured.saturating_sub(success) + MIN_TOKENS,
        )?;
        if budget.value < MIN_TOKENS {
            return Err(budget_too_small_message(budget));
        }
        let reserved = configured.saturating_sub(budget.value);
        let limit = |cap: usize| TokenBudget {
            value: cap.saturating_sub(reserved),
            ..budget
        };
        Ok(Self {
            success: limit(success),
            failure: limit(failure),
        })
    }

    pub(super) fn for_result(self, code: i32, timeout: Option<u64>) -> TokenBudget {
        if code == 0 && timeout.is_none() {
            self.success
        } else {
            self.failure
        }
    }
}

/// Match Git's specific warning templates, never arbitrary lines containing LF.
fn git_warning(line: &str) -> Option<(&'static str, &str)> {
    let warning = line.strip_prefix("warning: ")?;
    for (direction, replacement) in [
        ("LF -> CRLF", "LF will be replaced by CRLF"),
        ("CRLF -> LF", "CRLF will be replaced by LF"),
    ] {
        if let Some((path, rest)) = warning
            .strip_prefix("in the working copy of '")
            .and_then(|s| s.rsplit_once("', "))
            && rest.strip_suffix(" the next time Git touches it") == Some(replacement)
        {
            return Some((direction, path));
        }
        if let Some(path) = warning
            .strip_prefix(replacement)
            .and_then(|s| s.strip_prefix(" in "))
        {
            return Some((direction, path));
        }
    }
    None
}

/// Only merge adjacent, losslessly presented rows. Equal clipped prefixes
/// or replacement characters are insufficient evidence of identical output.
pub(super) fn collapse(decoded: &mut DecodedLines) -> Vec<usize> {
    let mut counts = Vec::new();
    let mut start = 0;
    while start < decoded.lines.len() {
        let eligible =
            |i: usize| !decoded.truncated_per_line[i] && decoded.invalid_sequences_per_line[i] == 0;
        let first = &decoded.lines[start];
        let warning = git_warning(first);
        let mut end = start + 1;
        if eligible(start) {
            while end < decoded.lines.len() && eligible(end) {
                let next = &decoded.lines[end];
                let same = match warning {
                    Some((kind, _)) => git_warning(next).is_some_and(|(other, _)| kind == other),
                    None => next == first,
                };
                if !same {
                    break;
                }
                end += 1;
            }
        }
        let count = end - start;
        if count > 1 {
            decoded.lines[start] = match warning {
                Some((kind, path)) => {
                    let (_, last) = git_warning(&decoded.lines[end - 1]).unwrap();
                    format!("[{count} Git {kind} warnings] e.g. {path}, {last}")
                }
                None => format!("[repeated {count} times] {first}"),
            };
        }
        let row = counts.len();
        decoded.lines.swap(start, row);
        decoded.invalid_sequences_per_line.swap(start, row);
        decoded.truncated_per_line.swap(start, row);
        counts.push(count);
        start = end;
    }
    decoded.lines.truncate(counts.len());
    decoded.invalid_sequences_per_line.truncate(counts.len());
    decoded.truncated_per_line.truncate(counts.len());
    counts
}

/// Whole-line fitting could not show even the last row. Cut on Unicode
/// boundaries, always accounting for the status in the final token count.
pub(super) fn clip(
    lines: &[String],
    total: u64,
    code: i32,
    timeout: Option<u64>,
    budget: usize,
) -> String {
    let status = match timeout {
        Some(ms) => format!("timed out after {ms} ms"),
        None => format!("exited {code}"),
    };
    let noun = super::output::plural(total, "line", "lines");
    let mut terminal = format!("(Partial: {status}; {total} {noun} captured.)");
    if estimate_tokens(&terminal) + 8 > budget {
        terminal = format!("(Partial: {status}.)");
    }
    let Some(last) = lines.last() else {
        return terminal;
    };
    let first = &lines[0];
    let head_limit = budget.saturating_sub(estimate_tokens(&terminal)) / 10;
    let head_end = first
        .char_indices()
        .nth(head_limit)
        .map_or(first.len(), |(i, _)| i);
    let head = &first[..head_end];
    let separator = if lines.len() == 1 { "…" } else { "\n…\n" };
    let offsets = last
        .char_indices()
        .rev()
        .map(|(i, _)| i)
        .collect::<Vec<_>>();
    for prefix in [head, ""] {
        let mut low = 1;
        let mut high = offsets.len();
        let mut best = None;
        while low <= high {
            let count = low + (high - low) / 2;
            let start = offsets[count - 1];
            if lines.len() == 1 && start < prefix.len() {
                high = count - 1;
                continue;
            }
            let candidate = format!("{prefix}{separator}{}\n\n{terminal}", &last[start..]);
            if estimate_tokens(&candidate) <= budget {
                best = Some(candidate);
                low = count + 1;
            } else {
                high = count - 1;
            }
        }
        if let Some(result) = best {
            return result;
        }
    }
    terminal
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ToolContent;
    use crate::session::SessionEnvironment;
    use crate::shell::output::{capture_foreground, format_foreground};
    use std::sync::Arc;

    fn render(source: &str, code: i32, timeout: Option<u64>, limit: Option<usize>) -> String {
        let session = Arc::new(SessionEnvironment::new(
            std::env::current_dir().unwrap(),
            vec![
                ("FASTCTX_PTC".into(), "1".into()),
                (RUN_TOKEN_BUDGET_ENV.into(), "1200".into()),
            ],
        ));
        session.activate(|| {
            let output = capture_foreground(source.as_bytes(), true).unwrap();
            let budget = Budget::new(limit).unwrap();
            let result = format_foreground(&output, "example", code, timeout, None, Some(budget));
            assert!(!result.is_error, "{result:?}");
            let ToolContent::Text(text) = result.content.into_iter().next().unwrap() else {
                panic!("expected display text");
            };
            text
        })
    }

    #[test]
    fn result_budget_respects_overrides_and_configuration() {
        let source = (0..1000)
            .map(|i| format!("diagnostic {i}\n"))
            .collect::<String>();
        for (code, timeout, limit, cap) in [
            (0, None, None, 256),
            (7, None, None, 1024),
            (0, Some(500), None, 1024),
            (0, None, Some(700), 700),
            (7, None, Some(5000), 1200),
        ] {
            let text = render(&source, code, timeout, limit);
            assert!(
                text.contains("diagnostic 0\n") && text.contains("diagnostic 999\n"),
                "{text}"
            );
            assert!((cap - 16..=cap).contains(&estimate_tokens(&text)), "{text}");
            if timeout.is_some() {
                assert!(text.contains("timed out after 500 ms"));
            }
        }
    }

    #[test]
    fn compact_groups_preserve_directions_examples_and_original_counts() {
        let warning = |name: &str| {
            format!(
                "warning: in the working copy of '{name}', LF will be replaced by CRLF the next time Git touches it\n"
            )
        };
        let mut source = "progress\n".repeat(50);
        source.push_str(&warning("a.txt"));
        source.push_str(&warning("b.txt"));
        source
            .push_str("warning: CRLF will be replaced by LF in c.txt\nprogress\nerror: LF here\n");
        let text = render(&source, 1, None, None);
        assert!(text.contains(
            "[repeated 50 times] progress\n[2 Git LF -> CRLF warnings] e.g. a.txt, b.txt"
        ));
        assert!(
            text.contains(
                "warning: CRLF will be replaced by LF in c.txt\nprogress\nerror: LF here"
            )
        );
        assert!(text.contains("55 lines summarized"));
        let source = format!(
            "{}{}\n{}",
            "first\n".repeat(35),
            "123".repeat(600),
            "last\n".repeat(20)
        );
        let text = render(&source, 1, None, Some(180));
        assert!(text.contains("first 35 and last 20 of 56 lines"), "{text}");
        assert!(text.contains("[1 line omitted]"), "{text}");
    }

    #[test]
    fn long_final_line_keeps_unicode_suffix_across_both_capture_limits() {
        for length in [400, 3000, 80_000] {
            let source = format!("HEAD\n{}末尾_END", "桜".repeat(length));
            let text = render(&source, 23, None, Some(96));
            assert!(
                text.starts_with("HEAD") && text.contains("末尾_END"),
                "{text}"
            );
            assert!(
                text.contains("exited 23") && estimate_tokens(&text) <= 96,
                "{text}"
            );
        }
        let text = render(&"abcd 0123 ".repeat(700), i32::MIN, None, Some(16));
        assert!(
            text.contains("exited -2147483648") && estimate_tokens(&text) <= 16,
            "{text}"
        );
    }
}
