# FastCtx for Codex

Use direct calls when you need to see the result. For deterministic work, pass
`data: true` inside Code Mode and reduce the result before calling `text()`.
Both paths use the same MCP tools. This fork requires no Codex host patches.

## Run from source

Build the `codex` branch with `cargo build --locked --release`. Cargo uses its
normal proxy configuration. The bundled PDFium downloader also reads the
environment proxy and verifies the pinned archive digest.

Place the executable somewhere stable. Merge the following into your Codex
config, changing the example path. Keep any existing tool restrictions.
Enable Code Mode on a host that supports it and remove just `mcp__fastctx`
from `features.code_mode.direct_only_tool_namespaces` if present. Check
`excluded_tool_namespaces` too. Start a new session to pick up the change.

```toml
[features.code_mode]
enabled = true

[mcp_servers.fastctx]
command = "C:/Tools/fastctx-codex/fastctx.exe"
args = ["serve", "--enable-shell"]
env = { FASTCTX_STANDALONE = "1" }
tool_timeout_sec = 300

[mcp_servers.fastctx.tools.replace]
approval_mode = "prompt"
[mcp_servers.fastctx.tools.run]
approval_mode = "prompt"
[mcp_servers.fastctx.tools.run_background]
approval_mode = "prompt"
[mcp_servers.fastctx.tools.job_kill]
approval_mode = "prompt"
```

Omit `--enable-shell` and the three shell approval tables for file tools only.
Shell commands run in the MCP process environment, independently of Codex's
built-in shell sandbox. Windows uses Git Bash. Invoke PowerShell like another
interpreter, e.g. `pwsh -NoProfile -Command 'Get-Date -Format o'`.

`FASTCTX_STANDALONE=1` keeps an engine per MCP session so a transient
discovery process can exit without affecting other sessions. This trades
shared search workers for process isolation. Omit it to share the engine.
This branch's `apply` sets standalone mode and removes the direct-only entry.
Manual configuration avoids changes to shared output limits and AGENTS.md.
Use source builds to update this branch.

## Example

For a quick look, call `grep` directly with `pattern` and `output_mode: "content"`.
For an exact aggregate without sending every match to the model, run this in
Code Mode. The helper lives in the calling script.

```js
async function data(tool, args) {
  const r = await tool({ ...args, data: true })
  if (r.isError || !r.structuredContent) throw Error(r.content[0]?.text ?? "Missing data")
  return r.structuredContent
}
let offset = 0, count = 0, files = 0
do {
  const page = await data(tools.mcp__fastctx__grep, {
    pattern: "TODO", type: "rust", output_mode: "count", offset
  })
  if (page.skipped) throw Error("Incomplete scan")
  for (const row of page.matches) count += row.count
  files += page.matches.length
  offset = page.nextOffset
} while (offset != null)
text({ files, count })
```

## Result contract

Direct calls keep the normal text or media response. With `data: true`, success
uses only `structuredContent` with an empty `content` array. Errors retain MCP
text and `isError`. Calling directly with `data: true` can put the JSON into
model context. Code Mode keeps intermediate objects local to the script unless
you print them. Host diagnostics and tool history are separate.

| Tool | Structured result |
| --- | --- |
| glob | `files` contains absolute paths or `{path,bytes,modified}` for details |
| grep | `matches` contains paths, per-file `{path,count}` or `{path,line,text}` with requested context. Summary returns `{count,files,skipped}` |
| inspect_local_file | Decoded text with line endings, `offset`, `totalLines`, `encoding`, `path`. Batch `files` keeps order and per-file errors. Use direct calls for hex, images and PDFs |
| replace | `dryRun`, `count`, `fileCount`, `files`, `failed`, `failures`, `skipped`, `unreachable`, `truncated`. Inspect failures even on success |
| run | Merged, decoded line output, `exitCode`, `durationMs`, `timedOut`, `truncated`. Check exit code before parsing output |
| run_background | `jobId` and `log`. Pass the ID back as `job_id` |
| job_list | `jobs` with command, cwd, startedAt, jobId, status and exitCode |
| job_output | Status, exitCode, numbered lines, omittedRanges, captureFailed, truncated, totalLines and log. Same cursor as text mode. Use `after_seq` to replay |
| job_kill | jobId, status and exitCode, including already ended jobs |

Pass non-null `nextOffset` back as `offset` for glob, paged grep, job_list
and individual text ranges. Text starts at line 1, lists at offset 0.
Data pages target 1 MiB of rows or decoded text before envelope overhead.
Grep accepts up to 10,000 rows per page. Oversized individual lines and
batches need smaller requests. A truncated write report never warrants
repeating the write automatically.
