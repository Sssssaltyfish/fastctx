// Codex on Windows can resolve shell:".../bash.exe" to the WSL launcher.
// Keep the native exec_command sandbox, cwd, process/session and output handling.
(() => {
  const run = globalThis.run
  globalThis.run = (command, options) => {
    if (typeof command !== 'string' || command.includes('\0')) throw Error('Expected a Bash command')
    // Quote one Windows argv element for bash -c, then one PowerShell literal.
    // ProcessStartInfo avoids version-dependent PS 5/7 native argument passing.
    const arg = command.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, s=>s+s).replaceAll("'", "''")
    const cmd = "$p=New-Object System.Diagnostics.ProcessStartInfo;" +
      "$p.FileName='C:/Program Files/Git/bin/bash.exe';$p.UseShellExecute=$false;" +
      "$p.Arguments='--noprofile --norc -c \"" + arg + "\"';" +
      "$child=[Diagnostics.Process]::Start($p);$child.WaitForExit();exit $child.ExitCode"
    return run(cmd, options)
  }
})();
