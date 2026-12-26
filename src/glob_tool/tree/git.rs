//! Read only the requested subtree's short status, without refreshing the index.
use crate::{operation::OperationCtx, process_policy::noninteractive_command};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const FAILED: &str = "git status failed";
const LIMIT: usize = 8192;

pub(super) fn status(root: &Path, operation: &OperationCtx) -> String {
    let paths = crate::session::var_os("PATH").unwrap_or_default();
    let binary = if cfg!(windows) { "git.exe" } else { "git" };
    let Some(git) = std::env::split_paths(&paths)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(binary))
        .find(|p| p.is_file())
    else {
        return "git unavailable".into();
    };
    if !root.ancestors().any(|p| p.join(".git").exists()) {
        return "not a git repository".into();
    }
    let command = || {
        let mut command = noninteractive_command(&git);
        // Do not inherit GIT_DIR, GIT_WORK_TREE, pager, tracing or command overrides
        // from the daemon. Leave Git at the daemon cwd and use -C for discovery.
        command.env_clear();
        for key in [
            "PATH",
            "SystemRoot",
            "HOME",
            "USERPROFILE",
            "XDG_CONFIG_HOME",
            "TEMP",
            "TMP",
        ] {
            if let Some(value) = crate::session::var_os(key) {
                command.env(key, value);
            }
        }
        command
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .arg("-C")
            .arg(root)
            .args([
                "--no-pager",
                "--no-optional-locks",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.untrackedCache=false",
            ]);
        command
    };
    let start = Instant::now();
    let mut status = command();
    // A tracked file can specify a clean or process filter even on a read-only
    // status. Disable those drivers before Git inspects the worktree.
    let Some((code, keys)) = capture(
        command().args([
            "config",
            "--includes",
            "--null",
            "--name-only",
            "--get-regexp",
            r"^filter\..*\.(clean|process)$",
        ]),
        operation,
        start,
    ) else {
        return FAILED.into();
    };
    if !matches!(code, 0 | 1) || keys.len() > LIMIT {
        return FAILED.into();
    }
    for key in keys.split(|b| *b == 0).filter(|key| !key.is_empty()) {
        let Ok(key) = std::str::from_utf8(key) else {
            return FAILED.into();
        };
        let Some((driver, _)) = key.rsplit_once('.') else {
            return FAILED.into();
        };
        if key.contains(['=', '\n', '\r']) {
            return FAILED.into();
        }
        status
            .arg("-c")
            .arg(format!("{key}="))
            .arg("-c")
            .arg(format!("{driver}.required=false"));
    }
    status.args([
        "-c",
        "core.quotePath=false",
        "-c",
        "status.relativePaths=true",
        "-c",
        "color.status=false",
        "-c",
        "status.showStash=false",
        "status",
        "--short",
        "--no-renames",
        "--ignore-submodules=all",
        "--untracked-files=normal",
        "--",
        ".",
    ]);
    match capture(&mut status, operation, start) {
        Some((0, output)) => summary(&output),
        _ => FAILED.into(),
    }
}

fn capture(
    command: &mut Command,
    operation: &OperationCtx,
    start: Instant,
) -> Option<(i32, Vec<u8>)> {
    let mut child = command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let mut pipe = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut output = Vec::new();
        pipe.by_ref()
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut output)?;
        std::io::copy(&mut pipe, &mut std::io::sink())?;
        Ok::<_, std::io::Error>(output)
    });
    loop {
        match child.try_wait() {
            Ok(Some(exit)) => return Some((exit.code()?, reader.join().ok()?.ok()?)),
            Ok(None) if start.elapsed() < Duration::from_secs(2) && operation.check().is_ok() => {
                std::thread::sleep(Duration::from_millis(5));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn summary(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return "git clean".into();
    }
    let output = String::from_utf8_lossy(bytes);
    let mut status = String::from("git status");
    for (i, line) in output.lines().enumerate() {
        if i == 5 || crate::budget::estimate_tokens(&format!("{status} {line}")) > 80 {
            status.push_str(" …");
            break;
        }
        status.push_str(if i == 0 { " " } else { " · " });
        status.push_str(line.trim_start());
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_status_marks_omissions_and_never_calls_them_clean() {
        assert_eq!(summary(b""), "git clean");
        assert_eq!(
            summary(b" M src/a.rs\n?? docs/\n"),
            "git status M src/a.rs · ?? docs/"
        );
        assert_eq!(
            summary(&b" M a\n".repeat(6)),
            "git status M a · M a · M a · M a · M a …"
        );
    }
}
