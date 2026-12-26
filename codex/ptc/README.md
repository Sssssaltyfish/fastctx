# Code Mode file operations

This directory contains the experimental top-level bindings and a Windows test runner.
The ordinary FastCtx installation is unchanged until a client opts into the bridge.
The runner uses the standard Code Mode host bundled with the Windows app and
an explicit MXC profile for the built-in shell. FastCtx is a separate MCP process.

## Using the bindings

The compact model-facing declaration lives in [short.md](short.md). Examples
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
* The four file `_text` functions use FastCtx's own readable path. The `FASTCTX_PTC=1` opt-in shortens workspace paths and omits redundant successful completion notes for inspection. Truncation, errors and skip reports remain visible. The `fastshell`, `batchread` and `overview` presets use FastCtx Bash. Other command helpers use the built-in `tools.exec_command` with the host's timeout and output semantics. Continue a live session with `tools.write_stdin`.

## Batch changes and optional jq

For the extended bindings, pass the same variant to `prelude(cwd, variant)` in
[proxy.mjs](proxy.mjs) and `guideFor(variant)` in [bench/wire.mjs](bench/wire.mjs).
The latter builds the model instructions from [globals.md](globals.md) and
[changes.md](changes.md). The original `full` preset remains available for replay.

* `rules` adds compact mutation reports and exact total `expect` to the four file
  helpers and command helpers. In this preset and its derivatives, `literal:true`
  applies to the pattern and replacement. Regex rules still expand captures.
  The legacy MCP interface retains its pattern-only literal flag unless the
  caller also sets `literal_replacement:true`.
* `write` adds one batch of independent file updates and creations.
* `edit` tests a synchronous transform over snapshot rows in place of `write`.
  The callback runs in Code Mode and returns a string or undefined. Only changed
  rows are submitted. Both presets use the same Rust implementation.
* `jq` adds a read-only JSON query helper to `write`. This optional Windows
  adapter needs Node and jq 1.8.2 on the sandbox PATH and a PowerShell shell.

```js
const rows = await read("config/*.json")
for (const row of rows) {
  const obj = JSON.parse(row.text)
  if (obj.enabled) row.text = JSON.stringify({...obj, version: 2}, null, 2) + "\n"
}
text(await write(rows))
text(await write({path:"new.json", text:"[]\n"}))
text(await replace("src", "oldName", "newName", {literal:true, expect:3}))
```

Whole-file reads carry a revision of the original bytes. Keep it when updating.
Partial reads and search windows cannot be submitted as updates. Without a
revision the backend creates a UTF-8 file exclusively in an existing directory.
Keep existing encodings detectable when editing. The backend validates the
batch before writing and checks each target again at commit. Each file is
atomic. A failure during commit can leave earlier changes in place. Inspect
`failed`, `failures` and `truncated` in the result. A full-file batch uses one
structured MCP replace call with `path:"."` and `changes`, under the usual
mutation approval policy.

```js
const [totals] = await jq("add | group_by(.region) | map({region:.[0].region, count:length})",
  "exports/*.json", {slurp:true})
text(totals)
```

The returned array holds one parsed JS value per jq output. Empty output yields
`[]`, JSON null yields `[null]`, and a single array yields `[[...]]`. Unmatched
patterns yield no output. Literal paths and simple wildcards are expanded in
argument order. Overlapping patterns can repeat files. Numbers use JS precision.
The adapter starts one jq process per query through the built-in command tool.
The command, including expanded paths, must fit 30,000 characters. Truncated
output is rejected. Aggregate large inputs in jq before returning values to JS.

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

### Selective batch and jq comparison

With the new binary in `PTC_FASTCTX`, run in a fresh output directory. The
two blocks reverse the order of variants within each comparison. The study
checks exact final usage against terminal SSE events and reports separate
reviewer cost where available. The pricing assumptions for GPT-6 Luna are
USD 0.10/0.125/0.01/0.50 per million in the same order as above.

```powershell
node "$bench/verify-jq.mjs"
$env:PTC_STUDY = '4'
$env:PTC_JOBS = '3'
node "$bench/batch.mjs" a1 audit-jq audit-write audit-none
node "$bench/batch.mjs" a1 routes-write routes-edit routes-jq ledger-rules ledger-write trace-write
node "$bench/batch.mjs" a2 audit-none audit-write audit-jq routes-jq routes-edit routes-write trace-write ledger-write ledger-rules
node "$bench/stats.mjs" --study4
```

### Baselines, JSON size and search naming

For study 5, place the stock FastCtx 0.2.6 instruction block in
`upstream.AGENTS.md` in the output directory. The upstream arm uses the local
`.fastctx/bin/fastctx.exe` and four direct MCP tools. Set `OLD_FASTCTX` to the
original structured build used with the initial prelude. The pre arm uses
[the original globals](bench/pre.js), [short instructions](bench/pre.md)
and its original deferred header. The jq arm is the complete current surface.
The rg arm renames only grep and grep_text in that surface.

```powershell
$env:PTC_STUDY = '5'
$env:PTC_JOBS = '3'
$jobs = foreach ($suite in 'audit','ledger','routes','trace','large','search') {
  foreach ($arm in 'none','upstream','pre','jq') { "$suite-$arm" }
}
$jobs += 'large-write','trace-rg','search-rg'
node "$bench/batch.mjs" b1 @jobs
[array]::Reverse($jobs)
node "$bench/batch.mjs" b2 @jobs
node "$bench/stats.mjs" --study5
```

Jobs may be scheduled in smaller batches. For interrupted sessions use a
new label ending in the original repeat number. Completed pairs are checked
by task and repeat. A local timing probe for the actual Code Mode host uses
fixed read-only calls without requesting model completions. It runs two
independent 900 ms delays in serial, parallel, parallel, serial order.

```powershell
node "$bench/session.mjs" --live --timing --case=jq --suite=trace
```

### Wording, compact declarations and shell selection

The `neutral` arm changes only two sentences in `jq`. The `short` arm advertises
a smaller subset of the same bindings using compact TypeScript. The `named`
follow-up adds one sentence about availability in exec. Existing backend options
remain available to previous clients. Use matching guide and prelude variants.

The experimental `bash` arm changes the shell label and routes both command
helpers through Git for Windows at `C:/Program Files/Git/bin/bash.exe`. Raw
`tools.exec_command` and the jq adapter keep their original PowerShell path.
All commands still go through the built-in command tool. Some MXC environments
deny initialization of the MSYS shared directory. The local probe records
the native Git control, both helpers and direct Bash launch in calls.jsonl.
Check those outputs before interpreting model results. A successful task may
have used the native command tool after Bash failed.

```powershell
$env:PTC_STUDY = '6'
$env:PTC_JOBS = '3'
node "$bench/session.mjs" --live --shell-probe --case=bash --suite=trace
node "$bench/batch.mjs" x1 audit-jq audit-neutral trace-neutral trace-jq ledger-jq ledger-neutral
node "$bench/batch.mjs" x1 ledger-bash ledger-short trace-short trace-bash audit-bash audit-short
node "$bench/batch.mjs" x1 audit-named trace-named
node "$bench/stats.mjs" --study6
```

### Compact declarations and FastCtx Bash

Study 7 uses three presets. The `named` control retains explicit signatures.
`compact` uses [compact.md](compact.md) with one shared explanation for five
`_text` names, inline options and the original PowerShell binding. `fastshell`
changes just the command contract and implementation in that preset.
Use `guideFor("fastshell")` to render the complete declaration.

Start FastCtx with `serve --enable-shell`, `FASTCTX_STRUCTURED=1` and
`FASTCTX_PTC=1`. Include only `run` alongside the four file tools in the
deferred allowlist. The bridge captures these five bindings before hiding
their original names. Keep the usual tool approval policy for `run`.
The benchmark sets `FASTCTX_BASH` to Git for Windows and allows up to 300 s
for the MCP response. Raw `tools.exec_command` and the jq adapter are unchanged.

```js
const {stdout,stderr,exitCode,timedOut,truncated}=await run("git diff --stat")
text({exitCode,stdout,stderr,timedOut,truncated})
await run_text("set -o pipefail; node --test | tail -12",{cwd:".",timeoutMs:60000})
```

Both functions run noninteractive foreground Bash without login or rc files.
The default timeout is 120 s and the maximum is 240 s. Timeout terminates the
process tree. There is no live session ID. `run_text` prints merged, budgeted
output and exit status. `run` returns separate streams (up to 1 MiB each).
Both accept absolute and session-relative directories and an optional encoding.

```powershell
$env:FASTCTX_BASH = 'C:/Program Files/Git/bin/bash.exe'
node "$bench/verify.mjs" --fastshell
$env:PTC_STUDY = '7'
$env:PTC_JOBS = '3'
node "$bench/batch.mjs" a1 trace-fastshell trace-compact trace-named
node "$bench/batch.mjs" a1 ledger-compact ledger-named ledger-fastshell audit-named audit-fastshell audit-compact
node "$bench/stats.mjs" --study7
```

### Study 8 · isolated projects and longer tasks

Study 8 supplies the guide through the isolated thread's developer instructions.
The task directory only contains project files and Git metadata. The runner
stores logs, a copy of the guide, the CLI profile and hidden checks outside
the checkout. It checks the actual developer message before forwarding a
request and compares the initial Git tree IDs for every arm of each task.
The earlier studies retain their original repository instructions for replay.

Include both controls in every new comparison. `none` has no FastCtx server,
guide or injected globals. `pre` uses the original four bindings, historical
guide, deferred header and `OLD_FASTCTX` binary. Both use the same native
Code Mode host as the other arms. `fastshell` is the study 7 configuration.
`batchread` only changes the read description. One JS call can select a batch
of files. The structured helper fetches additional pages as needed.

The audit fixture is a one-turn aggregation. Ledger has two turns. Parcel
extends the two routes tasks with a third request for effective-dated pricing
across quoting, preview and dispatch. Each turn retains the previous changes
and its checks include earlier behavior. Run from the experiment output
directory with the same binary and provider settings as studies 5 and 7.

```powershell
$env:PTC_STUDY = '8'
$env:PTC_JOBS = '3'
node "$bench/batch.mjs" d1 ledger-none ledger-pre ledger-batchread ledger-fastshell audit-pre audit-none audit-fastshell audit-batchread
node "$bench/batch.mjs" d1 parcel-fastshell parcel-batchread parcel-none parcel-pre
node "$bench/stats.mjs" --study8
```

Stats requires all four arms for all three tasks. Use `--progress` for
partial runs. The trial directory names are random and omit the variant.
The results CSV maps each session to its directory and includes the initial
tree ID, requests per turn and the number of multi-file read operations.

### Study 9 · project overview and command output

Use `guideFor("overview")` with the matching prelude. This preset adds a
readable overview and a per-call output budget to the study 8 batch bindings.

```js
await tree_text()
await tree_text("src")
await run_text("node --test")
await run_text("git diff --stat",{maxTokens:500})
```

* The tree uses at most 512 tokens. It summarizes counts and names under the
  requested directory with project ignores, preferring instructions, readmes,
  manifests and lockfiles. Counts with a plus sign are lower bounds. The walk
  stops at 20,000 entries, 2,000 directories or about two seconds. Git status
  covers this subtree, skips submodules and reports unavailable or failed Git
  separately. Use glob for exhaustive path selection.
* In this build the PTC readable foreground shell defaults to 256 tokens on
  success and 1,024 on failure or timeout. A safe integer `maxTokens` of at
  least 16 overrides the default within the configured server limit. Adjacent
  identical lines and known same-direction Git newline warnings collapse
  before fitting the head and tail. Structured `run` retains both original
  streams within the existing capture limits.

The comparison uses the same isolated project setup as study 8. Set
`OLD_FASTCTX` as for study 8, `PTC_FASTCTX` to the earlier study 8 build
(source at 6cf3c7f), and `PTC9_FASTCTX` to the current build. Keep separate
binaries so the old control retains its original shell output policy.

```powershell
$env:FASTCTX_BASH = 'C:/Program Files/Git/bin/bash.exe'
$env:PTC_STUDY = '9'
$env:PTC_JOBS = '3'
node "$bench/verify.mjs" --overview
foreach ($arm in 'none','pre','batchread','overview') {
  node "$bench/batch.mjs" s1 "parcel-$arm" "cohort-$arm" "clearing-$arm"
}
node "$bench/stats.mjs" --study9
```

All four arms see the same three-turn parcel task and two original, synthetic
two-turn data tasks. [Cohort](bench/cohort.mjs) uses a five-table SQLite
payments snapshot, evolving refunds, market standardization and a confidence
interval. Hidden checks rerun the SQL on changed data. [Clearing](bench/clearing.mjs)
combines MT940 extracts, namespaced XML and an HTML rate table. An independent
local [stdio MCP server](bench/bulletins.mjs) exposes search and fetch on a
fixed bulletin archive only for this task, including for `none`. No live
search provider is required. Stats checks bulletin use alongside the artifacts
and counts FastCtx calls separately from bulletin calls. The output directory
holds the raw logs and CSV files outside the checkout.

### Study 10 · six-arm ablation with the standard Codex CLI

Study 10 uses the ordinary `codex.exe` under `~/.cargo/bin`, signed in with
ChatGPT, and GPT-6.3 Astra at medium effort. Each session gets a fresh checkout
and CODEX_HOME. A temporary file symlink points to the CLI's existing auth.json
and is unlinked when the runner exits. This requires Windows file symlink
support. The study uses the native provider directly and leaves the user's
configuration alone. Its isolation checks cover the recorded guide, injected
globals, MCP catalog and actual calls. The runner does not intercept the
provider's prompt, so a CLI-generated deferred server description may remain.

| Arm | FastCtx globals |
| --- | --- |
| none | No FastCtx server or injected globals |
| pre | Historical four bindings and instructions |
| run | Structured Git Bash only |
| shell | run, run_text |
| io | shell plus read, read_text, write |
| complete | io plus glob, grep, replace, their text forms, jq and tree_text |

The last four arms share one binary and the same backend permissions. The
bridge excludes the underlying FastCtx tools from Code Mode discovery and
installs only the functions in that arm. Native tools remain available. All
three study 9 tasks and their checks are shared across arms.

All study 10 text helpers accept `maxTokens` in options, a safe integer of at
least 16. For tree use `tree_text(".",{maxTokens:200})`. The cap affects the
display only, including the report of a committed replacement. A file
selection with an explicit budget advances one line per range per round,
then groups the visible rows by path. A line too long for a fresh page is
marked with its number and skipped, allowing the other files to advance.
Read that line separately with a higher budget or use structured read.
Repeat the original arguments and copy the returned cursor verbatim.
`{index,round}` is relative to the selected ranges. Sequential reads without
an explicit budget retain the old cursor. Both resolve paths on each page.
An ordinary structured range starting on line 1 and reaching EOF can be
written back with its snapshot revision even when an explicit limit was
given. Partial ranges and search windows remain read-only.

Use Node 26, the existing `CODE_MODE_HOST` and `OLD_FASTCTX` settings, and
point `PTC10_FASTCTX` at the current build. Run from a fresh output directory.

```powershell
$env:FASTCTX_BASH = 'C:/Program Files/Git/bin/bash.exe'
$env:PTC_STUDY = '10'
$env:PTC_JOBS = '3'
node "$bench/verify.mjs" --study10
$jobs = foreach ($arm in 'none','pre','run','shell','io','complete') {
  foreach ($task in 'parcel','cohort','clearing') { "$task-$arm" }
}
node "$bench/batch.mjs" s1 @jobs
node "$bench/stats.mjs" --study10
```

Use `--progress` while running. Retry infrastructure interruptions under
`s1r1` with just the affected jobs. Use `s2` for another complete block.
The paired analysis rejects duplicate completions and missing cells.
The USD column applies the earlier per-million rates to main-thread usage
for comparison. Auxiliary usage and billed totals are unavailable through
this path. Requests count usage updates. Source-level wrapper and inline
Node counts are heuristics, while shell and MCP counts use completion events.

### Study 11 · short I/O declarations and deferred tools

The study 10 CLI, login, sandbox and backend setup also apply here. Each job gets
an independent checkout and one user turn. Native tools are available in every arm.

| Arm | Globals and discovery |
| --- | --- |
| none, pre, complete | Unchanged study 10 controls |
| lean | Short declarations for run, run_text, read, read_text, write |
| tree | lean plus tree_text |
| search | tree plus grep, grep_text and reading hits |
| deferred | lean plus one discovery hint. ALL_TOOLS lists the eight remaining helpers under tools |

The three [SWE-bench Pro public](https://huggingface.co/datasets/ScaleAI/SWE-bench_Pro)
instances are from Navidrome. Search for the following instance suffixes in the
default test split. The fixture pins hashes of the prompt fields and both patches,
and fetches the source archive for the corresponding base commit.

| Job | Instance suffix | Hidden suite |
| --- | --- | --- |
| cache | 29bc17acd71596ae92131aca728716baf5af9906 | utils/cache TestCache |
| singleton | d613b1930688422122796b43acb3caf2538c8fd1 | utils/singleton TestSingleton |
| criteria | dfa453cc4ab772928686838dc73d0130740f054e | model/criteria TestCriteria |

The prompt concatenates the verbatim problem statement, requirements and
interface with section headings. The runner replays production changes in a
fresh checkout, omits candidate Go tests, applies the dataset test patch and
runs the named suite on Windows. All three pass_to_pass lists are empty.
The controls run the same tests against the original and reference changes.
Inspect failing controls for the expected missing symbols. This local check
covers only those packages. Inspect downstream migrations separately.

Use Go 1.26, Git for Windows, tar.exe, curl.exe and rg on PATH. Set absolute
paths for $repo and the study 10 variables above. Run in a fresh output folder.

```powershell
$bench = "$repo/codex/ptc/bench"
$env:PTC_STUDY = '11'
$env:PTC_JOBS = '3'
$env:GOFLAGS = '-p=6'
$env:GOMODCACHE = [IO.Path]::GetFullPath('go11/modules')
$env:GOCACHE = [IO.Path]::GetFullPath('go11/build')
cargo build --manifest-path "$repo/Cargo.toml" --locked --no-default-features --example ptc_counter
$env:PTC_COUNTER = "$repo/target/debug/examples/ptc_counter.exe"
node "$bench/verify11.mjs"
node "$bench/pro11.mjs" singleton cache criteria
node "$bench/replay11.mjs"
$arms = 'none','lean','tree','pre','search','deferred','complete'
$jobs = foreach ($i in 0..6) {
  "singleton-$($arms[$i])"
  "cache-$($arms[($i+2)%7])"
  "criteria-$($arms[($i+4)%7])"
}
node "$bench/batch.mjs" s1 @jobs
node "$bench/stats11.mjs" --suites=singleton,cache,criteria
```

Use the same retry labels as study 10. The progress flag checks finished
trials without publishing a partial aggregate. Keep instance downloads,
checkouts, credentials, model logs and result tables out of the source tree.
Every candidate starts without the test patch. Only the grading step reads
candidate edits back into a clean copy. The fixed replay compares identical
search hits and counts source and display tokens separately.

The counter checks o200k_base counts against two independent implementations.
Each generated call is tokenized separately before prelude injection. jsTokens
covers exec cells. toolSourceTokens includes arguments to other recorded calls.
These are diagnostic subsets of generated text. Never add them to usage.
editCellTokens uses a source heuristic and includes the entire mixed cell.
cacheDenied tracks visible Go build cache access errors in captured outputs.
callerSites and migrated track old and new call patterns in reference caller
files. They measure implementation scope separately from hidden test results.
The native sandbox can restrict writes to the external Go cache, and the MCP
process can use a separate Go environment. Keep these retries in the totals.

### Study 12 · structured grep and per-request accounting

Use the standard study 11 login and binaries. The `io` and `lean` arms
expose the same five functions. Their guide wording, argument types and
declaration order differ. The `hits` arm adds a single global to lean,
`grep(pattern,{path,glob})`, with Hit and Hit[] inputs to read/read_text.
Its public surface excludes grep_text and the deferred helpers. The
`deferred` arm is unchanged. The remaining controls are none and pre.

For a new run, prepare the three Pro instances as in study 11, then use
the following in a new results directory. Each block includes three
multi-turn tasks and three Go tasks. Alternate task and arm order to
reduce bias from machine load.

```powershell
$env:PTC_STUDY = '12'
$arms = 'none','io','hits','pre','lean','deferred'
node "$bench/verify11.mjs"
node "$bench/replay11.mjs" --hits
$jobs = foreach ($i in 0..5) {
  "parcel-$($arms[$i])"
  "cohort-$($arms[($i+2)%6])"
  "clearing-$($arms[($i+4)%6])"
}
$goJobs = foreach ($i in 0..5) {
  "singleton-$($arms[$i])"
  "cache-$($arms[($i+2)%6])"
  "criteria-$($arms[($i+4)%6])"
}
node "$bench/batch.mjs" s1 @jobs @goJobs
node "$bench/stats12.mjs" --fresh
```

The original extension reused the existing study 11 Navidrome runs for
none, pre, lean and deferred. Only the following six Go sessions needed
to be added to the 18 new multi-turn sessions. Use the default analysis
in a folder containing the completed study 10 and 11 logs and checkouts.

```powershell
node "$bench/batch.mjs" s1 @jobs singleton-hits cache-io criteria-hits cache-hits singleton-io criteria-io
node "$bench/stats12.mjs"
```

Use `--history` for a separate historical report before the extension.
Each mode checks one completion per selected task and arm in block s1,
including s1rN retries. The result files include a Markdown report,
steps, sessions, actions, summary and interruptions CSVs and an aggregate
JSON file. Compare the repeated study 10 and 12 tasks independently of
the paired total. A single run per cell cannot estimate a stable ranking.

Usage includes the CLI's main thread. Each turn must have one usage update
per recorded function call and a final answer. The script checks ordering,
totals, experiment guides, repository trees and return byte lengths. Step
categories describe the newly generated action, so a tool result will
normally enter the *following* request. Mixed cells are classified by
source heuristics. Empty waits must return only pending status with no
payload or completed process. The price of a wait is the entire request
that produced the poll. Dropping a wait can change later requests.

Tokenize the full captured return text, including status headers, once
per call with o200k_base. Its hypothetical first-input price and the
source's output price overlap main usage. They are diagnostic and must
never be added to the total. Reuse the same rates and cache accounting
for every comparison.
The rates from study 10 serve only to normalize usage for comparison.

### Study 13 · wait decisions and remaining time

This is an offline analysis of the original study 10–12 block. Run
`node "$bench/stats12.mjs"` in that results directory first, then
`node "$bench/stats13.mjs"`. It joins the step ledger to raw calls,
returns and host events. It never runs a recorded command. The output
includes per-wait, mixed-call candidate, command and summary CSVs, plus
`ptc13-analysis.json`. Mixed calls are excluded from the wait denominator.
A wait that hands off a new process handle has changed state even if
stdout is empty. Adjacent JSON results from a batch count as unchanged
only when every member is still running with empty output.

For an audited breakdown, run `node "$bench/stats13.mjs" --template`
once and fill a copy of `ptc13-template.tsv` named `ptc13-review.tsv`.
Keep the IDs and hashes. Review the surrounding calls and outstanding
operations, then give every row a class and a short evidence note.

* R covers a non-pending, informative return within 500 ms.
* W identifies independent work that appears later in the same turn.
  Enter that step number in `laterStep`. Count only the independent
  part, respecting writes, outstanding approvals and test snapshots.
* D means the next useful action appears to depend on the result.
* U leaves ambiguous dependencies unresolved.

Leave `laterStep` blank outside W. Re-run the script to validate the
review and deduplicate W by session, turn and proposed later step.
The next recorded action and a reviewer's counterfactual are separate.
Keep raw traces, labels and reports in the local results directory.

The replay trains on study 11 native command events containing `go test`
and evaluates on study 12. Durations can include approval, failure and
other commands. At each elapsed time only longer events contribute to
the residual quantiles. Starting at ten seconds, race each synthetic
timer against the recorded end, ignoring model time and intermediate
output. Timer counts do not measure stall detection, task speedups or
token savings.

### Study 14 · deliver completed Code Mode cells on the next result

The opt-in observer in [observation.mjs](./observation.mjs) speaks
`codex.code_mode.v1` between the CLI and the stock Code Mode host. Each
benchmark session has its own proxy, workspace, login link and developer
instructions. The trial uses the ordinary Codex CLI with ChatGPT login,
`workspace-write` and `approvalPolicy=never`, including an explicit check
of the effective thread policy. Only the trial FastCtx server is configured
for non-interactive run and replace. The runner rejects unexpected approval
requests. This does not change the desktop configuration.

| Arm | Surface |
| --- | --- |
| none, pre | No FastCtx, or the original four direct bindings |
| lean | Same five globals as study 11 |
| collect | Lean plus automatic cell delivery and a native process readiness snapshot |
| progress | Collect with changes in the pending subcall or completed count |
| eta | Progress plus a coarse range when timing history is sufficiently consistent |
| parallel | Collect with MCP parallel calls enabled for this dedicated test server |

Pass `{mode:'collect'|'progress'|'eta',samples?}` as the last argument of
`proxy(host,env,cwd,log,source,options)`. Feed the returned bridge's
`command(processId,done)` from the owning thread's commandExecution events.
The optional helper `tools.ready(session_id)` reads the latest recorded
exit state at **cell start** without consuming output. It returns true,
false or null for an unknown ID. Native process IDs and Code Mode cell
IDs have different lifetimes. Use `write_stdin` for native output.

A yielded cell can keep filtering, joining and storing nested results.
The observer only carries what the cell printed and its terminal status.
At the next Execute or Wait response it checks other yielded cells with
no tracked outstanding callback, using a one-millisecond host Wait. It
limits each pass to eight probes in parallel and waits at most 25 ms for
them. A late probe remains available for a later boundary. An explicit
wait owns its cell. A long wait can return as soon as the result arrives.
There is no extra model request or wakeup after a turn ends.

Side text has a 2 KiB ceiling and must fit a conservative fraction of the
remaining output budget. Large or non-text results stay in a session-local
buffer after host observation. A ready notice directs the model to wait.
A session keeps the last 64 delivery receipts for late duplicate waits.
The bridge is experimental. Transport loss can still lose buffered results,
and a native command launched inside a cell can outlive the cell itself.

For ETA, use successful timings for an exact command and execution scope.
The last eight observations must include at least five samples, all at
least five seconds, with a max/min ratio no higher than 1.75. At least
three must still be in flight at the current elapsed time. Failures clear
history. A rounded, padded range describes recent observations, not a
deadline. There is no automatic retry or process termination on expiry.
The `flows` task alone imports pre-measured timings from its own collector.

#### Fixtures and evaluation

- [Terminal-Bench 2.0, schemelike-metacircular-eval](https://github.com/harbor-framework/terminal-bench-2/tree/2fd12b88aafdd04a52c298e3940bcb189f9766d6/schemelike-metacircular-eval)
  uses the upstream instructions plus a Windows Python naming note. The
  runner calls the original verifier function with Windows paths, 32
  public and 31 hidden programs and five additional self-interpretations.
- [SWE-rebench, tobymao__sqlglot-4987](https://huggingface.co/datasets/nebius/SWE-rebench/viewer/default/filtered?row=6003)
  uses the supplied issue plus local test instructions. Run 48 original
  target and regression tests via unittest in an independent checkout.
  The local environment uses Python 3.13 and Windows. Neither fixture
  reproduces the official container or leaderboard setting.
- `flows` is a controlled overlapping-work exercise with a fixed-delay
  receipt producer. It asks for a one-second yield and a separate code
  change. Calibrate five runs before evaluating ETA. `overlap` runs two
  independent jobs in distinct cells and checks their actual timestamps.
  The parallel option is server-wide. The warmed probe uses a structured long command and a short display command after a separate warmup. Keep dependent edits sequenced.

Use the study 10 binary paths and counter. The Python fixture expects
the shared embedded Python installation named in task14b.mjs. From the
study output folder, with `$bench` set to this directory's bench folder,
run the following. Keep the archives, results and model traces outside Git.

```powershell
$env:PTC_STUDY = '14'
$env:PTC14_PYTHON = (Resolve-Path '../tools/runtimes/python-3.13.15-embed-amd64/python.exe').Path
node "$bench/task14b.mjs" prepare
node "$bench/verify14.mjs"
node "$bench/eta14.mjs" --archive --go
node "$bench/flows14.mjs"
$arms = 'none','pre','lean','collect','progress','eta'
$env:PTC14_LIMITS = '0'
$jobs = foreach ($task in 'scheme','sqlglot','flows') { foreach ($arm in $arms) { "$task-$arm" } }
node "$bench/batch.mjs" s1 @jobs
$env:PTC14_LIMITS = '1'
$flow = foreach ($arm in $arms) { "flows-$arm" }
node "$bench/batch.mjs" s2 @flow
node "$bench/stats14.mjs" '--batch=s1,s2'
node "$bench/batch.mjs" s3 overlap-none overlap-pre overlap-lean overlap-collect overlap-parallel
$env:PTC14_WARM = '1'
node "$bench/batch.mjs" s4 overlap-collect overlap-parallel overlap-lean overlap-pre overlap-none
node "$bench/stats14.mjs" '--batch=s3,s4' --report=overlap
```

The legacy s1 declaration omits the timeout bound. The current default
checks 1..240000 before dispatch and states the bound in the guide.
The ETA observer also skips invalid timeouts. This last fix prevents an
early wrong ETA seen in the first s1 trace. The optional offline ETA
archive check requires the study 13 logs. Run `flows14.mjs` only once
per results folder. Use `wake-none` to inspect native command state
changes and `wake-collect` with `PTC14_CHECK_READY=1` to test the
snapshot helper. Keep these guided diagnostics out of primary comparisons.

### Study 15 · completion events and cross-cell results

The `bg` and `adaptive` arms add one binding. The producer cell remains
alive through an injected top-level await. The host keeps its JSON result
in the same session and resolves readers through private gRPC callbacks.
Ordinary commands still use their original dispatch and permissions.

```js
// Cell 1
bg("unit",run("npm test"))
bg("lint",run("npm run lint"))
```

```js
// Cell 2
const first=await Promise.race(["unit","lint"].map(async name=>[name,await bg(name)]))
text([first[0],first[1].exitCode])
```

```js
// Cell 3
const results=await Promise.all([bg("unit"),bg("lint")])
text(results.map(r=>r.exitCode))
```

Use a fresh ASCII name of 1–64 letters, digits, dots, underscores or
hyphens. There are 64 slots per session, 1 MiB per encoded result and
8 MiB total. Register jobs at the top level before the cell finishes.
Let the source reach its end normally. Explicit `exit()` terminates the
isolate and cancels unfinished publications. Use structured results for
data processing. A reader receives the saved value or rejection.
Termination of the producer rejects pending readers.
A losing reader can disappear while the producer keeps running. If both
jobs settled before the race began, arrival at the new reader may differ
from the original finish order. Keep timestamps in the results if needed.
A job expression starts before its registration, so use unique names
even when the underlying operation has side effects.

An unclaimed settlement sends a short readiness message via `notify`.
A reader already waiting receives the value directly. The ordinary
outer `wait` can also end early when a notification arrives or one of up
to eight other yielded cells has a result. The bridge holds one host
observation per peer during that wait. `YieldObservation` releases the
current observation and preserves the running cell. Results still follow
the bounded delivery rules in study 14. Other exec results still use
opportunistic collection. Active model generation is left undisturbed.

`adaptive` coalesces ordinary completions when a single command in the
selected cell is likely to finish soon. Apply the study 14 stability
filter, then require 75% of surviving samples to finish within two
seconds. Wait up to the lesser of two seconds and the longest remaining
sample plus 250 ms, always bounded by the original wait. Explicit
notifications and observed errors bypass the grace period. No ETA text
is added to the model context. The earlier strict experiment requires
even the padded maximum to fit.

The `idle` diagnostic alone keeps a client listening after the first final
answer. A native process exit or an unclaimed bg result triggers one
`turn/start` with `input: []` and `toolOutput.kind: "toolResult"`. It uses
the same loaded thread. Sessions and pending values are in memory. The
regular proxy creates no turns by itself.

Use the study 14 setup and launch from an empty results folder.
`near15.mjs` calibrates five local FastCtx runs once. The parallel switch
sets `supports_parallel_tool_calls` on the benchmark's FastCtx MCP server.
It applies server-wide. Keep dependent edits ordered.

```powershell
$env:PTC_STUDY = '15'
$env:PTC14_LIMITS = '1'
$env:PTC15_PARALLEL = '0'
node "$bench/verify15.mjs"
node "$bench/near15.mjs"
node "$bench/batch.mjs" d1 signal-none signal-pre signal-collect signal-bg signal-adaptive
node "$bench/batch.mjs" e1 relay-none relay-pre relay-lean relay-collect relay-bg relay-adaptive
node "$bench/batch.mjs" j1 join-bg join-adaptive
$env:PTC15_PARALLEL = '1'
node "$bench/batch.mjs" j2 join-bg join-adaptive
node "$bench/batch.mjs" idle idle-none idle-pre idle-bg
$env:PTC15_STRICT_GRACE = '1'
node "$bench/batch.mjs" n1 near-none near-pre near-collect near-bg near-adaptive
$env:PTC15_STRICT_GRACE = '0'
node "$bench/batch.mjs" n2 near-none near-pre near-collect near-bg near-adaptive
node "$bench/batch.mjs" p1 inproc-none inproc-pre inproc-lean inproc-collect inproc-bg inproc-adaptive
node "$bench/stats14.mjs" --batch=d1 --report=signal
node "$bench/stats14.mjs" --batch=e1 --report=relay
node "$bench/stats14.mjs" --batch=p1 --report=inproc
node "$bench/stats14.mjs" '--batch=j1,j2' --report=join
node "$bench/stats14.mjs" '--batch=n1,n2' --report=near
node "$bench/stats14.mjs" --batch=idle --report=idle
node "$bench/stats14.mjs" '--batch=d1,e1,n2,p1' '--variants=none,pre,collect,bg,adaptive' --report=current
```

`signal` compares the sender's timestamp, the first model action on a
notification and the other cell's completion. `relay` allows free choice
of orchestration. `inproc` requires separate tools in Code Mode, and
`join` prescribes cross-cell bg. All three use the same first-receipt
deadline and verify both records, the acknowledgement and real overlap.
`near` places the two completions about one second apart. Keep the
prescribed and free-choice cases separate. The two-turn diagnostic
requires an explicit batch filter. Multiple notification bodies with one
call ID are counted separately, without inventing model requests.

## Study 17 · Learning when to deliver a result

[Results](study17.md) · [Reproduction](bench/reproduce17.md) · [Decision samples](bench/samples17) · [Token ledger](ptc17-usage.md)

This opt-in benchmark compares immediate delivery, estimated completion time,
local classifiers and Luna judgments. It includes randomized delivery and a
separate free-choice workload. The bridge can emit public lifecycle events
to an optional listener. Scheduling models and workflow-specific predicates
live under `bench/`. The top-level bindings and defaults are unchanged.

## Study 16 · Opt-in follow-up turns and completion review

`createWakeHost` in [wake.mjs](./wake.mjs) runs in an app-server
client. Give it the client's normal RPC sender and forward notifications
from the first turn of each loaded thread. The client owns the connection
and keeps the Code Mode session alive between turns.

```js
const wake = createWakeHost({
  start: params => rpc("turn/start", params),
  onError: (error, threadId) => report(error, threadId)
})
// Forward turn/started, turn/completed, item/completed and thread/closed.
onNotification((method, params) => wake.notify(method, params))

// The client opts into follow-up for a specific job. Use a fresh name.
wake.watch(threadId, "bg", "receipt")
// Include these options on the proxy for this thread.
const options = {
  mode: "adaptive",
  onReady: ({name, failed}) => wake.ready(threadId, "bg", name, failed),
  onConsume: ({name}) => wake.consume(threadId, "bg", name)
}
// For a native session, register the session_id returned by exec_command.
// Call consume on collection or cancellation. Exit is observed via item/completed.
wake.watch(threadId, "command", sessionId)
```

A positive acknowledgement from `ready` claims the notification. Other
jobs keep the usual in-turn behavior. The host queues completions while
a turn is active. On successful idle it starts an 80 ms window from the
first eligible completion and sends one `job_complete` tool result with
empty user input. Only status and identifiers cross this boundary.
A reader retrieves the original value through `bg` or `write_stdin`.
A new user turn pauses dispatch. Failure or interruption disarms pending
work. An ambiguous start failure goes to `onError` without automatic
replay. Close the registry with `wake.close(threadId)` or `wake.close()`.
Registration and deduplication are per thread and in memory. A client
sharing a bridge across threads must route callbacks by session.
The benchmark binds one bridge per thread. Only its idle diagnostic opts
into follow-up. Installing the proxy alone does not enable new turns.

The separate optional `review` setting on a bg/adaptive proxy handles an
ordinary peer completion **during an existing Wait**. It can select early
return or a bounded merge. The original deadline and the primary model's
generation remain untouched. The adaptive ETA fast path takes precedence.
The reviewer gets identifiers, an AbortSignal and the last 1,024 JS code
units of publicly printed text. Supply the goal and outstanding dependency
from the host at the decision point. Never use the future completion gap
as an ETA. Each wait can ask at most once. A second event or explicit
notify releases the wait. Invalid output, timeout and rejected decisions
fall back to early return. The target can finish during the review. Late
decisions are ignored. Only the caller can cancel work in its own backend.
The review timeout defaults to 100 ms and the total merge cap to 2 s from
arrival. The opt-in live integration probe uses 8 s and 11 s respectively.

```js
const review = {
  decide: ({session, source, owner, event, signal}) =>
    classify({ ...snapshot(session, source, owner), event }, signal)
    // Return "wake" or "merge", synchronously or via a Promise.
}
```

Study 15 and later runs with the shell-capable server now enable parallel
MCP tools by default. Set `PTC15_PARALLEL=0` for the historical serial
control. Old `pre` bindings and the study 14 schedule keep their defaults.
The client verifies the effective setting and logs start/end times by
item ID in calls.jsonl. Use the task's process timestamps for actual
overlap. See [study16.md](./study16.md) for results and limitations.

Use the study 15 environment and the ordinary signed-in Codex CLI.
The reviewer uses fresh ephemeral threads in an empty project with
workspace-write and approval policy never. Scripts print local results
directories. Keep these outside the repository.

```powershell
$env:PTC_STUDY = '15'
$env:PTC15_PARALLEL = $null
node "$bench/verifyWake16.mjs"
node "$bench/verifyDelivery16.mjs"
node "$bench/verify15.mjs"
node "$bench/batch.mjs" x16 idle-none idle-pre idle-bg join-bg
node "$bench/stats14.mjs" --batch=x16 --report=cross16
node "$bench/replay16.mjs" history pairs single individual action holdout
node "$bench/replay16.mjs" --compact single history pairs
node "$bench/verifyDelivery16.mjs" --luna
# Pass the three printed review directories as separate arguments.
node "$bench/stats16.mjs" $ordinaryDir $compactDir $bridgeDir
```

The first two replay commands run the full prompt and base-instruction
ablations. The last live probe uses only two public fixture messages.
The scoring command also counts field text if PTC_COUNTER is set.
History and holdout include reconstructions described in each row. The
labels, explanations, original trace locations and case identifiers stay
outside the prompt. The synthetic stress pairs deliberately repeat the
same event in two different contexts.
