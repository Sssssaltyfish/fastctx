# Lean for Codex Code Mode

Build on Windows with `cargo build --release --locked --no-default-features`.
Install the resulting fastctx.exe and this directory's JS modules and lean.md
together in one versioned directory. No npm install or global FastCtx setup.
This build targets text projects. It omits the PDF renderer and background jobs.

The positional helpers keep their first argument. Use
`run("pwd", {workdir: "src", timeout_ms: 5000})` and check `exit_code`
and `timed_out`. Only the printing helpers take `max_output_tokens`.
The old option and property names remain readable for existing threads.
JSON serialization and object spreads use the new snake_case fields.

## Optional Python experiment

Build the managed interpreter outside the project, then run
`inspectPython(absoluteExecutable)` from `python.mjs` during installation.
It imports the required libraries and returns a JSON-serializable manifest.
Pass that verified manifest as the optional `python` argument to
`openBridge` and prepend the returned `pythonGuide` to the developer
instructions. Without a manifest the bridge provides no Python helper.
Include python.mjs with the other runtime files even when disabled.

`tools.exec_python({code, workdir, yield_time_ms, max_output_tokens})`
uses native exec_command. Read `output`, `exit_code`, and any `session_id`
as usual. Continue reading a running command with tools.write_stdin.
The wrapper assumes PowerShell on Windows and a POSIX shell elsewhere.
It pipes source via stdin and runs the interpreter with -I -B -X utf8 -u.
Use a project script for interactive input, local imports, or commands
longer than the Windows inline limit. The installer must enforce read-only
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
