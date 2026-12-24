//! Protocol-neutral content model between the tool core and MCP layer.

/// Bound intermediate Code Mode payloads separately from GPT's text budget.
pub(crate) const DATA_BYTES: usize = 1024 * 1024;

/// Rows are indivisible. Probe one extra row so nextOffset never guesses.
pub(crate) struct DataPage {
    offset: usize,
    limit: usize,
    bytes: usize,
    rows: Vec<serde_json::Value>,
    more: bool,
    error: Option<String>,
}

impl DataPage {
    pub(crate) fn new(offset: usize, limit: usize) -> Self {
        Self {
            offset,
            limit,
            bytes: 0,
            rows: Vec::new(),
            more: false,
            error: None,
        }
    }

    pub(crate) fn push(
        &mut self,
        row: impl FnOnce() -> std::io::Result<serde_json::Value>,
    ) -> bool {
        if self.rows.len() >= self.limit {
            self.more = true;
            return false;
        }
        let value = match row() {
            Ok(row) => row,
            Err(e) => {
                self.error = Some(e.to_string());
                return false;
            }
        };
        self.bytes += value.to_string().len() + 1;
        if self.bytes > DATA_BYTES {
            self.more = true;
            if self.rows.is_empty() {
                self.error = Some(
                    "One data row exceeds 1 MiB. Request less context or a smaller range.".into(),
                );
            }
            return false;
        }
        self.rows.push(value);
        true
    }

    pub(crate) fn finish(self, key: &str, skipped: usize) -> ToolResponse {
        if let Some(message) = self.error {
            return ToolResponse::error(message);
        }
        let next = self
            .more
            .then(|| self.offset.saturating_add(self.rows.len()));
        let mut value = serde_json::json!({"nextOffset":next,"skipped":skipped});
        value[key] = serde_json::Value::Array(self.rows);
        ToolResponse::data(value)
    }
}

/// Image-detail hint for the Codex vision pipeline.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ImageDetail {
    /// Request the high detail needed to preserve small PDF text.
    High,
}

/// One content block returned by a tool.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ToolContent {
    /// UTF-8 text for the model.
    Text(String),
    /// Base64 image data and MIME type; a missing detail uses the host default.
    Image {
        /// Standard Base64 data without a data-URL prefix.
        data: String,
        /// IANA MIME type corresponding to the magic bytes.
        mime_type: String,
        /// PDF page images request high detail; ordinary images defer to the host.
        detail: Option<ImageDetail>,
    },
}

/// Observable tool response; errors remain MCP content and are marked by is_error.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolResponse {
    /// Programmatic results are mutually exclusive with presentation blocks.
    pub data: Option<serde_json::Value>,
    /// Text or image blocks in model-consumption order.
    pub content: Vec<ToolContent>,
    /// When true, the MCP layer must return `isError: true`.
    pub is_error: bool,
}

impl ToolResponse {
    pub(crate) fn data(value: serde_json::Value) -> Self {
        Self {
            data: Some(value),
            content: Vec::new(),
            is_error: false,
        }
    }

    /// Returns one successful text block.
    pub fn text(text: impl Into<String>) -> Self {
        Self {
            content: vec![ToolContent::Text(text.into())],
            data: None,
            is_error: false,
        }
    }

    /// Returns one text block with an explicit MCP error marker.
    pub fn error(message: impl Into<String>) -> Self {
        Self {
            content: vec![ToolContent::Text(message.into())],
            data: None,
            is_error: true,
        }
    }
}
