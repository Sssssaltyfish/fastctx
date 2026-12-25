//! Compact presentation for Code Mode. Keep native path identity, data responses,
//! and continuation parameters independent of the readable view.
pub(crate) fn enabled() -> bool {
    crate::session::var("FASTCTX_PTC").as_deref() == Ok("1")
}

/// Receives a single normalized display path, never a rendered line or source text.
pub(crate) fn path(display: &str) -> &str {
    if !enabled() {
        return display;
    }
    let Ok(cwd) = crate::session::current_dir() else {
        return display;
    };
    let prefix = crate::path_codec::display_path(&cwd);
    display
        .strip_prefix(prefix.trim_end_matches('/'))
        .and_then(|suffix| suffix.strip_prefix('/'))
        .filter(|relative| !relative.is_empty() && !relative.starts_with('/'))
        .unwrap_or(display)
}

/// Called only on internally generated search notes. Preserve skipped paths,
/// counts, empty results, and all continuation information.
pub(crate) fn omit_terminal(note: &str, tally: &crate::skip_report::SkipTally) -> bool {
    tally.is_empty() && note.starts_with("(Complete: all ") && enabled()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::SessionEnvironment;
    use std::sync::Arc;

    #[test]
    fn compact_rendering_keeps_source_and_paging_separate() {
        use crate::{ToolContent, ToolResponse, glob_tool::glob_files, grep_tool::grep_files};
        use serde_json::{from_value, json};
        use tokio_util::sync::CancellationToken;

        fn body(result: ToolResponse) -> String {
            assert!(!result.is_error, "{result:?}");
            let ToolContent::Text(s) = result.content.into_iter().next().unwrap() else {
                panic!("expected text")
            };
            s
        }

        let tmp = tempfile::tempdir().unwrap();
        let cwd = crate::paths::canonical_existing(tmp.path()).unwrap();
        let marker = format!(
            "{} (Complete: all 2 files shown.)",
            crate::path_codec::display_path(&cwd.join("a.txt"))
        );
        std::fs::write(cwd.join("a.txt"), &marker).unwrap();
        std::fs::write(cwd.join("b.txt"), "second").unwrap();
        let ptc = Arc::new(SessionEnvironment::new(
            cwd,
            vec![("FASTCTX_PTC".into(), "1".into())],
        ));
        ptc.activate(|| {
            let glob = |limit| {
                body(glob_files(
                    from_value(json!({"pattern":["*.txt"],"limit":limit})).unwrap(),
                    CancellationToken::new(),
                ))
            };
            assert_eq!(glob(2), "a.txt\nb.txt");
            assert!(glob(1).contains("offset=1"));
            let read = body(crate::read_tool::read_file(
                from_value(json!({"files":[{"path":"a.txt"}]})).unwrap(),
            ));
            let grep = body(grep_files(
                from_value(json!({"pattern":"Complete","output_mode":"content"})).unwrap(),
                CancellationToken::new(),
            ));
            for text in [read, grep] {
                assert!(text.starts_with("a.txt\n"), "{text}");
                assert!(text.ends_with(&marker), "{text}");
            }
        });
    }

    #[test]
    fn only_shorten_inside_the_active_session() {
        let cwd = std::env::current_dir().unwrap().join("demo");
        let prefix = crate::path_codec::display_path(&cwd);
        let inside = format!("{prefix}/src/main.rs");
        let neighbor = format!("{prefix}-other/src/main.rs");
        let ordinary = Arc::new(SessionEnvironment::new(cwd.clone(), vec![]));
        let ptc = Arc::new(SessionEnvironment::new(
            cwd,
            vec![("FASTCTX_PTC".into(), "1".into())],
        ));
        ordinary.activate(|| {
            assert_eq!(path(&inside), inside);
            ptc.activate(|| {
                assert_eq!(path(&inside), "src/main.rs");
                assert_eq!(path(&neighbor), neighbor);
                let mut tally = crate::skip_report::SkipTally::default();
                assert!(omit_terminal("(Complete: all 2 files shown.)", &tally));
                assert!(!omit_terminal("(Partial: more available.)", &tally));
                tally.files = 1;
                assert!(!omit_terminal("(Complete: all 2 files shown.)", &tally));
            });
            assert_eq!(path(&inside), inside);
        });
    }
}
