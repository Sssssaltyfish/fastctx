//! Shell-tool routes merged into the single `fastctx` server.

use crate::budget::{GLOBAL_TOKEN_BUDGET_ENV, JOB_OUTPUT_TOKEN_BUDGET_ENV, RUN_TOKEN_BUDGET_ENV};
use crate::server::FastCtxServer;
use crate::server_support::{BudgetRetry, run_blocking};
use crate::shell::{
    JobKillRequest, JobListRequest, JobOutputRequest, RunBackgroundRequest, RunRequest,
};
use rmcp::RoleServer;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::CallToolResult;
use rmcp::service::RequestContext;
use rmcp::{tool, tool_router};
use std::sync::Arc;

#[tool_router(router = shell_tool_router, vis = "pub(crate)")]
impl FastCtxServer {
    #[tool(
        name = "run",
        description = "Noninteractive Bash (Git Bash on Windows). Use pwsh -NoProfile -Command '...' for PowerShell. Text merges streams, data separates them. Default 120s, use run_background beyond 240s.",
        annotations(
            title = "Run bash command",
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn run(
        &self,
        Parameters(request): Parameters<RunRequest>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let _activity = self.activity.request();
        let shell = self.shell.clone();
        let status_shell = self.shell.clone();
        run_blocking(
            Arc::clone(&self.session),
            Arc::clone(&self.shell_permits),
            RUN_TOKEN_BUDGET_ENV,
            move || status_shell.background_status(None),
            BudgetRetry::Never,
            move || shell.run_until_cancelled(request.clone(), || context.ct.is_cancelled()),
        )
        .await
    }

    #[tool(
        name = "run_background",
        description = "Start Bash without timeout. Returns job_id and log path. Poll job_output or stop via job_kill. No push notifications.",
        annotations(
            title = "Start background bash job",
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn run_background(
        &self,
        Parameters(request): Parameters<RunBackgroundRequest>,
    ) -> CallToolResult {
        let _activity = self.activity.request();
        let shell = self.shell.clone();
        let status_shell = self.shell.clone();
        run_blocking(
            Arc::clone(&self.session),
            Arc::clone(&self.shell_permits),
            GLOBAL_TOKEN_BUDGET_ENV,
            move || status_shell.background_status(None),
            BudgetRetry::Never,
            move || shell.run_background(request.clone()),
        )
        .await
    }

    #[tool(
        name = "job_output",
        description = "Get job status and unread output. For skipped lines use the log. Running jobs remain Partial.",
        annotations(
            title = "Check background job output",
            read_only_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn job_output(
        &self,
        Parameters(request): Parameters<JobOutputRequest>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let _activity = self.activity.request();
        let shell = self.shell.clone();
        let status_shell = self.shell.clone();
        let excluded_job = request.job_id.clone();
        run_blocking(
            Arc::clone(&self.session),
            Arc::clone(&self.shell_permits),
            JOB_OUTPUT_TOKEN_BUDGET_ENV,
            move || status_shell.background_status(Some(&excluded_job)),
            BudgetRetry::Never,
            move || shell.job_output_until_cancelled(request.clone(), || context.ct.is_cancelled()),
        )
        .await
    }

    #[tool(
        name = "job_kill",
        description = "Kill a background job's whole process tree. Killing a job that has\nalready exited is not an error.",
        annotations(
            title = "Kill background job",
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn job_kill(&self, Parameters(request): Parameters<JobKillRequest>) -> CallToolResult {
        let _activity = self.activity.request();
        let shell = self.shell.clone();
        let status_shell = self.shell.clone();
        let excluded_job = request.job_id.clone();
        run_blocking(
            Arc::clone(&self.session),
            Arc::clone(&self.shell_permits),
            GLOBAL_TOKEN_BUDGET_ENV,
            move || status_shell.background_status(Some(&excluded_job)),
            BudgetRetry::Never,
            move || shell.job_kill(request.clone()),
        )
        .await
    }

    #[tool(
        name = "job_list",
        description = "List background jobs across all FastCtx sessions for the current user. Use\nstatus=\"all\" only when both lifecycles are needed. Results are newest first\nwithin each lifecycle. Finished records remain available until the job\nstorage limit evicts the oldest.",
        annotations(
            title = "List background jobs",
            read_only_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn job_list(&self, Parameters(request): Parameters<JobListRequest>) -> CallToolResult {
        let _activity = self.activity.request();
        let shell = self.shell.clone();
        let status_shell = self.shell.clone();
        run_blocking(
            Arc::clone(&self.session),
            Arc::clone(&self.shell_permits),
            GLOBAL_TOKEN_BUDGET_ENV,
            move || status_shell.background_status(None),
            BudgetRetry::Never,
            move || shell.job_list(request.clone()),
        )
        .await
    }
}
