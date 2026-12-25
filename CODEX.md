# FastCtx for Codex

For the experimental Code Mode globals and isolated comparison runner, see
[PTC bindings](codex/ptc/README.md). They use the file server with a separate
host prelude. The configuration below describes ordinary MCP use.

Use the Codex profile's default structured response for computation and
`readable: true` for display. The same
tools support both formats, including on Code Mode-only models. No Codex patch
or second MCP server is required.

## Run from source

Build the `codex` branch with `cargo build --locked --release`. Cargo uses its
normal proxy configuration. The bundled PDFium downloader also reads the
environment proxy and verifies the pinned archive digest.
Use `--no-default-features` for a build without PDF support. PDFium loads on
the first PDF request. Default PDF mode extracts text, while `pdf_mode: "image"`
renders pages as PNGs for visual inspection. It does no OCR.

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
omit_tools_from = ["deferred"]
env = { FASTCTX_LAZY_SHARED = "1", FASTCTX_STRUCTURED = "1" }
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

### Startup and upgrades

This branch's `apply` enables lazy sharing and structured results, removes the FastCtx direct-only
entry and updates the managed block in AGENTS.md. Manual configuration avoids
changes to shared output limits and AGENTS.md. In a manual profile, **replace**
the previous `FASTCTX_STANDALONE` setting. Leaving it set to `1` explicitly
requests per-process isolation. Use source builds to update this branch.

With lazy sharing, the stdio proxy handles discovery locally, including a
`server/discover` probe before `initialize`. The first tool call attaches to the
shared engine. This keeps temporary tool-list clients from owning the engine
in a Windows job that terminates child processes on close. If the handshake
cannot be safely handed off or the shared runtime is unavailable, the session
can continue locally. Shell commands and writes are never retried on disconnect.

For long-lived jobs across independent Codex processes on Windows, start
`fastctx runtime-host --resident` in a separate terminal **before** the first
tool call, under the same user with the same build. Keep it running. Starting
a second host does not take ownership of an existing one. Otherwise Windows
may terminate the engine when the MCP client that launched it exits, even if
the engine has other users. Affected in-flight requests can fail.

Apply defaults to `omit_tools_from = ["deferred"]` for the FastCtx server,
so a supporting Codex host can present its definitions on the first turn.
This includes the shell tools when enabled. Apply preserves explicit settings
including `omit_tools_from = []` for Codex's default loading behavior.
See the [Codex configuration reference](https://developers.openai.com/codex/config-reference/).
Omitting `code_mode` removes script access.

When a tool is deferred, inspect just its definition in Code Mode.

```js
text(ALL_TOOLS.find(t => t.name === "mcp__fastctx__grep")?.description)
```

## Code Mode examples

Choose the execution environment that already has the inputs and operations.
Code Mode can combine typed results from several tools, for example by ranking
search hits and fetching the most relevant lines. A process in the project
can import its parser, transform a tree of files, and check the results in
one run. For SSH or WSL diagnostics, run the script at the destination. Both
can branch, loop, and report just the evidence needed for the next decision.
They compose too: a Code Mode call can launch a script and use its result.

Split batch reads into at most 32 text ranges per call. For commands,
check the exit status and print only the output needed for the next step.

```js
const r = await tools.mcp__fastctx__run({ command: "git diff --check" })
if (r.isError) throw Error(r.content[0]?.text)
const { exitCode, stdout, stderr, timedOut, truncated } = r.structuredContent
text({ exitCode, timedOut, truncated })
if (exitCode !== 0 || timedOut) text([stdout.slice(-500), stderr.slice(-500)])
```

For a quick look, pass `readable: true` in a direct call or forward the content
in Code Mode. On hosts without `content()`, print the text blocks with `text()`.

```js
const r = await tools.mcp__fastctx__grep({ pattern: "TODO", output_mode: "content", head_limit: 5, readable: true })
content(r.content)
```

For totals use `output_mode: "summary"`. For per-file analysis this example
finds the largest count, keeping all pages in the script. Helpers are local
to the Code Mode call. Stop iterating as soon as the question is answered.

```js
async function* pages(name, args) {
  let offset = args.offset
  do {
    const r = await tools["mcp__fastctx__" + name]({ ...args, offset })
    if (r.isError || !r.structuredContent) throw Error(r.content[0]?.text ?? "Missing data")
    yield r.structuredContent
    offset = r.structuredContent.nextOffset
  } while (offset != null)
}
let top = null
for await (const page of pages("grep", { pattern: "TODO", type: "rust", output_mode: "count" })) {
  if (page.skipped) throw Error("Incomplete scan")
  for (const row of page.matches) if (!top || row.count > top.count) top = row
}
text(top)
```

### Reuse a search selection

File tools accept absolute paths and paths relative to the session working
directory. Default `grep.matches` and `glob.files` contain absolute path
strings. Pass them as `paths` for a text batch (1–32 files) or as an exact
selection under a replacement root. For detailed rows use `rows.map(r => r.path)`.
Use `files` for individual line ranges.

On hosts with `store` and `load`, save your own helper during the first
operation and retrieve it with `const f = eval(load("f"))` in later cells.

```js
store("f", `async (name, args) => {
  const r = await tools["mcp__fastctx__" + name](args)
  if (r.isError || !r.structuredContent) throw Error(r.content[0]?.text ?? "Missing data")
  return r.structuredContent
}`)
const f = eval(load("f"))
const hits = await f("grep", { pattern: "oldClient", path: "src" })
if (hits.nextOffset != null || hits.skipped) throw Error("Incomplete search")
const paths = hits.matches
if (paths.length) {
  const preview = await f("replace", {
    path: "src", paths, pattern: "oldClient", replacement: "client", dry_run: true
  })
  text(preview.count)
}
```

The replacement walk still honors ignore rules and the outer glob. An
empty selection or a path outside the candidate set fails before writing.
Use only your own fixed helper source with `eval`. Pass file contents as data.

### Ordered substitutions

For a single change use `pattern` and `replacement` as before. For several
related substitutions, supply `edits` instead. A call accepts 1–32 edits.

```js
const batch = {
  path: "/project",
  glob: ["src/**/*.ts", "!**/*.test.ts"],
  literal: true,
  edits: [
    { pattern: "oldClient.", replacement: "client." },
    { glob: ["src/api/**"], pattern: "client.fetch(", replacement: "client.get(" }
  ],
  max_replacements: 50
}
const r = await tools.mcp__fastctx__replace({ ...batch, dry_run: true })
if (r.isError) throw Error(r.content[0]?.text)
const { editCounts, failed, skipped, unreachable } = r.structuredContent
text({ editCounts, failed, skipped, unreachable })
```

Each edit sees the preceding edits' results. Its optional `glob` narrows
the outer filter. It can override `literal`, `case_insensitive` and `dot_all`.
The total cap counts every match across files and steps, including text
matched again later. Text previews label steps from 1 and show the line
at that step. Structured `editCounts` follows the input order.

Apply the same batch with `dry_run: false` after reviewing it. This re-plans
against current files. Each file is checked against its original snapshot
and committed at most once. A concurrent change can fail one file while
others succeed. Check the failure list before deciding what to retry.

## Result contract

With `FASTCTX_STRUCTURED=1`, successful text operations return `structuredContent`
and an empty `content` array by default. Request `readable: true` to get text.
Hex, images and PDFs keep their normal content blocks. Errors retain MCP text
and `isError`. Direct calls may put JSON into model context. Code Mode keeps
intermediate objects local unless you print them.

Without this setting, MCP tools default to display output and advertise
`data: true` for structured results. The server still accepts the legacy
`data` flag in the Codex profile. Never pass both flags in one request.

| Tool | Structured result |
| --- | --- |
| glob | `files` contains absolute paths or `{path,bytes,modified}` for details |
| grep | `matches` contains paths, per-file `{path,count}` or `{path,line,text}` with requested context. Summary returns `{count,files,skipped}` |
| inspect_local_file | Decoded text with line endings, `offset`, `totalLines`, `encoding`, `path`. Batch `files` keeps order and per-file errors. Use direct calls for hex, images and PDFs |
| replace | `dryRun`, `count`, `fileCount`, `files`, `failed`, `failures`, `skipped`, `unreachable`, `truncated`, plus `editCounts` for batches. Inspect failures even on success |
| run | Separate `stdout` and `stderr` strings, `exitCode`, `durationMs`, `timedOut`, `truncated`, plus per-stream flags such as `stdoutTruncated` and `stderrLossy` |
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

For structured `run`, use `stdout` in place of the earlier merged `output`
field. Both streams retain their own line endings and are drained concurrently,
with a 1 MiB prefix limit per stream before and after decoding. Check the exit
code, timeout and stream flags before parsing. Human-readable foreground output
and background job logs still merge the streams.
