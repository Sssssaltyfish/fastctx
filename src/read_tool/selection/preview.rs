//! Bounded readable selections advance one line per range per round. The cursor
//! names the first unshown row, independent of the grouping used to print it.
use super::{BatchReadEntry, ReadCursor, ToolResponse, batch, estimate_tokens};
use crate::budget::{READ_TOKEN_BUDGET_ENV, tool_token_budget};
use std::collections::VecDeque;

struct Range {
    header: String,
    lines: Vec<String>,
    first: Option<usize>,
    more: bool,
    cursor: ReadCursor,
}

fn prepare(mut entry: BatchReadEntry, cursor: ReadCursor, budget: usize) -> Option<Range> {
    let skip = cursor.round?;
    let first = entry.offset.unwrap_or(1).checked_add(skip)?;
    entry.offset = Some(first);
    if let Some(limit) = entry.limit {
        if skip >= limit {
            return None;
        }
        entry.limit = Some(limit - skip);
    }
    let prepared = batch::prepare_entry(&entry, budget);
    let mut header = crate::ptc_display::path(&prepared.path).to_owned();
    let (lines, more, first) = match prepared.outcome {
        batch::PreparedOutcome::Content(content) => {
            if let Some(note) = content.transcoding_note {
                header.push('\n');
                header.push_str(&note);
            }
            let more = content.lines.len() < entry.limit.unwrap_or(usize::MAX)
                && first.saturating_add(content.lines.len()) <= content.total_lines;
            (content.lines, more, Some(first))
        }
        // Empty, inaccessible and out-of-range files have one diagnostic in
        // round zero. A later round may simply have passed a shorter file's EOF.
        batch::PreparedOutcome::Message(message) if skip == 0 => (vec![message], false, None),
        batch::PreparedOutcome::Message(_) => return None,
    };
    Some(Range {
        header,
        lines,
        first,
        more,
        cursor,
    })
}

fn footer(cursor: ReadCursor) -> String {
    let json = serde_json::to_string(&cursor).expect("cursor serializes");
    format!("\n\n[Partial cursor:{json}]")
}

pub(super) fn display(entries: Vec<BatchReadEntry>, cursor: ReadCursor) -> ToolResponse {
    let budget = match tool_token_budget(READ_TOKEN_BUDGET_ENV) {
        Ok(b) => b,
        Err(e) => return ToolResponse::error(e),
    };
    let mut pending = entries.into_iter().enumerate().collect::<VecDeque<_>>();
    pending.rotate_left(cursor.index);
    let mut ranges = Vec::new();
    let mut active = VecDeque::new();
    let mut order = Vec::new();
    let mut cost = 0usize;
    // Load only paths reached on this page. Restrict speculative buffering
    // as the number of live files grows, especially for large glob selections.
    let next = loop {
        let (slot, line) = if let Some((index, entry)) = pending.pop_front() {
            let round = cursor
                .round
                .unwrap_or(0)
                .saturating_add(usize::from(index < cursor.index));
            let pos = ReadCursor {
                index,
                round: Some(round),
                line: None,
            };
            let allowance = budget.value.div_ceil(ranges.len() + 1);
            let Some(range) = prepare(entry, pos, allowance) else {
                continue;
            };
            ranges.push(range);
            (ranges.len() - 1, 0)
        } else if let Some(item) = active.pop_front() {
            item
        } else {
            break None;
        };
        let range = &ranges[slot];
        let pos = ReadCursor {
            round: range.cursor.round.map(|r| r + line),
            ..range.cursor
        };
        if line == range.lines.len() || cost > budget.value.saturating_mul(2) {
            break Some(pos);
        }
        if line + 1 < range.lines.len() || range.more {
            active.push_back((slot, line + 1));
        }
        if line == 0 {
            cost += estimate_tokens(&range.header);
        }
        let tokens = estimate_tokens(&range.lines[line]);
        cost += if tokens > budget.value { 8 } else { tokens };
        order.push((slot, line, pos));
    };
    if order.is_empty() {
        return ToolResponse::error("Cursor is outside the selection.");
    }
    let render = |ranges: &[Range], count: usize| {
        let mut shown = vec![0; ranges.len()];
        for &(slot, line, _) in &order[..count] {
            shown[slot] = line + 1;
        }
        let mut body = String::new();
        for (range, n) in ranges.iter().zip(shown) {
            if n == 0 {
                continue;
            }
            if !body.is_empty() {
                body.push_str("\n\n");
            }
            body.push_str(&range.header);
            for line in &range.lines[..n] {
                body.push('\n');
                body.push_str(line);
            }
        }
        if let Some(pos) = order.get(count).map(|row| row.2).or(next) {
            body.push_str(&footer(pos));
        }
        (estimate_tokens(&body) <= budget.value).then_some(body)
    };
    // Probe the whole page first because a complete response loses the footer.
    if let Some(full) = render(&ranges, order.len()) {
        return ToolResponse::text(full);
    }
    // Use the actual next cursor, even across completed ranges. Only omit a
    // line that could not be shown on its own fresh page with that cursor.
    let mut changed = false;
    for (i, &(slot, line, _)) in order.iter().enumerate() {
        let range = &mut ranges[slot];
        let text = &mut range.lines[line];
        if text.len() + range.header.len() + 64 <= budget.value {
            continue;
        }
        let note = order
            .get(i + 1)
            .map(|row| row.2)
            .or(next)
            .map(footer)
            .unwrap_or_default();
        if estimate_tokens(&format!("{}\n{text}{note}", range.header)) > budget.value {
            *text = match range.first {
                Some(first) => format!("{}\t[omitted long line; raise maxTokens]", first + line),
                None => "[diagnostic omitted; raise maxTokens]".into(),
            };
            changed = true;
        }
    }
    if changed && let Some(full) = render(&ranges, order.len()) {
        return ToolResponse::text(full);
    }
    let (mut lo, mut hi, mut best) = (1, order.len() - 1, None);
    while lo <= hi {
        let mid = lo + (hi - lo) / 2;
        if let Some(body) = render(&ranges, mid) {
            best = Some(body);
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    best.map_or_else(|| batch::budget_too_small(budget), ToolResponse::text)
}
