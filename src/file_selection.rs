//! Read selectors and glob share a project walk. Exact file inputs bypass ignore
//! rules; patterns are expanded in caller order, with exclusions applied globally.
use crate::paths::{display_path, parse_input_path, session_path};
use globset::{Glob, GlobBuilder, GlobSetBuilder};
use ignore::{DirEntry, WalkBuilder};
use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path, PathBuf};

pub(crate) fn project_walk(
    root: &Path,
    include: impl Fn(&DirEntry) -> bool + Send + Sync + 'static,
) -> WalkBuilder {
    let mut walk = WalkBuilder::new(root);
    walk.standard_filters(false)
        .parents(true)
        .hidden(false)
        .ignore(true)
        .git_ignore(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(move |e| e.depth() == 0 || (e.file_name() != ".git" && include(e)));
    walk
}

fn has_meta(value: &str) -> bool {
    value.contains(['*', '?', '[', '{'])
}

fn compile(pattern: &str) -> Result<Glob, String> {
    GlobBuilder::new(pattern)
        .literal_separator(true)
        .build()
        .map_err(|e| format!("Invalid file pattern: {e}"))
}

fn readable_path(path: &Path) -> Result<String, String> {
    let shown = display_path(path);
    if parse_input_path(&shown) != path {
        return Err(format!(
            "Cannot represent a search path as a text filename: {}",
            crate::path_codec::display_path(path)
        ));
    }
    Ok(shown)
}

struct Selection {
    patterns: GlobSetBuilder,
    indices: Vec<usize>,
    // The fixed prefix and maximum depth keep src/*.js out of test/ and src/vendor/.
    branches: Vec<(PathBuf, Option<usize>)>,
}

impl Selection {
    fn new() -> Self {
        Self {
            patterns: GlobSetBuilder::new(),
            indices: Vec::new(),
            branches: Vec::new(),
        }
    }

    fn add(&mut self, index: usize, pattern: &Path) -> Result<(), String> {
        let key = readable_path(pattern)?;
        self.patterns.add(compile(&key)?);
        self.indices.push(index);
        let prefix = pattern
            .components()
            .take_while(|c| !has_meta(&c.as_os_str().to_string_lossy()))
            .collect();
        let depth = (!key.contains("**")).then(|| pattern.components().count());
        self.branches.push((prefix, depth));
        Ok(())
    }

    fn collect(self, root: &Path, out: &mut Vec<(usize, PathBuf)>) -> Result<(), String> {
        let matcher = self.patterns.build().map_err(|e| e.to_string())?;
        let branches = self.branches;
        let base = root.to_owned();
        let walk = project_walk(root, move |entry| {
            if !entry.file_type().is_some_and(|t| t.is_dir()) {
                return true;
            }
            let dir = entry.path().strip_prefix(&base).unwrap_or(entry.path());
            branches.iter().any(|(prefix, depth)| {
                depth.is_none_or(|n| entry.depth() < n)
                    && (prefix.starts_with(dir) || dir.starts_with(prefix))
            })
        });
        let mut matches = Vec::new();
        for item in walk.build() {
            let entry = item.map_err(|e| format!("Incomplete file selection: {e}"))?;
            let path = entry.path();
            if entry.depth() == 0 || entry.file_type().is_some_and(|t| t.is_dir()) {
                continue;
            }
            matcher.matches_into(path.strip_prefix(root).unwrap_or(path), &mut matches);
            if let Some(&first) = matches.first() {
                if entry.path_is_symlink() && !path.is_file() {
                    continue;
                }
                if !entry
                    .file_type()
                    .is_some_and(|t| t.is_file() || t.is_symlink())
                {
                    continue;
                }
                out.push((self.indices[first], path.to_owned()));
                if out.len() > 100_000 {
                    return Err("Too many files to read. Narrow the selection.".into());
                }
            }
        }
        Ok(())
    }
}

/// Each output carries the original input index so the reader can interleave
/// exact, individually ranged entries without losing their order.
pub(crate) fn expand(inputs: &[(usize, &str)]) -> Result<Vec<(usize, String)>, String> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let cwd = crate::session::current_dir().map_err(|e| e.to_string())?;
    let mut walks = BTreeMap::<PathBuf, Selection>::new();
    let mut excluded = GlobSetBuilder::new();
    let mut files = Vec::new();
    for &(index, input) in inputs {
        let path = session_path(crate::path_codec::parse_input_path(input)?)?;
        // Existing filenames from glob or grep may themselves contain [, { or !.
        if (!input.starts_with('!') && !has_meta(input)) || path.is_file() {
            files.push((index, path));
            continue;
        }
        if let Some(pattern) = input.strip_prefix('!') {
            if pattern.is_empty() {
                return Err("Expected a file pattern after '!'.".into());
            }
            let pattern = parse_input_path(pattern);
            let key = if pattern.is_absolute() {
                display_path(&pattern)
            } else {
                let tail = pattern.strip_prefix(".").unwrap_or(&pattern);
                display_path(&Path::new(&globset::escape(&display_path(&cwd))).join(tail))
            };
            excluded.add(compile(&key)?);
            continue;
        }
        // Walk from cwd so parent ignore rules still apply to a literal prefix.
        // For external patterns, never start at an unrelated session directory.
        let root = match path.strip_prefix(&cwd) {
            Ok(tail) if !tail.components().any(|c| c == Component::ParentDir) => cwd.clone(),
            _ => path
                .components()
                .take_while(|c| !has_meta(&c.as_os_str().to_string_lossy()))
                .collect(),
        };
        let pattern = path.strip_prefix(&root).map_err(|e| e.to_string())?;
        walks
            .entry(root)
            .or_insert_with(Selection::new)
            .add(index, pattern)?;
    }
    if files.is_empty() && walks.is_empty() {
        return Err("Read selections require a positive path or pattern.".into());
    }
    let excluded = excluded.build().map_err(|e| e.to_string())?;
    for (root, selection) in walks {
        selection.collect(&root, &mut files)?;
    }
    let mut selected = files
        .into_iter()
        .filter(|(_, path)| !excluded.is_match(path))
        .map(|(index, path)| Ok((index, readable_path(&path)?)))
        .collect::<Result<Vec<_>, String>>()?;
    selected.sort_unstable();
    let mut seen = HashSet::new();
    selected.retain(|(_, path)| seen.insert(path.clone()));
    Ok(selected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glob_tool::{GlobRequest, glob_files};
    use crate::session::SessionEnvironment;
    use std::{fs, sync::Arc};

    #[test]
    fn project_glob_and_mixed_read_respect_ignores_and_literal_filenames() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().join("repo[1]");
        for directory in ["src", "build", ".git"] {
            fs::create_dir_all(cwd.join(directory)).unwrap();
        }
        fs::write(cwd.join(".gitignore"), "build/\n").unwrap();
        fs::write(cwd.join(".ignore"), "src/skip.js\n").unwrap();
        for name in [
            "src/a.js",
            "src/b.js",
            "src/c.js",
            "src/skip.js",
            "build/x.js",
            ".git/foo.js",
            "src/[ab].js",
            "!README",
            ".hidden.js",
        ] {
            fs::write(cwd.join(name), "fixture").unwrap();
        }
        fs::write(tmp.path().join("external.js"), "external").unwrap();
        let path = |name: &str| display_path(&cwd.join(name));
        Arc::new(SessionEnvironment::new(cwd.clone(), vec![])).activate(|| {
            let glob = |mode: &str| {
                let args: GlobRequest = serde_json::from_value(serde_json::json!({
                    "pattern": ["**/*.js"], "filter_mode": mode, "data": true
                }))
                .unwrap();
                glob_files(args, Default::default()).data.unwrap()["files"].clone()
            };
            assert_eq!(glob("ignore").as_array().unwrap().len(), 5);
            assert_eq!(glob("all").as_array().unwrap().len(), 8);
            let external = display_path(&tmp.path().join("*.js"));
            let inputs = [
                (0, "src/{c,a}.js"),
                (2, "src/[ab].js"),
                (3, "!README"),
                (4, "src/[a-c].js"),
                (5, "!src/c.js"),
                (6, "build/*.js"),
                (7, "src/skip.js"),
                (8, external.as_str()),
                (9, ".git/foo.js"),
            ];
            assert_eq!(
                expand(&inputs).unwrap(),
                vec![
                    (0, path("src/a.js")),
                    (2, path("src/[ab].js")),
                    (3, path("!README")),
                    (4, path("src/b.js")),
                    (7, path("src/skip.js")),
                    (8, display_path(&tmp.path().join("external.js"))),
                    (9, path(".git/foo.js")),
                ]
            );
            assert!(expand(&[(0, "!src/c.js")]).is_err());
            assert!(expand(&[]).unwrap().is_empty());
        });
    }
}
