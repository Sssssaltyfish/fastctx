//! Single-source prose for routing local-file work into the model-visible tool surface.

/// Positive routing shared by the host guidance file and every fresh MCP connection.
pub(crate) const LOCAL_FILE_ROUTE_GUIDANCE: &str = concat!(
    "Use absolute paths. Omit data for direct calls. In Code Mode,\n",
    "set data=true for structuredContent, check isError and emit only relevant results."
);

/// Shared path-shape contract used by every file tool's path field.
pub(crate) const LOCAL_PATH_INPUT_GUIDANCE: &str = "Absolute path.";

/// Opening sentence of the file-inspection tool's description.
///
/// It leads with what the tool is over a local filesystem path, because that is the
/// sentence a routing decision is made on: `read_mcp_resource` competes for the same
/// intent and the discriminating fact is the input shape, not the verb (2026-08-08).
const INSPECT_TOOL_SUMMARY: &str = concat!(
    "Inspect the contents of local filesystem paths: one file (text, image, or PDF),\n",
    "a batch of text files, or any file's raw bytes."
);

const INSPECT_TOOL_DETAILS: &str =
    "Text is line-numbered. Use files for multiple ranges. Follow Partial parameters exactly.";

pub(crate) fn local_path_description(context: &str) -> String {
    format!("{LOCAL_PATH_INPUT_GUIDANCE} {context}")
}

pub(crate) fn inspect_tool_description() -> String {
    format!(
        "{} {INSPECT_TOOL_DETAILS}",
        INSPECT_TOOL_SUMMARY.replace('\n', " ")
    )
}

pub(crate) fn server_instructions(enable_shell: bool) -> String {
    let tools = if enable_shell {
        "Local-file tools: inspect_local_file, grep, glob, replace, plus POSIX-bash shell tools."
    } else {
        "Local-file tools: inspect_local_file, grep, glob, and replace."
    };
    format!("{tools} {}", LOCAL_FILE_ROUTE_GUIDANCE.replace('\n', " "))
}
