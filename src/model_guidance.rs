//! Single-source prose for routing local-file work into the model-visible tool surface.

/// Shared path-shape contract used by every file tool's path field.
pub(crate) const LOCAL_PATH_INPUT_GUIDANCE: &str = "Absolute path or session-relative.";

/// Shared by file discovery, search and replacement.
pub(crate) const GLOB_GUIDANCE: &str = r#"File globs, e.g. ["**/*.rs", "!tests/**"]. Exclusions win. With only exclusions, include everything else."#;

/// File-inspection tool description.
///
/// It leads with what the tool is over a local filesystem path, because that is the
/// sentence a routing decision is made on: `read_mcp_resource` competes for the same
/// intent and the discriminating fact is the input shape, not the verb (2026-08-08).
pub(crate) const INSPECT_TOOL_DESCRIPTION: &str = "Inspect a local file as numbered text, image, PDF or hex. Batch text with files. Resume Partial with the exact parameters shown.";

pub(crate) fn local_path_description(context: &str) -> String {
    format!("{LOCAL_PATH_INPUT_GUIDANCE} {context}")
}

/// Keep the response contract next to the flag in each tool schema.
pub(crate) fn data_description(shape: &str) -> String {
    format!(
        "Code Mode only. Omit for display. If true, check isError then use structuredContent {shape}"
    )
}

pub(crate) fn server_instructions(enable_shell: bool) -> String {
    let mut summary =
        String::from("Local-file tools: inspect (max 32 text ranges), search, replace.");
    if enable_shell {
        summary.push_str(" Bash and background jobs.");
    }
    summary
}
