// Optional Windows binding. All external work goes through the built-in shell.
(() => {
  // This function runs under Node in the same sandbox as exec_command. Keep the
  // program fixed and deliver the complete argv as data, never as shell syntax.
  function invoke() {
    const fs = require('node:fs')
    const argv = JSON.parse(fs.readFileSync(0, 'utf8').trim())
    const r = require('node:child_process').spawnSync('jq', argv, {
      encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024
    })
    if (r.error || r.status !== 0) {
      console.error(r.error?.message || r.stderr || 'jq failed: ' + (r.signal || r.status))
      process.exit(1)
    }
    // ASCII JSON lines keep Windows shell encoding out of the payload. Normalize
    // CRLF before measuring so a host newline conversion cannot change the count.
    const data = r.stdout.replace(/\r\n/g, '\n')
    process.stdout.write(data.length + '\n' + data + '#')
  }
  const program = ('(' + invoke.toString() + ')()').replaceAll("'", "''")
  globalThis.jq = async (filter, files, {slurp = false} = {}) => {
    const names = Array.isArray(files) ? files : [files]
    if (typeof filter !== 'string' || !filter.trim() || filter.includes('\0') ||
        typeof slurp !== 'boolean' || names.some(p => typeof p !== 'string' || !p || p.includes('\0')))
      throw Error('jq expects a filter, file paths or globs, and an optional boolean slurp')
    const paths = []
    for (const name of names) {
      if (/[?*]/.test(name) || /\{[^{}]*,[^{}]*\}/.test(name))
        paths.push(...await globalThis.glob(name))
      else paths.push(name)
    }
    if (!paths.length) return []
    const argv = ['-acM', ...(slurp ? ['-s'] : []), '--', filter, ...paths.map(p => p === '-' ? './-' : p)]
    // Single-line JSON cannot terminate the literal PowerShell here-string.
    const json = JSON.stringify(argv).replace(/[^ -~]/g, ch =>
      '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
    const cmd = "@'\n" + json + "\n'@ | node -e '" + program + "'"
    if (cmd.length > 30000) throw Error('jq arguments exceed the Windows command limit. Narrow the selection.')
    const r = await globalThis.tools.exec_command({cmd, max_output_tokens: 65536, yield_time_ms: 30000})
    if (r.session_id != null) throw Error('jq still running, session_id=' + r.session_id)
    if (r.exit_code !== 0) throw Error('jq: ' + (r.output || 'exit ' + r.exit_code))
    const output = r.output.replace(/\r+\n/g, '\n').trimEnd()
    const newline = output.indexOf('\n')
    const data = output.slice(newline + 1, -1)
    if (newline < 1 || !output.endsWith('#') || String(data.length) !== output.slice(0, newline))
      throw Error('Incomplete jq output. Narrow the query or aggregate in jq.')
    return data.split('\n').filter(Boolean).map(s => JSON.parse(s))
  }
})();
