# Code Mode file operations

This directory contains the experimental top-level bindings and a Windows test runner.
The ordinary FastCtx installation is unchanged until a client opts into the bridge.
The runner uses the standard Code Mode host bundled with the Windows app and
an explicit MXC profile for the built-in shell. FastCtx is a separate MCP process.

## Using the bindings

The complete model-facing declaration lives in [globals.md](globals.md). Examples
below assume a client has installed the prelude for the current working directory.

```js
await read_text(["README.md", "src/{journal,settle}.js", "test/*.js"])
const hits = await grep("handler = ([a-z-]+)", {glob:"routes/*.ini"})
const selected = hits.filter(h => h.groups[0].startsWith("invoice-"))
await read_text(selected, {before:2, after:4})
const {output, exitCode} = await run("git status --short")
text({exitCode, output})
```

* `glob` observes project .gitignore and .ignore files, skips .git and retains other hidden files. Use `{ignore:false}` for an unfiltered walk. An explicit file can be read directly.
* `read` accepts paths, patterns, exact range objects and grep hits, also in one array. An existing file takes priority over pattern characters in its name. Use `{path}` for an unambiguous literal. String exclusions narrow the string selectors. Explicit range objects remain independent. Use at least one inclusion for pattern reads.
* One-based offsets and per-file limits apply to paths and ranges. Use before/after for hits. Overlapping hit windows on one path merge at the position of the earliest input hit. Explicit ranges may repeat.
* Structured reads collect transport pages internally. Single lines and individual search rows must fit the 1 MiB data envelope. A readable selection reports a cursor when it hits the configured FastCtx budget. Repeat the original call with that cursor and the same arguments. The selection is resolved again on every page, so a concurrently changing tree can shift the result.
* In content mode, groups contains capture groups 1 through N in order, with null for an unmatched group. A line reports the first match. Use onlyMatching for each occurrence. Multiline results also carry occurrence-specific captures.
* `replace` takes a file, a directory with an optional glob filter, or an exact list of files rooted in the working directory. Ordered rules, dry run and replacement limits use the existing backend. No callback editor is installed.
* The four file `_text` functions use FastCtx's own readable path. The `FASTCTX_PTC=1` opt-in shortens workspace paths and omits redundant successful completion notes for inspection. Truncation, errors and skip reports remain visible. Command helpers use the built-in `tools.exec_command` with the host's timeout and output semantics. Continue a live session with `tools.write_stdin`.

## Integration

[proxy.mjs](proxy.mjs) forwards HTTP/2 to the native gRPC stdio host. It prepends
[prelude.js](prelude.js) to ExecuteRequest.source (protobuf field 4) and expects a
single uncompressed Execute frame. A client supplies the host executable, environment,
session working directory and a log callback to `proxy(host, env, cwd, log)`. Pass
the returned loopback URL to the client's Code Mode host option. Close the bridge
when the session ends. This prototype assumes a trusted local machine and one
bridge per client.

The prelude captures only the four file bindings and removes their MCP names
from tools and ALL_TOOLS. The isolated runner also suppresses the direct file
namespace and removes the one deferred summary from main model requests. The
bridge alone cannot change the prompt. See [bench/session.mjs](bench/session.mjs)
and [bench/wire.mjs](bench/wire.mjs) for this client-specific integration.
The runner checks visibility and never substitutes a local approval decision.

## Verification and paired experiments

Build the current checkout with `cargo build --locked --no-default-features`.
The comparison uses a separate old binary built from commit 2df9f1b. Use Node
26 and a fresh writable output directory outside the checkout. Set
`PTC_FASTCTX` and `OLD_FASTCTX` to the two absolute executable paths and
`CODE_MODE_HOST` to the host provided by the installed Codex app.

```powershell
$bench = 'C:/path/to/fastctx/codex/ptc/bench'
node "$bench/verify.mjs"
node "$bench/session.mjs" --suite=trace --case=full --live --catalog
```

The first command checks the bindings against a temporary local stdio MCP server.
The second checks the model surface with a local stub that deliberately returns
HTTP 400 after inspection. The Windows runner expects openai-codex in the user's
.cargo/bin, a cpa Responses provider in the user's .codex/openai-codex.config.toml
and CPA_API_KEY in the parent environment. Use a minimal provider file with no
embedded credentials or extra servers. The runner creates a new Git repository,
CODEX_HOME, FastCtx home, and log set for each session. It checks effective MXC
before starting a task. Model trials below use the configured provider and incur
charges. The test project never receives the provider credential.

```powershell
node "$bench/batch.mjs" s1 trace-full trace-old trace-core trace-none trace-text
node "$bench/batch.mjs" s1 ledger-core ledger-full ledger-text ledger-old ledger-none
node "$bench/batch.mjs" s1 routes-text routes-none routes-old routes-full routes-core
node "$bench/batch.mjs" s2 trace-text trace-none trace-core trace-old trace-full
node "$bench/batch.mjs" s2 ledger-none routes-core ledger-old routes-full ledger-text
node "$bench/batch.mjs" s2 ledger-full routes-old ledger-core routes-none routes-text
node "$bench/stats.mjs"
```

Each batch schedules up to two concurrent sessions and refuses to overwrite logs.
Use a new block label when retrying an interrupted cell. Stats lists interrupted
sessions separately, checks usage totals, runs hidden checks and counts completed
cells per task and arm. The price estimate assumes USD 8/10/0.40/40 per million
ordinary input, 30-minute cache writes, cache reads and output tokens. Independent
review model usage is outside the main thread totals.
