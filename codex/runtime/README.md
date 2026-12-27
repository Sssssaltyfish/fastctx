# Lean for Codex Code Mode

Build on Windows with `cargo build --release --locked --no-default-features`.
Install the resulting fastctx.exe and this directory's JS modules and lean.md
together in one versioned directory. No npm install or global FastCtx setup.
This build targets text projects. It omits the PDF renderer and background jobs.

The positional helpers keep their first argument. Use
`run("pwd", {workdir: "src", timeout_ms: 5000})` and check `exit_code`
and `timed_out`. Only the printing helpers take `max_output_tokens`.
The API uses one set of plain fields, including after object
spread and JSON serialization. When switching from lean, update scripts
using cwd, timeoutMs, maxTokens or camelCase result fields. Load the new
guide and runtime together.

## Optional Python helper

Build the managed interpreter outside the project. For the tested Windows
x64 CPython 3.15.3 environment, install the packages pinned in
`requirements-windows.txt` into a dedicated venv. Then run
`inspectPython(absoluteExecutable)` from `python.mjs` during installation.
Run this once at the final location before making the environment read-only.
It imports the required libraries, warms their local bytecode caches and
returns a JSON-serializable manifest. Runtime -B reads existing caches
without writing new ones. No shared writable cache is needed.
Pass that verified manifest as the optional `python` argument to
`openBridge` and prepend the returned `pythonGuide` to the developer
instructions. Without a manifest the bridge provides no Python helper.
Missing Python bindings or an invalid manifest disable only this helper
and emit python_unavailable. Omit the Python guide in that case.

`tools.exec_python({code, workdir, yield_time_ms, max_output_tokens})`
uses native exec_command. Read `output`, `exit_code`, and any `session_id`
as usual. Continue reading a running command with tools.write_stdin.
The wrapper requests powershell.exe on Windows and /bin/sh elsewhere.
It pipes UTF-8 source via stdin and runs the interpreter with -I -B -X utf8 -u.
The shell adds a final newline. Omit source encoding declarations or use UTF-8.
Use a project script for interactive input, local imports, or commands
too large for the native shell command line. The installer must enforce read-only
permissions on the environment. The bridge does not change permissions.

## Launch

Launch the packaged host with openBridge({host, env, cwd, onFailure}), verify
with probeBridge(url), then pass --code-mode-host <url> to app-server.
Close the bridge on daemon exit. On failure restart without the bridge,
the FastCtx overrides or the added developer instructions.
The bridge listens on a random IPv4 loopback port for the lifetime of the daemon.
Use it only on a trusted local machine. It is not a network authentication boundary.

The adapter requires the five MCP bindings glob, grep, inspect_local_file,
replace and run. Enable --enable-shell, FASTCTX_PTC=1 and FASTCTX_STRUCTURED=1
for this MCP instance only. Set FASTCTX_BASH to Git Bash. Keep the server
out of direct_only_tool_namespaces, omit it from direct calls, allow parallel
calls and require prompt approval on run and replace. Native exec and patch
remain available. Bash runs under MCP permissions, independently of the native
command sandbox. Pass lean.md as developer instructions when the MCP namespace
is not model-visible. Do not install the standard global AGENTS.md block.

The host probe covers independent sessions, complete/absent/partial tool sets
and native tool preservation. After upgrades, check real model visibility,
separate workspaces, approval events, native-only sessions and rollback.
The proxy depends on the v1 gRPC Execute source field and an uncompressed frame.
