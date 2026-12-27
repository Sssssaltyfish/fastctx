# Lean for Codex Code Mode

Build on Windows with `cargo build --release --locked --no-default-features`.
Install the resulting fastctx.exe and this directory's JS modules and lean.md
together in one versioned directory. No npm install or global FastCtx setup.
This build targets text projects. It omits the PDF renderer and background jobs.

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
