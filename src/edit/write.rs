//! Full-file writes from Code Mode. Preflight the complete batch, then commit
//! one file at a time under the same name and identity locks as replace.
use super::ReplaceService;
use super::document::TextDocument;
use super::locks::{FilePathLock, PathIdentity};
use crate::model::{DATA_BYTES, ToolResponse, json_len};
use crate::paths::{display_path, io_error_message, parse_input_path, session_path};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct WriteChange {
    pub path: String,
    pub text: String,
    /// Original byte revision from a full file snapshot. Omit only for a new file.
    pub revision: Option<String>,
}

struct Plan {
    path: PathBuf,
    name: PathIdentity,
    original: Option<(PathIdentity, String)>,
    bytes: Vec<u8>,
}

impl Plan {
    fn prepare(
        change: WriteChange,
        limit_mib: u64,
        seen: &mut BTreeSet<PathIdentity>,
    ) -> Result<Option<Self>, String> {
        if change.path.contains('\0') {
            return Err("A file path cannot contain NUL.".into());
        }
        let path = session_path(crate::path_codec::parse_input_path(&change.path)?)?;
        let display = display_path(&path);
        if parse_input_path(&display) != path {
            return Err("The path cannot be represented as a text filename.".into());
        }
        let plan = if let Some(expected) = change.revision {
            let doc = TextDocument::open(&display, None, limit_mib)?;
            if doc.revision() != expected {
                return Err("Stale revision. Read the file again before writing.".into());
            }
            let name = PathIdentity::for_name(doc.target_path())?;
            let identity = PathIdentity::for_existing(doc.target_path())?;
            if !seen.insert(name.clone()) || !seen.insert(identity.clone()) {
                return Err("Duplicate write target.".into());
            }
            let bytes = doc.encode_full_text(&change.text)?;
            if bytes == doc.original_bytes() {
                return Ok(None);
            }
            Self {
                path,
                name,
                original: Some((identity, expected)),
                bytes,
            }
        } else {
            match fs::symlink_metadata(&path) {
                Ok(_) => {
                    return Err("File already exists. Supply its revision to update it.".into());
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(io_error_message(&path, &e)),
            }
            let name = PathIdentity::for_name(&path)?;
            if !seen.insert(name.clone()) {
                return Err("Duplicate write target.".into());
            }
            Self {
                path,
                name,
                original: None,
                bytes: change.text.into_bytes(),
            }
        };
        if plan.bytes.len() as u64 > limit_mib.saturating_mul(1024 * 1024) {
            return Err(format!(
                "Encoded file would exceed the {limit_mib} MiB edit limit."
            ));
        }
        Ok(Some(plan))
    }

    fn commit(self, editor: &ReplaceService, limit_mib: u64) -> Result<(), String> {
        let name_lock = editor.path_locks.for_identity(&self.name);
        let _name_guard = name_lock.lock().unwrap();
        let _name_file = FilePathLock::acquire(&self.name, &self.path)?;
        let Some((identity, revision)) = self.original else {
            if PathIdentity::for_name(&self.path)? != self.name {
                return Err("Target directory changed during write.".into());
            }
            return create_exclusive(&self.path, &self.bytes)
                .map_err(|e| io_error_message(&self.path, &e));
        };
        let lock = editor.path_locks.for_identity(&identity);
        let _guard = lock.lock().unwrap();
        let _file = FilePathLock::acquire(&identity, &self.path)?;
        let doc = TextDocument::open(&display_path(&self.path), None, limit_mib)?;
        if PathIdentity::for_existing(doc.target_path())? != identity
            || PathIdentity::for_name(doc.target_path())? != self.name
            || doc.revision() != revision
        {
            return Err("File changed during write. Read it again before retrying.".into());
        }
        doc.commit(&self.bytes)
    }
}

// persist_noclobber never replaces a target that appeared after preflight.
fn create_exclusive(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".fastctx-write-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing parent directory"))?;
    let mut temp = builder.tempfile_in(parent)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(path).map_err(|e| e.error)?;
    Ok(())
}

pub(crate) fn write_files(
    editor: &ReplaceService,
    changes: Vec<WriteChange>,
    max_file_size_mib: u64,
) -> ToolResponse {
    let mut plans = Vec::new();
    let mut seen = BTreeSet::new();
    let mut failures = Vec::<Value>::new();
    let mut unchanged = 0usize;
    let mut count = 0usize;
    for change in changes {
        let path = change.path.clone();
        match Plan::prepare(change, max_file_size_mib, &mut seen) {
            Ok(Some(plan)) => plans.push((path, plan)),
            Ok(None) => unchanged += 1,
            Err(message) => failures.push(json!({"path": path, "message": message})),
        }
    }
    let aborted = !failures.is_empty();
    let skipped = if aborted { plans.len() } else { 0 };
    if !aborted {
        for (path, plan) in plans {
            match plan.commit(editor, max_file_size_mib) {
                Ok(()) => count += 1,
                Err(message) => failures.push(json!({"path": path, "message": message})),
            }
        }
    }
    let failed = failures.len();
    let mut left = DATA_BYTES.saturating_sub(512);
    let shown = failures
        .iter()
        .take_while(|f| {
            let Some(remaining) = left.checked_sub(json_len(f) + 1) else {
                return false;
            };
            left = remaining;
            true
        })
        .count();
    failures.truncate(shown);
    ToolResponse::data(json!({
        "count": count, "fileCount": count, "unchanged": unchanged, "aborted": aborted,
        "skipped": skipped, "failed": failed, "failures": failures, "truncated": shown < failed,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::revision::revision;

    fn change(path: &Path, text: &str, original: Option<&[u8]>) -> WriteChange {
        WriteChange {
            path: display_path(path),
            text: text.to_owned(),
            revision: original.map(revision),
        }
    }

    fn write(changes: Vec<WriteChange>) -> Value {
        write_files(&ReplaceService::new(), changes, 2)
            .data
            .unwrap()
    }

    #[test]
    fn stale_duplicate_and_unversioned_targets_abort_before_any_write() {
        let tmp = tempfile::tempdir().unwrap();
        let new = tmp.path().join("new.txt");
        let old = tmp.path().join("old.txt");
        fs::write(&old, b"current").unwrap();
        for rejected in [
            change(&old, "x", Some(b"stale")),
            change(&old, "x", None),
            change(&new, "other", None),
        ] {
            let result = write(vec![change(&new, "new", None), rejected]);
            assert_eq!(result["count"], 0);
            assert_eq!(result["failed"], 1);
            assert_eq!(result["skipped"], 1);
            assert_eq!(result["aborted"], true);
            assert!(!new.exists());
            assert_eq!(fs::read(&old).unwrap(), b"current");
        }
        let result = write(vec![
            change(&old, "current", Some(b"current")),
            change(&old, "update", Some(b"current")),
        ]);
        assert_eq!(result["failed"], 1);
        assert_eq!(fs::read(&old).unwrap(), b"current");
    }

    #[test]
    fn preserve_bom_encoding_mixed_endings_and_explicit_final_newline() {
        let tmp = tempfile::tempdir().unwrap();
        let utf16 = tmp.path().join("utf16.txt");
        let mixed = tmp.path().join("mixed.txt");
        let new = tmp.path().join("new.txt");
        let encode = |s: &str| {
            std::iter::once(0xfeffu16)
                .chain(s.encode_utf16())
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>()
        };
        let original = encode("原文\r\nsecond\r\n");
        fs::write(&utf16, &original).unwrap();
        fs::write(&mixed, b"foo\r\nbar\n").unwrap();
        let result = write(vec![
            change(&utf16, "新文\nsecond", Some(&original)),
            change(&mixed, "foo\r\nbar\n", Some(b"foo\r\nbar\n")),
            change(&new, "created\n", None),
        ]);
        assert_eq!(result["failed"], 0, "{result}");
        assert_eq!(result["count"], 2);
        assert_eq!(result["unchanged"], 1);
        assert_eq!(fs::read(&utf16).unwrap(), encode("新文\r\nsecond"));
        assert_eq!(fs::read(&mixed).unwrap(), b"foo\r\nbar\n");
        assert_eq!(fs::read(&new).unwrap(), b"created\n");
    }

    #[test]
    fn concurrent_creation_and_final_revision_race_cannot_clobber_another_writer() {
        let tmp = tempfile::tempdir().unwrap();
        let new = tmp.path().join("new.txt");
        let plan = Plan::prepare(change(&new, "ours", None), 2, &mut BTreeSet::new())
            .unwrap()
            .unwrap();
        fs::write(&new, b"theirs").unwrap();
        assert!(plan.commit(&ReplaceService::new(), 2).is_err());
        assert_eq!(fs::read(&new).unwrap(), b"theirs");
        super::super::document::set_before_commit_hook(|path| fs::write(path, b"latest").unwrap());
        let result = write(vec![change(&new, "ours", Some(b"theirs"))]);
        assert_eq!(result["failed"], 1);
        assert_eq!(result["count"], 0);
        assert_eq!(fs::read(&new).unwrap(), b"latest");
    }
}
