//! Single-source prose for routing local-file work into the model-visible tool surface.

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

/// Keep the response contract next to the flag in each deferred tool schema.
pub(crate) fn data_description(shape: &str) -> String {
    format!(
        "Omit for display. Set true for Code Mode processing. Check isError before using structuredContent {shape}"
    )
}

pub(crate) fn server_instructions(enable_shell: bool) -> String {
    let mut summary = String::from("Local-file tools for inspection, search and replacement.");
    if enable_shell {
        summary.push_str(" Includes Bash and background jobs.");
    }
    summary
}
