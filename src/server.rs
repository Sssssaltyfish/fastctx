//! Unified rmcp registration, feature gating, and shared tool state.

use crate::budget::{GLOB_TOKEN_BUDGET_ENV, GREP_TOKEN_BUDGET_ENV, READ_TOKEN_BUDGET_ENV};
use crate::edit::ReplaceService;
use crate::file_executor::GrepGlobExecutor;
use crate::glob_tool::{GlobRequest, glob_files_cancellable};
use crate::grep_tool::{GrepRequest, grep_files_cancellable};
use crate::read_tool::{ReadRequest, read_file};
use crate::server_manifest::{ToolContract, ToolManifest};
use crate::server_support::{
    BudgetRetry, CancellableBlockingRequest, run_blocking, run_blocking_cancellable,
};
use crate::session::SessionContext;
use crate::shell::FastShell;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, Implementation, ServerCapabilities, ServerInfo};
use rmcp::service::RequestContext;
use rmcp::{RoleServer, ServerHandler, tool, tool_handler, tool_router};
use std::sync::Arc;
use tokio::sync::Semaphore;

const MAX_FILE_OPERATIONS: usize = 8;
const MAX_SHELL_OPERATIONS: usize = 16;
const MAX_REPLACE_OPERATIONS: usize = 8;
const MIN_FILE_TOKENS: usize = 16;

fn supports_file_budget(name: &str) -> bool {
    matches!(name, "inspect_local_file" | "grep" | "glob" | "replace")
}

// Validate at dispatch, before replace can acquire locks or mutate any files.
// Leave run's own max_tokens argument in place for its outcome-specific budgets.
fn take_file_budget(
    name: &str,
    args: &mut serde_json::Map<String, serde_json::Value>,
    session: &SessionContext,
) -> Result<Option<usize>, rmcp::ErrorData> {
    if !supports_file_budget(name) {
        return Ok(None);
    }
    let Some(value) = args.remove("max_tokens") else {
        return Ok(None);
    };
    if session.environment.var("FASTCTX_PTC").as_deref() != Ok("1")
        || args.get("data").is_some_and(|data| data != false)
    {
        return Err(rmcp::ErrorData::invalid_params(
            "max_tokens requires FASTCTX_PTC=1 and readable:true.",
            None,
        ));
    }
    let limit = value
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| *n >= MIN_FILE_TOKENS)
        .ok_or_else(|| {
            rmcp::ErrorData::invalid_params(
                format!("max_tokens must be an integer of at least {MIN_FILE_TOKENS}."),
                None,
            )
        })?;
    Ok(Some(limit))
}

/// Optional tool groups published by the single `fastctx` server.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct ServerOptions {
    /// Publish the five shell tools.
    pub enable_shell: bool,
}

impl ServerOptions {
    /// Enables all nine tools; intended for contract tests and doctor probes.
    pub const fn all() -> Self {
        Self { enable_shell: true }
    }
}

/// The single stateful MCP server for default file tools and the optional shell group.
#[derive(Clone, Debug)]
pub struct FastCtxServer {
    tool_router: ToolRouter<Self>,
    options: ServerOptions,
    pub(crate) shell: FastShell,
    pub(crate) replace: ReplaceService,
    pub(crate) file_permits: Arc<Semaphore>,
    pub(crate) grep_glob_executor: Arc<GrepGlobExecutor>,
    pub(crate) shell_permits: Arc<Semaphore>,
    pub(crate) replace_permits: Arc<Semaphore>,
    pub(crate) session: Arc<SessionContext>,
    pub(crate) activity: Arc<crate::runtime::activity::RuntimeActivity>,
}

/// Expensive executors and process-wide admission gates shared by every control-center session.
#[derive(Clone, Debug)]
pub struct SharedRuntime {
    file_permits: Arc<Semaphore>,
    grep_glob_executor: Arc<GrepGlobExecutor>,
    shell_permits: Arc<Semaphore>,
    replace: ReplaceService,
    replace_permits: Arc<Semaphore>,
    activity: Arc<crate::runtime::activity::RuntimeActivity>,
}

impl SharedRuntime {
    /// Creates one per-user runtime around the configured search executor.
    pub(crate) fn new(grep_glob_executor: Arc<GrepGlobExecutor>) -> Arc<Self> {
        Self::with_activity(
            grep_glob_executor,
            crate::runtime::activity::RuntimeActivity::new(),
        )
    }

    pub(crate) fn with_activity(
        grep_glob_executor: Arc<GrepGlobExecutor>,
        activity: Arc<crate::runtime::activity::RuntimeActivity>,
    ) -> Arc<Self> {
        Arc::new(Self {
            file_permits: Arc::new(Semaphore::new(MAX_FILE_OPERATIONS)),
            grep_glob_executor,
            shell_permits: Arc::new(Semaphore::new(MAX_SHELL_OPERATIONS)),
            replace: ReplaceService::new(),
            replace_permits: Arc::new(Semaphore::new(MAX_REPLACE_OPERATIONS)),
            activity,
        })
    }
}

impl FastCtxServer {
    /// Creates the default four-tool server, including byte-preserving replacement.
    pub fn new() -> Self {
        Self::with_options(ServerOptions::default())
    }

    /// Creates one server whose visible tools are selected by startup flags.
    pub fn with_options(options: ServerOptions) -> Self {
        Self::with_options_and_executor(options, GrepGlobExecutor::shared())
    }

    /// Creates a server with the process-startup search executor selected by current-user config.
    pub(crate) fn with_options_and_executor(
        options: ServerOptions,
        grep_glob_executor: Arc<GrepGlobExecutor>,
    ) -> Self {
        Self::with_session_and_runtime(
            options,
            SessionContext::library_default(),
            SharedRuntime::new(grep_glob_executor),
        )
    }

    /// Creates one isolated MCP connection backed by a shared per-user runtime.
    pub(crate) fn with_session_and_runtime(
        options: ServerOptions,
        session: Arc<SessionContext>,
        runtime: Arc<SharedRuntime>,
    ) -> Self {
        let mut tool_router = Self::file_tool_router();
        tool_router.merge(Self::shell_tool_router());
        tool_router.merge(Self::edit_tool_router());
        // rmcp's attribute accepts only a literal. Replace its inert placeholder before the router
        // is observable so the positive route still has one production source.
        tool_router
            .map
            .get_mut("inspect_local_file")
            .expect("the compiled file router must contain inspect_local_file")
            .attr
            .description = Some(crate::model_guidance::INSPECT_TOOL_DESCRIPTION.into());
        for entry in ToolManifest::entries() {
            if !entry.group.enabled(options.enable_shell) {
                tool_router.remove_route(entry.name);
            }
        }
        // Every consumer of a tool definition reads it back out of this router — the
        // stdio `tools/list` answer, `tool_definitions`, and the contract hashes doctor
        // compares across processes. Normalizing here keeps all of them on one shape;
        // doing it in `tool_definitions` instead would make doctor compare a normalized
        // expectation against an underived wire answer.
        for route in tool_router.map.values_mut() {
            route.attr.input_schema = Arc::new(crate::tool_schema::normalize_published_schema(
                &route.attr.input_schema,
            ));
            if route.attr.name == "run"
                && session.environment.var("FASTCTX_PTC").as_deref() == Ok("1")
            {
                let schema = Arc::make_mut(&mut route.attr.input_schema);
                schema["properties"]["cwd"]["description"] =
                    "Absolute path or session-relative. Defaults to session cwd.".into();
            }
            if session.environment.var("FASTCTX_STRUCTURED").as_deref() == Ok("1") {
                let schema = Arc::make_mut(&mut route.attr.input_schema);
                let properties = schema
                    .get_mut("properties")
                    .and_then(|v| v.as_object_mut())
                    .expect("tool parameters must be an object");
                let mut flag = properties.remove("data").expect("missing response flag");
                let shape = flag["description"]
                    .as_str()
                    .unwrap_or_default()
                    .split_once("structuredContent ")
                    .map_or("", |(_, shape)| shape);
                flag["description"] = format!(
                    "True for display. Otherwise check isError and use structuredContent {shape}"
                )
                .into();
                properties.insert("readable".into(), flag);
                if session.environment.var("FASTCTX_PTC").as_deref() == Ok("1") {
                    let name = route.attr.name.as_ref();
                    if name == "glob" {
                        properties.insert("tree".into(), serde_json::json!({"type":"boolean"}));
                    }
                    if supports_file_budget(name) {
                        properties.insert("max_tokens".into(), serde_json::json!({
                            "type":"integer","minimum":MIN_FILE_TOKENS,
                            "description":"Readable text only, including notes. Capped by the tool budget."
                        }));
                    } else if name == "run" {
                        properties.insert(
                            "max_tokens".into(),
                            serde_json::json!({"type":"integer","minimum":16}),
                        );
                    }
                }
            }
        }
        let definitions = tool_router.list_all();
        ToolManifest::validate(&definitions, options.enable_shell)
            .expect("the compiled tool router must match ToolManifest");
        Self {
            tool_router,
            options,
            shell: FastShell::with_session(Arc::clone(&session)),
            replace: runtime.replace.clone(),
            file_permits: Arc::clone(&runtime.file_permits),
            grep_glob_executor: Arc::clone(&runtime.grep_glob_executor),
            shell_permits: Arc::clone(&runtime.shell_permits),
            replace_permits: Arc::clone(&runtime.replace_permits),
            activity: Arc::clone(&runtime.activity),
            session,
        }
    }

    /// Returns every definition exposed by MCP `tools/list` for tests and diagnostics.
    pub fn tool_definitions(&self) -> Vec<rmcp::model::Tool> {
        self.tool_router.list_all()
    }

    /// Returns stable contract hashes for every currently published tool.
    pub fn tool_contracts(&self) -> Vec<ToolContract> {
        ToolManifest::contracts(&self.tool_definitions())
            .expect("validated server tools must have manifest entries")
    }

    /// Returns the startup feature selection used by this server.
    pub const fn options(&self) -> ServerOptions {
        self.options
    }
}

impl Default for FastCtxServer {
    fn default() -> Self {
        Self::new()
    }
}

#[tool_router(router = file_tool_router, vis = "pub(crate)")]
impl FastCtxServer {
    #[tool(
        name = "inspect_local_file",
        description = "Inspect local files.",
        annotations(
            title = "Inspect local file",
            read_only_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn inspect_local_file(
        &self,
        Parameters(request): Parameters<ReadRequest>,
    ) -> CallToolResult {
        let _activity = self.activity.request();
        let status_shell = self.shell.clone();
        run_blocking(
            Arc::clone(&self.session),
            Arc::clone(&self.file_permits),
            READ_TOKEN_BUDGET_ENV,
            move || status_shell.background_status(None),
            BudgetRetry::Safe,
            move || read_file(request.clone()),
        )
        .await
    }

    #[tool(
        name = "grep",
        description = "Search files with Rust regex (no lookaround). Respects .gitignore. Returns absolute paths. Skips binary and undecodable files in directories. Continue Partial with offset.",
        annotations(
            title = "Search file contents",
            read_only_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn grep(
        &self,
        Parameters(request): Parameters<GrepRequest>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let _activity = self.activity.request();
        run_blocking_cancellable(
            CancellableBlockingRequest::new(
                Arc::clone(&self.session),
                context.id,
                context.ct,
                Arc::clone(&self.file_permits),
                Arc::clone(&self.grep_glob_executor),
                GREP_TOKEN_BUDGET_ENV,
            ),
            {
                let shell = self.shell.clone();
                move || shell.background_status(None)
            },
            move |operation, executor| grep_files_cancellable(operation, executor, request.clone()),
        )
        .await
    }

    #[tool(
        name = "glob",
        description = "Find files. Respects .ignore and .gitignore; skips .git by default. Copy ~fastctx~ escapes verbatim. Continue Partial with offset.",
        annotations(
            title = "Match file paths",
            read_only_hint = true,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn glob(
        &self,
        Parameters(request): Parameters<GlobRequest>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let _activity = self.activity.request();
        run_blocking_cancellable(
            CancellableBlockingRequest::new(
                Arc::clone(&self.session),
                context.id,
                context.ct,
                Arc::clone(&self.file_permits),
                Arc::clone(&self.grep_glob_executor),
                GLOB_TOKEN_BUDGET_ENV,
            ),
            {
                let shell = self.shell.clone();
                move || shell.background_status(None)
            },
            move |operation, executor| glob_files_cancellable(operation, executor, request.clone()),
        )
        .await
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for FastCtxServer {
    async fn call_tool(
        &self,
        mut request: rmcp::model::CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, rmcp::ErrorData> {
        // Translate at the session boundary. Old scripts may still explicitly select data.
        let args = request.arguments.get_or_insert_with(Default::default);
        if let Some(readable) = args.remove("readable") {
            let Some(readable) = readable.as_bool().filter(|_| !args.contains_key("data")) else {
                return Err(rmcp::ErrorData::invalid_params(
                    "Use a boolean readable without data",
                    None,
                ));
            };
            args.insert("data".into(), (!readable).into());
        } else if self
            .session
            .environment
            .var("FASTCTX_STRUCTURED")
            .as_deref()
            == Ok("1")
        {
            args.entry("data").or_insert(true.into());
        }
        let limit = take_file_budget(&request.name, args, &self.session)?;
        let call = self
            .tool_router
            .call(rmcp::handler::server::tool::ToolCallContext::new(
                self, request, context,
            ));
        crate::budget::REQUESTED_MAX_TOKENS.scope(limit, call).await
    }

    fn get_info(&self) -> ServerInfo {
        self.activity.touch();
        ServerInfo::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                env!("CARGO_PKG_NAME"),
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(
                if self.session.environment.var("FASTCTX_PTC").as_deref() == Ok("1") {
                    include_str!("../codex/runtime/lean.md").trim().to_owned()
                } else {
                    crate::model_guidance::server_instructions(self.options.enable_shell)
                },
            )
    }

    // The three `resources/*` methods stay on the rmcp defaults on purpose: both list methods
    // answer with an empty list, and `resources/read` answers method-not-found. Overriding them
    // to reject uniformly (added 0.2.2, reverted 2026-08-01) turned "this server has none" into a
    // failure, and a failed call makes a model retry with a different `server` argument rather
    // than switch tools — users reported chains of invented server names that the empty list
    // never produced. Do not reintroduce an override without evidence from a released build.
}

#[cfg(test)]
mod tests {
    use super::{FastCtxServer, ServerOptions, SharedRuntime};
    use crate::file_executor::GrepGlobExecutor;
    use crate::search_parallelism::MAX_SEARCH_PARALLELISM;
    use std::sync::Arc;

    #[test]
    fn configured_executor_is_the_server_search_source_for_serial_mid_and_maximum_p() {
        let middle = (MAX_SEARCH_PARALLELISM / 2).max(1);
        for parallelism in [1, middle, MAX_SEARCH_PARALLELISM] {
            let executor = Arc::new(GrepGlobExecutor::with_test_parallelism(parallelism));
            let server = FastCtxServer::with_options_and_executor(
                ServerOptions::default(),
                Arc::clone(&executor),
            );
            assert!(Arc::ptr_eq(&server.grep_glob_executor, &executor));
            assert_eq!(server.grep_glob_executor.parallelism(), parallelism);
            assert_eq!(server.grep_glob_executor.extra_capacity(), parallelism - 1);
        }
    }

    #[test]
    fn connections_share_runtime_resources_but_keep_distinct_session_contexts() {
        let executor = Arc::new(GrepGlobExecutor::with_test_parallelism(1));
        let runtime = SharedRuntime::new(Arc::clone(&executor));
        let first = FastCtxServer::with_session_and_runtime(
            ServerOptions::all(),
            crate::session::SessionContext::library_default(),
            Arc::clone(&runtime),
        );
        let second = FastCtxServer::with_session_and_runtime(
            ServerOptions::all(),
            crate::session::SessionContext::library_default(),
            runtime,
        );

        assert!(Arc::ptr_eq(&first.grep_glob_executor, &executor));
        assert!(Arc::ptr_eq(
            &first.grep_glob_executor,
            &second.grep_glob_executor
        ));
        assert!(Arc::ptr_eq(&first.file_permits, &second.file_permits));
        assert!(Arc::ptr_eq(&first.shell_permits, &second.shell_permits));
        assert!(Arc::ptr_eq(&first.replace_permits, &second.replace_permits));
        assert!(first.replace.shares_locks_with(&second.replace));
        assert!(Arc::ptr_eq(&first.activity, &second.activity));
        assert!(!Arc::ptr_eq(&first.session, &second.session));
    }
}
