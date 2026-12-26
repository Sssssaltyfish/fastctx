//! PTC's bounded, readable project overview. This is not a page of glob matches.
mod git;

use super::{
    GlobPatterns, GlobRequest, OperationCtx, RootRequirement, ToolResponse, resolve_search_root,
};
use crate::budget::estimate_tokens;
use crate::path_codec::display_path;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const TOKENS: usize = 512;
const ENTRIES: usize = 20_000;
const DIRECTORIES: usize = 2_000;

pub(super) fn overview(
    request: &GlobRequest,
    operation: &OperationCtx,
    budget: usize,
    variable: &str,
) -> ToolResponse {
    if !crate::ptc_display::enabled() {
        return ToolResponse::error("Tree requires FASTCTX_PTC=1.");
    }
    let patterns = match &request.pattern {
        GlobPatterns::One(pattern) => std::slice::from_ref(pattern),
        GlobPatterns::Many(patterns) => patterns.as_slice(),
    };
    if patterns != ["**/*"]
        || request.data
        || request.limit.is_some()
        || request.offset.is_some()
        || request.sort.is_some()
        || request.output_mode.is_some()
        || request.filter_mode.is_some()
    {
        return ToolResponse::error(
            "Use tree with pattern [\"**/*\"], readable true and optional path or max_tokens.",
        );
    }
    let root = match resolve_search_root(request.path.as_deref(), RootRequirement::Directory) {
        Ok(root) => root,
        Err(error) => return ToolResponse::error(error),
    };
    let Some(tree) = Tree::scan(&root.native, operation, ENTRIES) else {
        return ToolResponse::error("Request cancelled.");
    };
    let status = git::status(&root.native, operation);
    let label = if crate::session::current_dir().is_ok_and(|cwd| cwd == root.native) {
        "."
    } else {
        crate::ptc_display::path(&root.display)
    };
    let limit = crate::budget::requested_max_tokens().unwrap_or(TOKENS);
    let text = tree.render(label, &status, budget.min(limit));
    if operation.check().is_err() {
        ToolResponse::error("Request cancelled.")
    } else if let Some(text) = text {
        ToolResponse::text(text)
    } else {
        super::budget_too_small(budget, variable)
    }
}

#[derive(Default)]
struct Directory {
    name: String,
    files: Vec<String>,
    children: Vec<usize>,
    count: usize,
    partial: bool,
}

struct Tree(Vec<Directory>, Vec<String>);

fn priority(name: &str) -> u8 {
    match name.to_ascii_lowercase().as_str() {
        "agents.md" => 0,
        "readme" | "readme.md" | "readme.rst" | "readme.txt" => 1,
        "cargo.toml" | "package.json" | "pyproject.toml" | "go.mod" | "pom.xml"
        | "build.gradle" | "build.gradle.kts" | "makefile" | "cmakelists.txt"
        | "requirements.txt" | "gemfile" | "composer.json" | "pubspec.yaml" => 2,
        "package-lock.json" | "pnpm-lock.yaml" | "go.sum" | "bun.lockb" => 3,
        n if n.ends_with(".lock") => 3,
        _ => 4,
    }
}

fn quoted(name: &str) -> String {
    if name.contains(char::is_whitespace) || name.contains('"') {
        format!("{name:?}")
    } else {
        name.to_owned()
    }
}

impl Tree {
    /// A breadth-first walk keeps root siblings visible even if a subtree hits a limit.
    /// Each shallow walk uses the same parent and local ignores as a scoped glob.
    fn scan(root: &Path, operation: &OperationCtx, mut left: usize) -> Option<Self> {
        let mut nodes = vec![Directory::default()];
        let mut queue = vec![root.to_owned()];
        let mut instructions = Vec::new();
        let start = Instant::now();
        let mut index = 0;
        while index < nodes.len() && index < DIRECTORIES {
            let path = std::mem::take(&mut queue[index]);
            let mut walk = crate::file_selection::project_walk(&path, |_| true);
            let mut children: Vec<(String, PathBuf)> = vec![];
            let mut stopped = false;
            for item in walk.max_depth(Some(1)).build() {
                operation.check().ok()?;
                if start.elapsed() >= Duration::from_secs(2) {
                    stopped = true;
                    break;
                }
                let Ok(entry) = item else {
                    nodes[index].partial = true;
                    continue;
                };
                nodes[index].partial |= entry.error().is_some();
                if entry.depth() == 0 {
                    continue;
                }
                if left == 0 {
                    stopped = true;
                    break;
                }
                left -= 1;
                let name = display_path(Path::new(entry.file_name()));
                if entry.file_type().is_some_and(|t| t.is_dir()) {
                    children.push((name, entry.into_path()));
                } else if entry.file_type().is_some_and(|t| t.is_file()) || entry.path().is_file() {
                    if name.eq_ignore_ascii_case("AGENTS.md") {
                        let relative = entry.path().strip_prefix(root).unwrap_or(entry.path());
                        instructions.push(display_path(relative));
                    }
                    nodes[index].files.push(name);
                }
            }
            children.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            for (name, path) in children {
                let child = nodes.len();
                nodes[index].children.push(child);
                queue.push(path);
                nodes.push(Directory {
                    name,
                    ..Directory::default()
                });
            }
            if stopped {
                break;
            }
            index += 1;
        }
        for node in &mut nodes[index..] {
            node.partial = true;
        }
        for i in (0..nodes.len()).rev() {
            operation.check().ok()?;
            let (before, after) = nodes.split_at_mut(i + 1);
            let dir = &mut before[i];
            dir.files.sort_unstable();
            dir.files.sort_by_cached_key(|name| priority(name));
            dir.count = dir.files.len();
            for &child in &dir.children {
                let sub = &after[child - i - 1];
                dir.count += sub.count;
                dir.partial |= sub.partial;
            }
        }
        instructions.sort_unstable();
        Some(Self(nodes, instructions))
    }

    fn render(&self, label: &str, git: &str, budget: usize) -> Option<String> {
        let root = &self.0[0];
        let partial = if root.partial { " · partial scan" } else { "" };
        let mut title = quoted(label);
        if estimate_tokens(&title) > budget / 3 {
            title = "…".into();
        }
        let git = if estimate_tokens(git) > budget / 3
            && git.starts_with("git status ")
            && git != "git status failed"
        {
            "git changes …"
        } else {
            git
        };
        let mut header = format!("{title}  {} · {git}{partial}", root.total());
        // This count covers visible files only. A partial scan cannot prove absence.
        if budget >= 64 {
            let count = self.1.len();
            header.push_str(&format!(
                " · AGENTS.md {count}{}",
                if root.partial { "+" } else { "" }
            ));
            for path in self.1.iter().filter(|p| p.contains(['/', '\\'])).take(3) {
                let next = format!("{header} {}", quoted(path));
                if estimate_tokens(&next) > budget / 3 {
                    break;
                }
                header = next;
            }
        }
        let mut rows = Vec::new();
        if !root.files.is_empty() {
            rows.push(root.file_list());
        }
        // Reserve room for the top level first. Upgrade individual directories only
        // after all their siblings have a row, charging the final o200k text.
        let first_dir = rows.len();
        for &i in root.children.iter().take(TOKENS) {
            rows.push(self.0[i].summary());
        }
        let mut body = rows.join("\n");
        if rows.len() - first_dir < root.children.len()
            || estimate_tokens(&body) + estimate_tokens(&header) + 1 > budget
        {
            return self.compact(&header, budget);
        }
        let mut remaining =
            budget.saturating_sub(estimate_tokens(&header) + estimate_tokens(&body) + 1);
        for (row, &i) in rows[first_dir..].iter_mut().zip(&root.children) {
            if remaining == 0 {
                break;
            }
            for depth in (1..=3).rev() {
                let mut expanded = String::new();
                self.expand(i, "", depth, &mut expanded);
                if expanded.len() > 8 * TOKENS {
                    continue;
                }
                let cost = estimate_tokens(&expanded).saturating_sub(estimate_tokens(row));
                if cost <= remaining {
                    remaining -= cost;
                    *row = expanded;
                    break;
                }
            }
        }
        body = rows.join("\n");
        if body.is_empty() {
            return (estimate_tokens(&header) <= budget).then_some(header);
        }
        let result = format!("{header}\n{body}");
        if estimate_tokens(&result) <= budget {
            Some(result)
        } else {
            self.compact(&header, budget)
        }
    }

    fn compact(&self, header: &str, budget: usize) -> Option<String> {
        let root = &self.0[0];
        let mut result = header.to_owned();
        let note = "\n… (tree truncated)";
        let mut left = budget.checked_sub(estimate_tokens(header) + estimate_tokens(note) + 2)?;
        let mut add = |item: String| {
            let cost = estimate_tokens(&item);
            if cost <= left {
                result.push_str(&item);
                left -= cost;
                true
            } else {
                false
            }
        };
        for (i, file) in root.files.iter().take(8).enumerate() {
            if !add(format!(
                "{}{}",
                if i == 0 { "\n" } else { " " },
                quoted(file)
            )) {
                break;
            }
        }
        for (j, &i) in root.children.iter().enumerate() {
            let sub = &self.0[i];
            if !add(format!(
                "{}{}/({})",
                if j == 0 { "\n" } else { " " },
                quoted(&sub.name),
                sub.number()
            )) {
                break;
            }
        }
        result.push_str(note);
        (estimate_tokens(&result) <= budget).then_some(result)
    }

    fn expand(&self, index: usize, indent: &str, depth: usize, out: &mut String) {
        let dir = &self.0[index];
        out.push_str(indent);
        if depth == 0 || dir.partial || dir.count == 0 && dir.children.is_empty() {
            out.push_str(&dir.summary());
            return;
        }
        out.push_str(&quoted(&dir.name));
        out.push('/');
        if !dir.files.is_empty() {
            out.push_str(if dir.children.is_empty() {
                "  "
            } else {
                "\n  "
            });
            if !dir.children.is_empty() {
                out.push_str(indent);
            }
            out.push_str(&dir.file_list());
        }
        let next = format!("{indent}  ");
        if dir.files.is_empty()
            && dir.children.len() >= 4
            && dir.children.iter().all(|&i| {
                let sub = &self.0[i];
                sub.children.is_empty() && sub.files.len() >= 3 && priority(&sub.files[0]) == 4
            })
        {
            out.push_str(&format!("  {} ·", dir.total()));
            for &i in &dir.children {
                let sub = &self.0[i];
                out.push_str(&format!(" {}/({})", quoted(&sub.name), sub.number()));
                if out.len() > TOKENS * 8 {
                    break;
                }
            }
        } else {
            for &i in &dir.children {
                out.push('\n');
                self.expand(i, &next, depth - 1, out);
                if out.len() > TOKENS * 8 {
                    break;
                }
            }
        }
    }
}

impl Directory {
    fn number(&self) -> String {
        format!("{}{}", self.count, if self.partial { "+" } else { "" })
    }

    fn total(&self) -> String {
        format!(
            "{} file{}",
            self.number(),
            if self.count == 1 && !self.partial {
                ""
            } else {
                "s"
            }
        )
    }

    fn summary(&self) -> String {
        let detail = if self.count == 0 && !self.partial && self.children.is_empty() {
            "(empty)".to_owned()
        } else {
            format!("{} …", self.total())
        };
        format!("{}/  {detail}", quoted(&self.name))
    }

    fn file_list(&self) -> String {
        let n = self.files.len();
        if n > 8 && priority(&self.files[0]) == 4 {
            let first = &self.files[0];
            let prefix = first
                .split_once(|ch: char| ch.is_ascii_digit())
                .map(|(prefix, _)| prefix);
            if prefix.is_some_and(|prefix| {
                self.files.iter().all(|s| {
                    s.starts_with(prefix)
                        && Path::new(s).extension() == Path::new(first).extension()
                })
            }) {
                return format!(
                    "{} … {} ({n} files)",
                    quoted(first),
                    quoted(&self.files[n - 1])
                );
            }
        }
        let mut list = self
            .files
            .iter()
            .take(12)
            .map(|s| quoted(s))
            .collect::<Vec<_>>()
            .join(" ");
        if n > 12 {
            list.push_str(&format!(" … (+{} files)", n - 12));
        }
        list
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::operation::RequestWorkGuard;
    use std::fs;

    fn scan(root: &Path, limit: usize) -> Tree {
        let (_guard, op) = RequestWorkGuard::new(
            rmcp::model::RequestId::String("tree-test".into()),
            tokio_util::sync::CancellationToken::new(),
        );
        Tree::scan(root, &op, limit).unwrap()
    }

    #[test]
    fn shallow_walk_obeys_anchored_parent_ignores_and_keeps_empty_siblings() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for dir in ["empty", "refunds", ".git", ".hidden", "src/nested"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::write(root.join(".gitignore"), "/src/nested/skip.txt\n").unwrap();
        fs::write(root.join(".ignore"), "skip.bin\n").unwrap();
        for file in [
            "README.md",
            "package.json",
            ".git/config",
            ".hidden/a",
            "src/nested/skip.txt",
            "src/nested/main.js",
            "refunds/skip.bin",
        ] {
            fs::write(root.join(file), "").unwrap();
        }
        for i in 1..=18 {
            fs::write(root.join(format!("refunds/gateway-{i:02}.json")), "").unwrap();
        }
        let text = scan(root, ENTRIES)
            .render(".", "git clean", TOKENS)
            .unwrap();
        assert!(
            text.starts_with(".  24 files · git clean · AGENTS.md 0\nREADME.md package.json"),
            "{text}"
        );
        assert!(text.contains("empty/  (empty)"), "{text}");
        assert!(text.contains(".hidden/  a"), "{text}");
        assert!(
            text.contains("refunds/  gateway-01.json … gateway-18.json (18 files)"),
            "{text}"
        );
        assert!(text.contains("nested/  main.js"), "{text}");
        assert!(!text.contains("skip.") && !text.contains(".git/"), "{text}");
        fs::write(root.join("src/nested/AGENTS.md"), "local rules").unwrap();
        let nested = scan(root, ENTRIES)
            .render(".", "git clean", TOKENS)
            .unwrap();
        assert!(
            nested
                .lines()
                .next()
                .unwrap()
                .replace('\\', "/")
                .contains("AGENTS.md 1 src/nested/AGENTS.md"),
            "{nested}"
        );
    }

    #[test]
    fn partial_scan_and_output_truncation_are_distinct() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for i in 0..80 {
            let path = root.join(format!("folder-{i:02}"));
            fs::create_dir(&path).unwrap();
            fs::write(path.join("x"), "").unwrap();
        }
        let lower = scan(root, 81).render(".", "git clean", TOKENS).unwrap();
        assert!(
            lower.contains("1+ files")
                && lower.contains("partial scan")
                && lower.contains("AGENTS.md 0+"),
            "{lower}"
        );
        let bounded = scan(root, ENTRIES).render(".", "git clean", 100).unwrap();
        assert!(
            bounded.contains("80 files") && bounded.contains("tree truncated"),
            "{bounded}"
        );
        assert!(!bounded.contains("partial scan") && estimate_tokens(&bounded) <= 100);
    }
}
