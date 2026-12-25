//! Text, image, PDF, and raw-byte dispatch for the file-inspection tool.

mod batch;
mod hex_file;
mod image_file;
mod selection;
pub use selection::{ReadCursor, ReadSelection};
#[cfg(feature = "pdf")]
mod pdf;
#[cfg(not(feature = "pdf"))]
#[path = "pdf_disabled.rs"]
mod pdf;
#[cfg(feature = "pdf")]
mod pdf_engine;
mod text_file;

use crate::binary::detect_binary_type;
use crate::budget::{READ_TOKEN_BUDGET_ENV, tool_token_budget};
use crate::model::ToolResponse;
use crate::paths::{
    canonical_existing, display_path, io_error_message, local_target, missing_read_file_message,
};
use schemars::JsonSchema;
use serde::Deserialize;
use std::fs;
use std::io::Read;

/// Line window for a text read that omits `limit`: unbounded, so the token budget is the only
/// ceiling on how much one call returns.
///
/// A second fixed window would silently cap every default read far below the configured budget,
/// forcing continuation calls the budget was raised to avoid. Do not reintroduce a numeric default
/// here; page explicitly with `limit` instead. (2026-07-25)
const UNBOUNDED_LINE_LIMIT: usize = usize::MAX;
/// Line window for a hex read that omits `limit`.
///
/// Hex keeps a fixed default where text does not: a dump exists to inspect a byte range rather
/// than to deliver a whole binary, and its candidate window is estimated from the budget with a
/// deliberately loose factor, so an unbounded default would buffer hundreds of thousands of
/// rendered lines before the budget trimmed them back. (2026-07-25)
const DEFAULT_HEX_LINE_LIMIT: usize = 2_000;
const MAX_LINE_CHARS: usize = 2_000;
const TOTAL_COUNT_SIZE_LIMIT: u64 = 64 * 1024 * 1024;

/// Automatic channel dispatch or raw-byte viewing.
#[derive(Clone, Copy, Debug, Default, Deserialize, JsonSchema, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum ViewMode {
    /// Select the text, image, or PDF channel from the file type.
    #[default]
    Auto,
    /// Return a paged hexadecimal dump of the raw bytes.
    Hex,
}

/// Parameters for the file-inspection tool; offset is a one-based line number.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReadRequest {
    #[schemars(description = crate::model_guidance::data_description("{path,text,encoding,totalLines,nextOffset} or batch {files}. Text only."))]
    #[serde(default)]
    pub data: bool,
    /// File to inspect; mutually exclusive with files.
    #[schemars(description = crate::model_guidance::local_path_description(
        "Single file instead of files."
    ))]
    pub file_path: Option<String>,
    /// 1–32 ordered text ranges. Only limit and the response format may accompany files.
    #[schemars(length(min = 1, max = 32))]
    pub files: Option<Vec<BatchReadEntry>>,
    /// Shorthand for files. Pass 1–32 path strings from glob.files or grep.matches.
    #[schemars(length(min = 1, max = 32))]
    pub paths: Option<Vec<String>>,
    /// Text selection. Strings accept globs, objects identify exact paths or grep hits.
    pub select: Option<Vec<ReadSelection>>,
    /// Lines preceding each selected grep hit.
    pub before: Option<usize>,
    /// Lines following each selected grep hit.
    pub after: Option<usize>,
    /// Continue the same selection from nextCursor.
    pub cursor: Option<ReadCursor>,
    /// First line (1-based).
    #[schemars(range(min = 1))]
    pub offset: Option<usize>,
    /// Line count or default per range.
    #[schemars(range(min = 1))]
    pub limit: Option<usize>,
    /// PDF range e.g. 1-5, max 20. Required for text above 10 pages.
    pub pages: Option<String>,
    /// PDF defaults to text.
    #[schemars(with = "Option<pdf::PdfMode>")]
    pub pdf_mode: Option<String>,
    /// Override text detection with a WHATWG label, e.g. gbk.
    pub encoding: Option<String>,
    /// Use hex for raw bytes.
    #[schemars(with = "Option<ViewMode>")]
    pub view: Option<String>,
}

/// One text range in a batch inspection request.
#[derive(Clone, Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct BatchReadEntry {
    /// Text file to inspect.
    #[schemars(description = crate::model_guidance::local_path_description(
        "Text file."
    ))]
    pub path: String,
    /// First line (1-based).
    #[schemars(range(min = 1))]
    pub offset: Option<usize>,
    /// Override line count.
    #[schemars(range(min = 1))]
    pub limit: Option<usize>,
    /// Source encoding override.
    pub encoding: Option<String>,
}

/// Reads text, images, PDFs, or raw bytes and surfaces every expected failure explicitly.
pub fn read_file(mut request: ReadRequest) -> ToolResponse {
    if let Some(select) = request.select.take() {
        return selection::read(request, select);
    }
    if request.before.is_some() || request.after.is_some() || request.cursor.is_some() {
        return ToolResponse::error("before, after and cursor require select.");
    }
    if let Some(paths) = request.paths.take() {
        if request.files.is_some() || request.file_path.is_some() {
            return ToolResponse::error("Use paths instead of file_path or files.");
        }
        let mut entries = Vec::with_capacity(paths.len());
        for path in paths {
            // Search results may contain escaped native components. Never turn a
            // lossy name into a request for a different file in the text reader.
            let native = match crate::path_codec::parse_input_path(&path)
                .and_then(crate::paths::session_path)
            {
                Ok(native) => native,
                Err(error) => return ToolResponse::error(error),
            };
            let path = display_path(&native);
            if crate::paths::parse_input_path(&path) != native {
                return ToolResponse::error("Cannot represent a search path as a text filename.");
            }
            entries.push(BatchReadEntry {
                path,
                offset: None,
                limit: None,
                encoding: None,
            });
        }
        request.files = Some(entries);
    }
    match (request.file_path.as_deref(), request.files.as_ref()) {
        (Some(_), Some(_)) | (None, None) => {
            return ToolResponse::error("Provide exactly one of file_path or files.");
        }
        (None, Some(_)) => return batch::read_text_files(request),
        (Some(_), None) => {}
    }
    let file_path = request
        .file_path
        .as_deref()
        .expect("single-file shape was validated");
    let parsed = match local_target(file_path) {
        Ok(path) => path,
        Err(message) => return ToolResponse::error(message),
    };
    let input_display = display_path(&parsed);
    let metadata = match fs::metadata(&parsed) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return ToolResponse::error(missing_read_file_message(&input_display));
        }
        Err(error) => return ToolResponse::error(io_error_message(&parsed, &error)),
    };
    let path = canonical_existing(&parsed).unwrap_or(parsed);
    let path_display = display_path(&path);
    if metadata.is_dir() {
        return ToolResponse::error(format!(
            "{path_display} is a directory, not a file. Use the glob tool to list its contents."
        ));
    }
    if !metadata.is_file() {
        return ToolResponse::error(format!(
            "Cannot read non-regular file: {path_display}. Only regular files are supported."
        ));
    }
    let mut prefix = Vec::new();
    let prefix_result =
        fs::File::open(&path).and_then(|file| file.take(8 * 1024).read_to_end(&mut prefix));
    if let Err(error) = prefix_result {
        return ToolResponse::error(io_error_message(&path, &error));
    }

    let view = match parse_view(request.view.as_deref()) {
        Ok(view) => view,
        Err(message) => return ToolResponse::error(message),
    };
    if view == ViewMode::Hex {
        for (parameter, present) in [
            ("pdf_mode", request.pdf_mode.is_some()),
            ("pages", request.pages.is_some()),
            ("encoding", request.encoding.is_some()),
        ] {
            if present {
                return ToolResponse::error(format!(
                    "The {parameter} parameter cannot be combined with view=\"hex\"."
                ));
            }
        }
        let budget = match tool_token_budget(READ_TOKEN_BUDGET_ENV) {
            Ok(budget) => budget,
            Err(message) => return ToolResponse::error(message),
        };
        return hex_file::read_hex_file(&path, request.offset, request.limit, budget);
    }

    if pdf::is_pdf(&path, &prefix) {
        if request.encoding.is_some() {
            return ToolResponse::error("The encoding parameter only applies to text files.");
        }
        let mode = match pdf::parse_pdf_mode(request.pdf_mode.as_deref()) {
            Ok(mode) => mode,
            Err(message) => return ToolResponse::error(message),
        };
        let budget = if mode == pdf::PdfMode::Text {
            match tool_token_budget(READ_TOKEN_BUDGET_ENV) {
                Ok(budget) => Some(budget),
                Err(message) => return ToolResponse::error(message),
            }
        } else {
            None
        };
        return pdf::read_pdf(&path, request.pages.as_deref(), mode, budget);
    }
    if request.pages.is_some() {
        return ToolResponse::error("The pages parameter only applies to PDF files.");
    }
    if request.pdf_mode.is_some() {
        return ToolResponse::error("The pdf_mode parameter only applies to PDF files.");
    }
    if image_file::detect_image_mime(&path, &prefix).is_some() {
        if request.encoding.is_some() {
            return ToolResponse::error("The encoding parameter only applies to text files.");
        }
        return image_file::read_image(&path);
    }
    if request.data {
        return data::read(&path, &path_display, &request);
    }
    let budget = match tool_token_budget(READ_TOKEN_BUDGET_ENV) {
        Ok(budget) => budget,
        Err(message) => return ToolResponse::error(message),
    };
    text_file::read_text_file(
        &path,
        &path_display,
        request.offset,
        request.limit,
        request.encoding.as_deref(),
        detect_binary_type(&prefix),
        budget,
    )
}

mod data;

fn parse_view(value: Option<&str>) -> Result<ViewMode, String> {
    match value {
        None | Some("auto") => Ok(ViewMode::Auto),
        Some("hex") => Ok(ViewMode::Hex),
        Some(value) => Err(format!(
            "Invalid view value \"{value}\". Use \"auto\" or \"hex\"."
        )),
    }
}

fn binary_error(path_display: &str, binary_type: Option<&str>) -> ToolResponse {
    ToolResponse::error(binary_error_message(path_display, binary_type))
}

fn binary_error_message(path_display: &str, binary_type: Option<&str>) -> String {
    let kind = binary_type.map_or_else(String::new, |kind| format!(" (looks like {kind})"));
    format!(
        "Cannot read binary file as text: {path_display}{kind}. Use view=\"hex\" to inspect its raw bytes."
    )
}
