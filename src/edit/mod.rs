//! Byte-preserving batch replacement with optimistic and cross-process write protection.

mod document;
mod locks;
pub(crate) mod private_storage;
mod replace;
pub(crate) mod write;

use crate::budget::token_budget;
use crate::glob_filter::GlobPatterns;
use crate::model::ToolResponse;
use locks::PathIdentity;
use schemars::JsonSchema;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, Weak};

/// One substitution in an ordered replacement. Flags default to the outer values.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReplaceEdit {
    pub pattern: String,
    pub replacement: String,
    #[schemars(with = "Option<Vec<String>>")]
    pub glob: Option<GlobPatterns>,
    pub literal: Option<bool>,
    pub case_insensitive: Option<bool>,
    pub dot_all: Option<bool>,
}

/// Parameters for deterministic batch replacement across one file or a project tree.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
pub struct ReplaceRequest {
    #[schemars(description = crate::model_guidance::data_description("{dryRun,count,files,failures,skipped,unreachable,truncated}."))]
    #[serde(default)]
    pub data: bool,
    /// Single regex. Escape literal braces.
    pub pattern: Option<String>,
    /// Groups $1 or ${name}. Use ${1}suffix to append text. $$ for literal $, empty to delete.
    pub replacement: Option<String>,
    /// Instead of pattern + replacement, give 1–32 ordered edits. Each sees prior results, inherits flags and may narrow glob. One total cap. Data includes editCounts in order.
    pub edits: Option<Vec<ReplaceEdit>>,
    /// Whole-file writes for Code Mode. Requires path "." and structured output, with no replacement options.
    #[serde(default, deserialize_with = "explicit_list")]
    #[schemars(with = "Option<Vec<write::WriteChange>>")]
    pub changes: Option<Vec<write::WriteChange>>,
    /// File or directory to edit.
    #[schemars(description = crate::model_guidance::local_path_description(
        "File or directory to edit."
    ))]
    pub path: String,
    /// Restrict a directory to exact files from glob.files or grep.matches. Paths relative to session cwd.
    #[serde(default, deserialize_with = "explicit_list")]
    #[schemars(with = "Option<Vec<String>>")]
    #[schemars(length(min = 1, max = 10000))]
    pub paths: Option<Vec<String>>,
    /// Filter candidate files.
    #[schemars(description = crate::model_guidance::GLOB_GUIDANCE)]
    // Published as a plain string array; see the note on GlobRequest::pattern. (2026-08-17)
    #[schemars(with = "Option<Vec<String>>")]
    pub glob: Option<GlobPatterns>,
    /// Match pattern literally.
    pub literal: Option<bool>,
    /// Also treat replacement text literally for rules where literal is true.
    pub literal_replacement: Option<bool>,
    /// Case-insensitive matching.
    pub case_insensitive: Option<bool>,
    /// `.` matches newlines and `\n` also matches `\r\n`.
    pub dot_all: Option<bool>,
    /// Abort before writing if total matches exceed this.
    pub max_replacements: Option<usize>,
    /// Require exactly this many total matches before preview or write.
    pub expect: Option<usize>,
    /// Preview matches and counts without writing.
    pub dry_run: Option<bool>,
    /// Single-file encoding override (WHATWG).
    pub encoding: Option<String>,
    /// Directory fallback for uncertain encodings.
    pub fallback_encoding: Option<String>,
}

// A null selection must never widen an intended batch to the entire directory.
fn explicit_list<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<Vec<T>>, D::Error> {
    Vec::deserialize(d).map(Some)
}

/// Stateful replacement service sharing in-process locks across concurrent calls.
#[derive(Clone, Debug)]
pub struct ReplaceService {
    path_locks: Arc<PathLocks>,
}

#[derive(Debug, Default)]
struct PathLocks {
    locks: Mutex<BTreeMap<PathIdentity, Weak<Mutex<()>>>>,
}

impl PathLocks {
    fn for_identity(&self, identity: &PathIdentity) -> Arc<Mutex<()>> {
        let key = identity.clone();
        let mut locks = self.locks.lock().unwrap();
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(Mutex::new(()));
        locks.insert(key, Arc::downgrade(&lock));
        lock
    }
}

impl ReplaceService {
    /// Creates a replacement service with shared target-identity locks.
    pub fn new() -> Self {
        Self {
            path_locks: Arc::new(PathLocks::default()),
        }
    }

    #[cfg(test)]
    pub(crate) fn shares_locks_with(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.path_locks, &other.path_locks)
    }

    /// Applies the replacement plan after counting matches across all candidates.
    pub fn replace(&self, request: ReplaceRequest) -> ToolResponse {
        self.replace_with_limit(
            request,
            crate::control::settings::DEFAULT_REPLACE_FILE_LIMIT_MIB as u64,
        )
    }

    pub(crate) fn replace_with_limit(
        &self,
        request: ReplaceRequest,
        max_file_size_mib: u64,
    ) -> ToolResponse {
        replace::replace(self, request, max_file_size_mib)
    }
}

impl Default for ReplaceService {
    fn default() -> Self {
        Self::new()
    }
}

fn edit_token_budget() -> Result<usize, String> {
    token_budget().map_err(|message| format!("{message} Fix the env var and restart the session."))
}

fn plural<'a>(count: usize, singular: &'a str, plural: &'a str) -> &'a str {
    if count == 1 { singular } else { plural }
}

#[cfg(test)]
mod tests {
    use super::{ReplaceRequest, ReplaceService};
    use crate::edit::document::set_before_commit_hook;

    fn response_text(response: &crate::ToolResponse) -> &str {
        match response.content.as_slice() {
            [crate::ToolContent::Text(text)] => text,
            content => panic!("expected one text block, got {content:?}"),
        }
    }

    fn request(path: &std::path::Path, pattern: &str, replacement: &str) -> ReplaceRequest {
        ReplaceRequest {
            data: false,
            pattern: Some(pattern.to_string()),
            replacement: Some(replacement.to_string()),
            edits: None,
            changes: None,
            path: crate::paths::display_path(path),
            paths: None,
            glob: None,
            literal: None,
            literal_replacement: None,
            case_insensitive: None,
            dot_all: None,
            max_replacements: None,
            expect: None,
            dry_run: None,
            encoding: None,
            fallback_encoding: None,
        }
    }

    #[test]
    fn literal_replacements_opt_in_per_effective_rule_without_changing_legacy_mcp() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("sample.js");
        let editor = ReplaceService::new();
        std::fs::write(&path, "a.b old\r\n").unwrap();
        let mut legacy = request(&path, "a.b", "[$0]$$");
        legacy.literal = Some(true);
        assert!(!editor.replace(legacy).is_error);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[a.b]$ old\r\n");

        let req = serde_json::from_value(json!({
            "path": path, "data":true, "literal":true, "literal_replacement":true,
            "edits":[
                {"pattern":"[a.b]$", "replacement":"${unbound} $0 $$"},
                {"literal":false, "pattern":"(old)", "replacement":"[$1]"}
            ],
            "expect":2
        }))
        .unwrap();
        assert_eq!(
            editor.replace(req).data.unwrap()["editCounts"],
            json!([1, 1])
        );
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "${unbound} $0 $$ [old]\r\n"
        );
    }

    #[test]
    fn expect_validates_the_entire_plan_on_preview_and_again_on_apply() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("a.txt");
        let b = root.path().join("b.txt");
        std::fs::write(&a, "old").unwrap();
        std::fs::write(&b, "old").unwrap();
        let editor = ReplaceService::new();
        let mut req: ReplaceRequest = serde_json::from_value(json!({
            "path":root.path(), "pattern":"old", "replacement":"new",
            "data":true, "dry_run":true, "expect":3
        }))
        .unwrap();
        assert!(editor.replace(req.clone()).is_error);
        req.expect = Some(2);
        assert_eq!(editor.replace(req.clone()).data.unwrap()["count"], 2);
        std::fs::write(&b, "old old").unwrap();
        req.dry_run = Some(false);
        assert!(editor.replace(req.clone()).is_error);
        assert_eq!(std::fs::read(&a).unwrap(), b"old");
        assert_eq!(std::fs::read(&b).unwrap(), b"old old");
        req.expect = Some(3);
        assert_eq!(editor.replace(req.clone()).data.unwrap()["count"], 3);
        req.expect = Some(0);
        assert_eq!(editor.replace(req).data.unwrap()["count"], 0);
    }

    #[test]
    fn whole_file_writes_cannot_mix_with_replacement_requests_or_accept_empty_lists() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("side_effect.txt");
        let editor = ReplaceService::new();
        let changes = json!([{"path":path,"text":"never"}]);
        for mut args in [
            json!({"path":".","data":true,"changes":[]}),
            json!({"path":".","data":false}),
            json!({"path":root.path(),"data":true}),
            json!({"path":".","data":true,"pattern":"x","replacement":"y"}),
            json!({"path":".","data":true,"glob":["*"]}),
            json!({"path":".","data":true,"expect":0}),
            json!({"path":".","data":true,"dry_run":true}),
        ] {
            if args.get("changes").is_none() {
                args["changes"] = changes.clone();
            }
            let result = editor.replace(serde_json::from_value(args).unwrap());
            assert!(result.is_error);
            assert!(!path.exists());
        }
        assert!(
            serde_json::from_value::<ReplaceRequest>(json!({
                "path":".","data":true,"changes":null,"pattern":"x","replacement":"y"
            }))
            .is_err()
        );
    }

    #[test]
    fn edits_share_the_cap_and_apply_in_order_within_intersecting_globs() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("a.txt");
        let other = root.path().join("b.txt");
        let excluded = root.path().join("ignore.txt");
        let before = b"\xef\xbb\xbfOLD.\r\nuntouched\n";
        for path in [&file, &other, &excluded] {
            std::fs::write(path, before).unwrap();
        }
        let mut req: ReplaceRequest = serde_json::from_value(json!({
            "path": root.path(), "glob": ["*.txt","!ignore.txt"],
            "edits": [
                {"pattern":"old.", "replacement":"new", "literal":true},
                {"pattern":"(new)", "replacement":"${1}er", "glob":["a.txt","ignore.txt"]},
                {"pattern":"absent","replacement":""}
            ],
            "case_insensitive":true, "max_replacements":2, "data":true
        }))
        .unwrap();
        let editor = ReplaceService::new();
        let refusal = editor.replace(req.clone());
        assert!(refusal.is_error && response_text(&refusal).contains("3 matches"));
        req.max_replacements = Some(3);
        req.dry_run = Some(true);
        let preview = editor.replace(req.clone()).data.unwrap();
        assert_eq!(preview["editCounts"], json!([2, 1, 0]));
        for path in [&file, &other, &excluded] {
            assert_eq!(std::fs::read(path).unwrap(), before);
        }
        req.dry_run = Some(false);
        let result = editor.replace(req).data.unwrap();
        assert_eq!(result["editCounts"], preview["editCounts"]);
        assert_eq!(result["files"], preview["files"]);
        assert_eq!(
            std::fs::read(file).unwrap(),
            b"\xef\xbb\xbfnewer\r\nuntouched\n"
        );
        assert_eq!(
            std::fs::read(other).unwrap(),
            b"\xef\xbb\xbfnew\r\nuntouched\n"
        );
        assert_eq!(std::fs::read(excluded).unwrap(), before);
    }

    #[test]
    fn invalid_later_edits_and_incomplete_capped_plans_never_write() {
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("a.txt");
        let large = root.path().join("b.txt");
        std::fs::write(&file, "old").unwrap();
        std::fs::write(&large, "old".repeat(1500)).unwrap();
        let editor = ReplaceService::new();
        for replacement in ["$missing".to_owned(), "x".repeat(1024)] {
            let req = serde_json::from_value(json!({
                "path": root.path(), "max_replacements": 1200,
                "edits":[
                    {"pattern":"old", "replacement":"new","glob":["a.txt"]},
                    {"pattern":"old","replacement":replacement, "glob":["b.txt"]}
                ]
            }))
            .unwrap();
            assert!(editor.replace_with_limit(req, 1).is_error);
            assert_eq!(std::fs::read(&file).unwrap(), b"old");
        }
    }

    #[test]
    fn replace_cas_rejects_external_changes() {
        let temp = tempfile::tempdir().unwrap();
        let editor = ReplaceService::new();
        let path = temp.path().join("replace.txt");
        std::fs::write(&path, b"old").unwrap();
        set_before_commit_hook(|path| std::fs::write(path, b"external replace").unwrap());

        let response = editor.replace(request(&path, "old", "new"));

        assert!(!response.is_error);
        assert!(response_text(&response).contains("changed on disk during the edit"));
        assert!(response_text(&response).contains(
            "(Partial: 0 replacements written in 0 files; 1 file failed — see the report above.)"
        ));
        assert_eq!(std::fs::read(&path).unwrap(), b"external replace");
    }

    #[test]
    fn candidate_set_is_frozen_before_the_first_replace_write() {
        let temp = tempfile::tempdir().unwrap();
        let editor = ReplaceService::new();
        let root = temp.path().join("tree");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a.txt"), b"hit\n").unwrap();
        std::fs::write(root.join("b.txt"), b"hit\n").unwrap();
        std::fs::write(root.join(".gitignore"), b"").unwrap();
        let ignore = root.join(".gitignore");
        set_before_commit_hook(move |_| std::fs::write(ignore, b"*.txt\n").unwrap());

        let response = editor.replace(request(&root, "hit", "done"));

        assert!(!response.is_error, "{}", response_text(&response));
        assert_eq!(std::fs::read(root.join("a.txt")).unwrap(), b"done\n");
        assert_eq!(std::fs::read(root.join("b.txt")).unwrap(), b"done\n");
    }

    #[cfg(unix)]
    #[test]
    fn replace_recognizes_symlink_aliases_as_one_target_identity() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let editor = ReplaceService::new();
        let root = temp.path().join("tree");
        std::fs::create_dir(&root).unwrap();
        let target = root.join("target.txt");
        let alias = root.join("alias.txt");
        std::fs::write(&target, b"hit\n").unwrap();
        symlink(&target, &alias).unwrap();

        let response = editor.replace(request(&root, "hit", "done"));

        assert!(!response.is_error, "{}", response_text(&response));
        assert!(
            response_text(&response).ends_with("(Complete: 1 replacement in 1 file.)"),
            "{}",
            response_text(&response)
        );
        assert_eq!(std::fs::read(&target).unwrap(), b"done\n");
        assert!(
            std::fs::symlink_metadata(alias)
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }
}
