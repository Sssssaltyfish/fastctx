//! Foreground command supervision with timeout and output-independent process life.

use crate::model::ToolResponse;
use crate::shell::encoding::OutputEncoding;
use crate::shell::output::{
    CapturedOutput, DataStream, capture_foreground, capture_stream, format_foreground,
};
use crate::shell::process::{exit_code, spawn_bash};
use std::io::{self, PipeReader};
use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub(crate) struct ForegroundCommand<'a> {
    pub(crate) data: bool,
    pub(crate) compact: Option<super::ptc_run::Budget>,
    pub(crate) bash: &'a Path,
    pub(crate) command: &'a str,
    pub(crate) cwd: &'a Path,
    pub(crate) timeout_ms: u64,
    pub(crate) login_shell: bool,
    pub(crate) encoding: Option<OutputEncoding>,
    pub(crate) environment: &'a crate::session::SessionEnvironment,
    pub(crate) utf8_locale: &'a str,
}

type Reader<T> = mpsc::Receiver<io::Result<T>>;

enum Readers {
    Merged(Reader<CapturedOutput>),
    Split(Reader<DataStream>, Reader<DataStream>),
}

fn start_reader<T: Send + 'static>(
    capture: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<Reader<T>> {
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::Builder::new().spawn(move || {
        let _ = tx.send(capture());
    })?;
    Ok(rx)
}

impl Readers {
    fn start(
        stdout: PipeReader,
        stderr: Option<PipeReader>,
        encoding: Option<OutputEncoding>,
        compact: bool,
    ) -> io::Result<Self> {
        // Both pipes must drain concurrently even when one fills before the other.
        match stderr {
            Some(stderr) => Ok(Self::Split(
                start_reader(move || capture_stream(stdout, encoding))?,
                start_reader(move || capture_stream(stderr, encoding))?,
            )),
            None => Ok(Self::Merged(start_reader(move || {
                capture_foreground(stdout, compact)
            })?)),
        }
    }
}

fn finish<T>(reader: Reader<T>, deadline: Instant) -> Result<T, String> {
    reader
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => {
                "Command output pipe did not close after process termination."
            }
            mpsc::RecvTimeoutError::Disconnected => "The command-output reader panicked.",
        })?
        .map_err(|error| format!("Cannot read command output: {error}."))
}

/// Runs one command while reserving enough time for MCP response serialization.
pub(crate) fn run(spec: ForegroundCommand<'_>, cancelled: impl Fn() -> bool) -> ToolResponse {
    let ForegroundCommand {
        data,
        compact,
        bash,
        command,
        cwd,
        timeout_ms,
        login_shell,
        encoding,
        environment,
        utf8_locale,
    } = spec;
    let (stderr, writer) = if data {
        match io::pipe() {
            Ok((reader, writer)) => (Some(reader), Some(writer)),
            Err(error) => return ToolResponse::error(format!("Cannot open stderr pipe: {error}.")),
        }
    } else {
        (None, None)
    };
    let mut process = match spawn_bash(
        bash,
        command,
        cwd,
        login_shell,
        environment,
        utf8_locale,
        writer,
    ) {
        Ok(process) => process,
        Err(error) => return ToolResponse::error(format!("Cannot start the command: {error}.")),
    };
    let started = Instant::now();
    let readers = match Readers::start(process.take_output(), stderr, encoding, compact.is_some()) {
        Ok(readers) => readers,
        Err(error) => {
            let _ = process.terminate_tree();
            return ToolResponse::error(format!("Cannot start command output reader: {error}."));
        }
    };
    let mut timed_out = false;
    let status = loop {
        match process.try_wait() {
            Ok(Some(status)) => {
                // A shell that detached descendants must not leave them outside this tool's lifetime.
                if let Err(error) = process.terminate_tree() {
                    return ToolResponse::error(format!(
                        "The command exited, but its remaining process tree could not be terminated: {error}. Stop the descendants manually before retrying."
                    ));
                }
                break status;
            }
            Ok(None) => {}
            Err(error) => {
                if let Err(kill_error) = process.terminate_tree() {
                    return ToolResponse::error(format!(
                        "Cannot monitor the command process ({error}), and its process tree could not be terminated ({kill_error}). Stop it manually and retry."
                    ));
                }
                return ToolResponse::error(format!(
                    "Cannot monitor the command process: {error}. Retry the command."
                ));
            }
        }
        if cancelled() {
            if let Err(error) = process.terminate_tree() {
                return ToolResponse::error(format!(
                    "The command was cancelled, but its process tree could not be terminated: {error}. Stop it manually before retrying."
                ));
            }
            return ToolResponse::error(
                "The command was cancelled and its process tree was terminated.".to_string(),
            );
        }
        if started.elapsed() >= Duration::from_millis(timeout_ms) {
            timed_out = true;
            match process.terminate_tree() {
                Ok(status) => break status,
                Err(error) => {
                    return ToolResponse::error(format!(
                        "The command timed out after {timeout_ms} ms, but its process tree could not be terminated: {error}. Stop it manually and retry."
                    ));
                }
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    };

    let duration = started.elapsed().as_millis();
    let code = exit_code(status);
    // A descendant that escaped supervision might still hold a pipe handle.
    let deadline = Instant::now() + Duration::from_secs(5);
    let response = match readers {
        Readers::Merged(reader) => finish(reader, deadline).map(|output| {
            format_foreground(
                &output,
                command,
                code,
                timed_out.then_some(timeout_ms),
                encoding,
                compact,
            )
        }),
        Readers::Split(stdout, stderr) => finish(stdout, deadline).and_then(|out| {
            let err = finish(stderr, deadline)?;
            Ok(ToolResponse::data(serde_json::json!({
                "stdout": out.text, "stderr": err.text,
                "stdoutTruncated": out.truncated, "stderrTruncated": err.truncated,
                "stdoutLossy": out.lossy, "stderrLossy": err.lossy,
                "truncated": out.truncated || err.truncated,
                "exitCode": code, "timedOut": timed_out, "durationMs": duration,
            })))
        }),
    };
    response.unwrap_or_else(ToolResponse::error)
}
