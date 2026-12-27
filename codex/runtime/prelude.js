// Runs in a fresh Code Mode cell. Capture only this cell's FastCtx functions.
(() => {
  const g = globalThis, prefix = 'mcp__fastctx__'
  const keys = ['glob', 'grep', 'inspect_local_file', 'replace', 'run']
  const names = new Set(keys.map(key => prefix + key))
  if (!g.tools || !Array.isArray(g.ALL_TOOLS) ||
      !keys.every(key => typeof g.tools[prefix + key] === 'function') ||
      ['run', 'run_text', 'read', 'read_text', 'write'].some(key => key in g)) return
  const api = Object.fromEntries(keys.map(key => [key, g.tools[prefix + key]]))
  const many = x => Array.isArray(x) ? x : [x]

  async function call(key, args, readable, maxTokens) {
    if (maxTokens !== undefined) {
      if (!readable) throw Error('max_output_tokens applies only to _text')
      if (!Number.isSafeInteger(maxTokens) || maxTokens < 16)
        throw RangeError('max_output_tokens must be an integer >=16')
      args.max_tokens = maxTokens
    }
    const result = await api[key]({...args, readable})
    if (result.isError) throw Error(result.content?.[0]?.text || key + ' failed')
    if (readable) {
      for (const block of result.content) if (block.type === 'text')
        g.text(block.text.endsWith('\n') ? block.text : block.text + '\n')
      return
    }
    if (result.structuredContent == null) throw Error('Expected structured ' + key + ' result')
    return result.structuredContent
  }

  // Older threads can read the old properties without duplicating serialized output.
  function fields(row) {
    const out = {}
    for (const [key, value] of Object.entries(row)) {
      const name = key.replace(/[A-Z]/g, c => '_' + c.toLowerCase())
      out[name] = value
      if (name !== key) Object.defineProperty(out, key, {get: () => out[name]})
    }
    return out
  }

  const run = print => async (cmd, options = {}) => {
    const {workdir, timeout_ms, max_output_tokens, encoding,
      cwd = workdir, timeoutMs = timeout_ms, maxTokens = max_output_tokens, ...extra} = options
    if (typeof cmd !== 'string') throw TypeError('Expected run(cmd, options)')
    if (timeoutMs !== undefined &&
        (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 240000))
      throw RangeError('timeout_ms must be an integer in 1..240000')
    if (Object.keys(extra).length) throw Error('Unknown run option: ' + Object.keys(extra)[0])
    const result = await call('run', {
      command:cmd, cwd, timeout_ms:timeoutMs, encoding, login_shell:false
    }, print, maxTokens)
    if (!print) return fields(result)
  }

  const read = print => async (files, options = {}) => {
    const select = many(files)
    if (!select.length) return print ? g.text('[No files]\n') : []
    const {before, after, offset, limit, encoding, maxTokens = options.max_output_tokens} = options
    let cursor = print ? options.cursor : undefined
    const rows = []
    for (;;) {
      const result = await call('inspect_local_file',
        {select, before, after, offset, limit, encoding, cursor}, print, maxTokens)
      if (print) return
      for (const [i, row] of result.files.entries()) {
        if (row.error) throw Error(row.path + ': ' + row.error)
        if (i === 0 && cursor?.line != null) {
          const prev = rows.at(-1)
          if (!prev || prev.path !== row.path || prev.nextOffset !== row.offset ||
              prev.encoding !== row.encoding || prev.totalLines !== row.totalLines || prev.revision !== row.revision)
            throw Error('Read continuation changed: ' + row.path)
          prev.text += row.text
          prev.nextOffset = row.nextOffset
        } else rows.push({...row})
      }
      const next = result.nextCursor
      if (!next) return rows.map(fields)
      if (!Number.isSafeInteger(next.index) || next.index < (cursor?.index ?? 0) ||
          (next.index === (cursor?.index ?? 0) && !(next.line > (cursor?.line ?? 0))))
        throw Error('Invalid read cursor')
      cursor = next
    }
  }

  async function write(files) {
    const changes = many(files).map(f => {
      if (typeof f?.path !== 'string' || typeof f.text !== 'string') throw Error('Expected {path, text} in write')
      if (('revision' in f || 'offset' in f || 'nextOffset' in f || 'next_offset' in f) &&
          (typeof f.revision !== 'string' || (f.offset != null && f.offset !== 1) ||
            f.next_offset != null || f.nextOffset != null))
        throw Error('Expected a complete read of ' + f.path)
      return {path:f.path, text:f.text, revision:f.revision}
    })
    if (!changes.length) return fields({count:0, fileCount:0, failed:0})
    const result = await call('replace', {path:'.', changes}, false)
    const {count, fileCount, failed} = result
    const report = {count, fileCount, failed}
    if (result.failures?.length) report.failures = result.failures
    for (const key of ['aborted', 'unchanged', 'skipped', 'unreachable', 'truncated', 'dryRun'])
      if (result[key]) report[key] = result[key]
    return fields(report)
  }

  Object.assign(g, {
    tools: Object.fromEntries(Object.entries(g.tools).filter(([name]) => !names.has(name))),
    ALL_TOOLS: g.ALL_TOOLS.filter(t => !names.has(t.name)),
    read: read(false), read_text: read(true), write, run: run(false), run_text: run(true)
  })
})();
