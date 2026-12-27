//! fastshell core: bash-backed foreground commands and bounded background jobs.

mod apply_patch_hint;
pub(crate) mod bash;
mod buffer;
mod encoding;
mod foreground;
pub(crate) mod jobs;
mod normalize;
mod output;
mod process;
mod ptc_run;

use crate::model::ToolResponse;
use crate::paths::{canonical_existing, display_path, parse_input_path};
use bash::BashLocator;
use jobs::JobManager;
use schemars::JsonSchema;
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::SystemTime;

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
pub(crate) const MAX_BLOCKING_CALL_MS: u64 = 240_000;
const DEFAULT_WAIT_MS: u64 = 30_000;

fn default_login_shell() -> bool {
    true
}

fn default_wait_ms() -> Option<u64> {
    Some(DEFAULT_WAIT_MS)
}

/// Parameters for a foreground bash command.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RunRequest {
    #[schemars(description = crate::model_guidance::data_description("{stdout,stderr,exitCode,timedOut,truncated,durationMs}. 1 MiB per stream."))]
    #[serde(default)]
    pub data: bool,
    /// Bash command.
    pub command: String,
    /// PTC display only. The server adds this field to the PTC schema.
    #[schemars(skip)]
    pub max_tokens: Option<usize>,
    /// Absolute path. Defaults to session cwd.
    pub cwd: Option<String>,
    /// Kill process tree after 120000 ms by default. Use run_background beyond 240000 ms.
    #[schemars(range(min = 1, max = 240_000))]
    pub timeout_ms: Option<u64>,
    /// Load the Bash profile by default. False skips profiles and rc files.
    #[serde(default = "default_login_shell")]
    #[schemars(default = "default_login_shell")]
    pub login_shell: bool,
    /// Override output detection with a WHATWG label, e.g. gbk. Returns UTF-8.
    pub encoding: Option<String>,
}

/// Parameters for starting a background bash command.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RunBackgroundRequest {
    #[schemars(description = crate::model_guidance::data_description("{jobId,log}."))]
    #[serde(default)]
    pub data: bool,
    /// Bash command.
    pub command: String,
    /// Absolute path. Defaults to session cwd.
    pub cwd: Option<String>,
    /// Load the Bash profile by default. False skips profiles and rc files.
    #[serde(default = "default_login_shell")]
    #[schemars(default = "default_login_shell")]
    pub login_shell: bool,
    /// Default WHATWG encoding for job_output, e.g. gbk.
    pub encoding: Option<String>,
}

/// Parameters for querying a background job.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct JobOutputRequest {
    #[schemars(description = crate::model_guidance::data_description("{status,exitCode,lines:[{seq,text}],omittedRanges,truncated,log}."))]
    #[serde(default)]
    pub data: bool,
    /// ID from run_background.
    pub job_id: String,
    /// Wait up to this many ms for exit. Use 0 for a snapshot.
    #[schemars(default = "default_wait_ms", range(min = 0, max = 240_000))]
    pub wait_ms: Option<u64>,
    /// Start after this log line. Omit to resume from the last call.
    #[schemars(range(min = 0))]
    pub after_seq: Option<u64>,
    /// Override the job's WHATWG encoding for this call. Returns UTF-8.
    pub encoding: Option<String>,
}

/// Parameters for terminating a background job tree.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct JobKillRequest {
    #[schemars(description = crate::model_guidance::data_description("{status,exitCode}."))]
    #[serde(default)]
    pub data: bool,
    /// ID from run_background.
    pub job_id: String,
}

/// Parameters for listing persistent background jobs.
#[derive(Clone, Debug, Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct JobListRequest {
    #[schemars(description = crate::model_guidance::data_description("{jobs,nextOffset}."))]
    #[serde(default)]
    pub data: bool,
    /// Defaults to running. Finished includes interrupted jobs. All lists running jobs first.
    #[serde(default)]
    #[schemars(default)]
    pub status: JobListStatus,
    /// Page size. Defaults to fastshell.job_list_limit (20).
    #[schemars(range(min = 1, max = 100))]
    pub limit: Option<i64>,
    /// Jobs to skip. Use the Partial offset.
    #[schemars(range(min = 0))]
    pub offset: Option<i64>,
}

/// Lifecycle subset exposed by `job_list`.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum JobListStatus {
    /// Jobs whose process trees are still alive.
    #[default]
    Running,
    /// Retained exited and interrupted records.
    Finished,
    /// Running jobs followed by retained terminal records.
    All,
}

/// Stateful shell service shared by all five tools in one MCP connection.
#[derive(Clone, Debug)]
pub struct FastShell {
    bash: Arc<BashLocator>,
    jobs: JobManager,
    session: Arc<crate::session::SessionContext>,
}

impl FastShell {
    /// Creates a shell service whose background-job registry is shared across server restarts.
    pub fn new() -> Self {
        Self::with_session(crate::session::SessionContext::library_default())
    }

    /// Creates a shell service bound to one immutable MCP connection.
    pub(crate) fn with_session(session: Arc<crate::session::SessionContext>) -> Self {
        Self {
            bash: Arc::new(BashLocator::default()),
            jobs: JobManager::with_session(Arc::clone(&session)),
            session,
        }
    }

    /// Executes a bounded foreground command.
    pub fn run(&self, request: RunRequest) -> ToolResponse {
        self.run_until_cancelled(request, || false)
    }

    pub(crate) fn run_until_cancelled(
        &self,
        request: RunRequest,
        cancelled: impl Fn() -> bool,
    ) -> ToolResponse {
        if request.command.trim().is_empty() {
            return ToolResponse::error("Invalid command: it must be a non-empty string.");
        }
        let timeout_ms = request.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
        if !(1..=MAX_BLOCKING_CALL_MS).contains(&timeout_ms) {
            return invalid_timeout(timeout_ms);
        }
        let compact = if request.data {
            None
        } else if crate::ptc_display::enabled() {
            match ptc_run::Budget::new(request.max_tokens) {
                Ok(budget) => Some(budget),
                Err(error) => return ToolResponse::error(error),
            }
        } else {
            if let Err(error) = output::validate_run_budget(timeout_ms) {
                return ToolResponse::error(error);
            }
            None
        };
        let encoding = match request
            .encoding
            .as_deref()
            .map(encoding::validate_output_encoding)
            .transpose()
        {
            Ok(encoding) => encoding,
            Err(error) => return ToolResponse::error(error),
        };
        let cwd = match resolve_cwd(
            request.cwd.as_deref(),
            self.session.environment.cwd(),
            self.session.environment.var("FASTCTX_PTC").as_deref() == Ok("1"),
        ) {
            Ok(cwd) => cwd,
            Err(error) => return ToolResponse::error(error),
        };
        let environment = &self.session.command_environment;
        let bash = match self.bash.resolve(environment) {
            Ok(bash) => bash,
            Err(error) => return ToolResponse::error(error),
        };
        foreground::run(
            foreground::ForegroundCommand {
                data: request.data,
                compact,
                bash: &bash,
                command: &request.command,
                cwd: &cwd,
                timeout_ms,
                login_shell: request.login_shell,
                encoding,
                environment,
                utf8_locale: self.bash.utf8_locale(environment, &bash),
            },
            cancelled,
        )
    }

    /// Starts a background command and returns immediately.
    pub fn run_background(&self, request: RunBackgroundRequest) -> ToolResponse {
        if request.command.trim().is_empty() {
            return ToolResponse::error("Invalid command: it must be a non-empty string.");
        }
        let encoding = match request
            .encoding
            .as_deref()
            .map(encoding::validate_output_encoding)
            .transpose()
        {
            Ok(encoding) => encoding,
            Err(error) => return ToolResponse::error(error),
        };
        let cwd = match resolve_cwd(
            request.cwd.as_deref(),
            self.session.environment.cwd(),
            false,
        ) {
            Ok(cwd) => cwd,
            Err(error) => return ToolResponse::error(error),
        };
        let environment = &self.session.command_environment;
        let bash = match self.bash.resolve(environment) {
            Ok(bash) => bash,
            Err(error) => return ToolResponse::error(error),
        };
        self.jobs.start(jobs::BackgroundLaunch {
            data: request.data,
            bash: &bash,
            command: &request.command,
            cwd: &cwd,
            login_shell: request.login_shell,
            encoding,
            environment,
            utf8_locale: self.bash.utf8_locale(environment, &bash),
        })
    }

    /// Returns output after an explicit sequence anchor or the server-side cursor.
    pub fn job_output(&self, request: JobOutputRequest) -> ToolResponse {
        self.job_output_until_cancelled(request, || false)
    }

    pub(crate) fn job_output_until_cancelled(
        &self,
        request: JobOutputRequest,
        cancelled: impl Fn() -> bool,
    ) -> ToolResponse {
        let wait_ms = request.wait_ms.unwrap_or(DEFAULT_WAIT_MS);
        if wait_ms > MAX_BLOCKING_CALL_MS {
            return ToolResponse::error(format!(
                "Invalid wait_ms value: {wait_ms}. Expected an integer from 0 to 240000."
            ));
        }
        let encoding = match request
            .encoding
            .as_deref()
            .map(encoding::validate_output_encoding)
            .transpose()
        {
            Ok(encoding) => encoding,
            Err(error) => return ToolResponse::error(error),
        };
        self.jobs.output_until_cancelled(
            &request.job_id,
            wait_ms,
            request.after_seq,
            encoding,
            request.data,
            cancelled,
        )
    }

    /// Terminates a job's whole process tree, or reports its prior exit.
    pub fn job_kill(&self, request: JobKillRequest) -> ToolResponse {
        self.jobs.kill(&request.job_id, request.data)
    }

    /// Lists a bounded lifecycle subset across every server session.
    pub fn job_list(&self, request: JobListRequest) -> ToolResponse {
        let offset = request.offset.unwrap_or(0);
        if offset < 0 {
            return ToolResponse::error(format!(
                "Invalid offset value: {offset}. Expected a non-negative integer."
            ));
        }
        if let Some(limit) = request.limit
            && !(1..=crate::control::settings::MAX_JOB_LIST_LIMIT as i64).contains(&limit)
        {
            return ToolResponse::error(format!(
                "Invalid limit value: {limit}. Expected an integer from 1 to 100."
            ));
        }
        self.jobs.list(
            request.status,
            offset as u64,
            request.limit.map(|limit| limit as u64),
            request.data,
        )
    }

    pub(crate) fn background_status(
        &self,
        exclude: Option<&str>,
    ) -> Option<crate::background_status::BackgroundStatus> {
        self.jobs.background_status_at(exclude, SystemTime::now())
    }
}

impl Default for FastShell {
    fn default() -> Self {
        Self::new()
    }
}

fn invalid_timeout(timeout_ms: u64) -> ToolResponse {
    ToolResponse::error(format!(
        "Invalid timeout_ms value: {timeout_ms}. Expected an integer from 1 to 240000."
    ))
}

fn resolve_cwd(
    input: Option<&str>,
    session_cwd: &std::path::Path,
    allow_relative: bool,
) -> Result<PathBuf, String> {
    let path = match input {
        Some(input) => {
            let mut path = parse_input_path(input);
            if allow_relative && crate::paths::is_session_relative(&path) {
                path = session_cwd.join(path);
            } else if !path.is_absolute() {
                return Err("The cwd parameter must be an absolute path.".to_string());
            }
            if !path.exists() {
                return Err(format!(
                    "Working directory does not exist: {}",
                    display_path(&path)
                ));
            }
            if !path.is_dir() {
                return Err(format!(
                    "Working directory is not a directory: {}",
                    display_path(&path)
                ));
            }
            path
        }
        None => session_cwd.to_path_buf(),
    };
    Ok(canonical_existing(&path).unwrap_or(path))
}
