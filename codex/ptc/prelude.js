// Inject before each Code Mode cell. The host substitutes the session cwd and study arm.
(() => {
  const g = globalThis, root = /*ROOT*/"", variant = /*VARIANT*/"full"
  const study11 = ['lean','tree','search','deferred','hits'].includes(variant)
  const study10 = study11 || ['run','shell','io','complete'].includes(variant)
  const shellOnly = variant === 'run' || variant === 'shell'
  const overview = study10 || variant === 'overview'
  const fastshell = overview || variant === 'fastshell'
  const enhanced = fastshell || ['rules','write','edit','jq'].includes(variant)
  const api = {}, prefix = 'mcp__fastctx__'
  for (const [name, fn] of Object.entries(g.tools))
    if (name.startsWith(prefix)) api[name.slice(prefix.length)] = fn
  if (!['glob', 'grep', 'inspect_local_file', 'replace'].every(k => typeof api[k] === 'function'))
    throw Error('Incomplete file tool bindings')
  g.tools = Object.fromEntries(Object.entries(g.tools).filter(([name]) => !name.startsWith(prefix)))
  g.ALL_TOOLS = g.ALL_TOOLS.filter(t => !t.name.startsWith(prefix))
  const deferred = variant === 'deferred'
  const extras = deferred ? g.tools : g
  if (deferred) {
    const descriptions = {
      tree_text:'(path?,{maxTokens}?) prints file counts, AGENTS.md locations and Git status.',
      glob:'(pattern?:string|string[],{path,offset,limit}?) -> string[] of files. * here, **/* recursive (default), ! excludes.',
      grep:'(pattern:string,{path,glob,offset,limit,multiline,context,mode}?) Rust regex -> {path,line,text,groups?}[] for read(hits,{before,after}). mode "files" -> string[], "summary" -> {count,files}.',
      replace:'(files:string|string[],pattern,replacement,{glob,literal,dryRun,expect}?) or (files,[{pattern,replacement,glob?,literal?}],options?) -> {count,fileCount,failed,editCounts?}. Whole-file Rust regex, (?m) anchors, $1 captures. expect=exact total.',
      jq:'(filter:string,files:string|string[],{slurp}?) -> any[] from JSON paths or globs.'
    }
    for (const name of ['glob','grep','replace'])
      descriptions[name+'_text'] = 'Like tools.'+name+' with optional maxTokens, prints instead of returning data. '+descriptions[name].split(' -> ')[0]
    for (const [name, description] of Object.entries(descriptions))
      g.ALL_TOOLS.push({name, description:'Async '+description})
  }

  const base = root.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
  const relative = path => root && path.startsWith(base) ? path.slice(base.length) : path
  const many = x => Array.isArray(x) ? x : [x]
  const local = row => typeof row === 'string' ? relative(row) : {...row, path: relative(row.path)}
  const emit = s => g.text(s.endsWith('\n') ? s : s + '\n')
  function budget(print, maxTokens) {
    if (!study10 || maxTokens === undefined) return {}
    if (!print) throw Error('maxTokens applies only to _text')
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 16) throw Error('maxTokens must be an integer >=16')
    return {max_tokens:maxTokens}
  }
  const call = async (key, args, readable) => {
    const result = await api[key]({...args, readable})
    if (result.isError) throw Error(result.content?.[0]?.text || key + ' failed')
    if (readable) {
      for (const block of result.content) if (block.type === 'text') emit(block.text)
      return
    }
    if (result.structuredContent == null) throw Error('Expected structured ' + key + ' result')
    return result.structuredContent
  }

  // limit caps the entire query. A presentation page is never followed automatically.
  async function search(key, args, limit, print) {
    const isGlob = key === 'glob', cap = isGlob ? 1000 : 10000
    if (limit != null && (!Number.isSafeInteger(limit) || limit < 1))
      throw Error('limit must be a positive integer')
    const rows = []
    for (;;) {
      const page = print ? limit : Math.min((limit ?? Infinity) - rows.length, cap)
      const result = await call(key, {...args, [isGlob ? 'limit' : 'head_limit']: page}, print)
      if (print) return
      if (result.skipped || result.unreachable)
        throw Error('Incomplete ' + key + ' search: ' + (result.skipped || result.unreachable) + ' paths skipped')
      if (args.output_mode === 'summary') return {count: result.count, files: result.files}
      for (const row of isGlob ? result.files : result.matches) rows.push(local(row))
      if (result.nextOffset == null || rows.length === limit) return rows
      if (!(result.nextOffset > (args.offset ?? 0))) throw Error('Invalid ' + key + ' cursor')
      args.offset = result.nextOffset
    }
  }
  const glob = print => (pattern = '**/*', {path, sort, ignore, offset, limit, maxTokens} = {}) =>
    search('glob', {pattern: many(pattern), path, sort, filter_mode: ignore === false ? 'all' : 'ignore', offset,...budget(print,maxTokens)}, limit, print)
  const grep = print => (pattern, {path, glob, type, mode = 'content', caseInsensitive, onlyMatching,
    multiline, context, before, after, offset, limit, encoding, fallbackEncoding, maxTokens} = {}) =>
    search('grep', {pattern, path, glob: glob == null ? undefined : many(glob), type,
      output_mode: mode === 'files' ? 'files_with_matches' : mode, case_insensitive: caseInsensitive,
      only_matching: onlyMatching, multiline, context, before_context: before, after_context: after,
      offset, encoding, fallback_encoding: fallbackEncoding,...budget(print,maxTokens)}, limit, print)

  const read = print => async (files, options = {}) => {
    const select = many(files).map(f => f?.line == null ? f : {path: f.path, line: f.line, endLine: f.endLine})
    if (!select.length) return print ? g.text('[No files]\n') : []
    const {before, after, offset, limit, encoding} = options
    let cursor = print ? options.cursor : undefined
    const rows = []
    for (;;) {
      const result = await call('inspect_local_file', {select, before, after, offset, limit, encoding, cursor,...budget(print,options.maxTokens)}, print)
      if (print) return
      for (const [i, row] of result.files.entries()) {
        if (row.error) throw Error(relative(row.path) + ': ' + row.error)
        if (i === 0 && cursor?.line != null) {
          const prev = rows.at(-1)
          if (!prev || prev.path !== relative(row.path) || prev.nextOffset !== row.offset ||
              prev.encoding !== row.encoding || prev.totalLines !== row.totalLines || prev.revision !== row.revision)
            throw Error('Read continuation changed: ' + row.path)
          prev.text += row.text
          prev.nextOffset = row.nextOffset
        } else rows.push(local(row))
      }
      const next = result.nextCursor
      if (!next) return rows
      if (next.index < (cursor?.index ?? 0) ||
          (next.index === (cursor?.index ?? 0) && !(next.line > (cursor?.line ?? 0))))
        throw Error('Invalid read cursor')
      cursor = next
    }
  }

  function rule({pattern, replacement, glob, literal, caseInsensitive, dotAll, ...rest}) {
    if (Object.keys(rest).length) throw Error('Unknown replace option: ' + Object.keys(rest)[0])
    return {pattern, replacement, glob: glob == null ? undefined : many(glob),
      literal, case_insensitive: caseInsensitive, dot_all: dotAll}
  }
  const replace = print => async (files, pattern, replacement, options) => {
    const batch = Array.isArray(pattern)
    const {dryRun, maxReplacements, expect, encoding, fallbackEncoding, ...flags} = (batch ? replacement : options) ?? {}
    const cap = budget(print, flags.maxTokens)
    if (study10) delete flags.maxTokens
    const target = Array.isArray(files) ? {path: '.', paths: files} : {path: files}
    if (target.paths?.length === 0) {
      if (expect != null && expect !== 0) throw Error('Expected ' + expect + ' matches, got 0. Nothing written.')
      if (print) return g.text('[No files]\n')
      if (enhanced) return {count:0,fileCount:0,failed:0,...(batch?{editCounts:pattern.map(()=>0)}:{})}
      return {dryRun: !!dryRun, count: 0, fileCount: 0, files: [], failed: 0, failures: [],
        skipped: 0, unreachable: 0, truncated: false, ...(batch ? {editCounts: pattern.map(() => 0)} : {})}
    }
    const edits = batch ? {edits: pattern.map(rule)} : {pattern, replacement}
    const result = await call('replace', {...target, ...rule(flags), ...edits, ...cap, dry_run: dryRun,
      ...(enhanced ? {literal_replacement:true, expect} : {}),
      max_replacements: maxReplacements, encoding, fallback_encoding: fallbackEncoding}, print)
    if (print) return
    if (enhanced) return report(result)
    return {...result, files: result.files.map(local), failures: result.failures.map(local)}
  }

  const bindings = shellOnly ? {} : ['io','lean','tree'].includes(variant) ? {read}
    : ['search','hits'].includes(variant) ? {grep, read} : {glob, grep, read, replace}
  for (const [name, bind] of Object.entries(bindings)) {
    const target = name === 'read' ? g : extras
    target[name] = bind(false)
    if (variant !== 'core' && !(variant === 'hits' && name === 'grep')) target[name + '_text'] = bind(true)
  }
  function report(r) {
    const out = {count:r.count, fileCount:r.fileCount, failed:r.failed}
    if (r.editCounts) out.editCounts = r.editCounts
    if (r.failures?.length) out.failures = r.failures.map(local)
    for (const k of ['aborted','unchanged','skipped','unreachable','truncated','dryRun'])
      if (r[k]) out[k] = r[k]
    return out
  }
  function complete(file) {
    if (typeof file.revision !== 'string' || (file.offset != null && file.offset !== 1) ||
        (file.nextOffset != null)) throw Error('Expected a complete read of ' + file.path)
  }
  async function write(files) {
    const changes = many(files).map(f => {
      if (typeof f?.path !== 'string' || typeof f.text !== 'string') throw Error('Expected {path, text} in write')
      if ('revision' in f || 'offset' in f || 'nextOffset' in f) complete(f)
      return {path:f.path, text:f.text, revision:f.revision}
    })
    return changes.length ? report(await call('replace',{path:'.',changes},false)) : {count:0,fileCount:0,failed:0}
  }
  if ((fastshell && !shellOnly) || variant === 'write' || variant === 'jq') g.write = write
  if (variant === 'edit') g.edit = (files, transform) => write(files.flatMap(f => {
    complete(f)
    const next = transform(f.text, f.path)
    if (next === undefined || next === f.text) return []
    if (typeof next !== 'string') throw Error('edit callback must return a string or undefined')
    return [{...f,text:next}]
  }))
  if (fastshell) {
    if (typeof api.run !== 'function') throw Error('Missing FastCtx run binding')
    if (['overview','complete','tree','search','deferred'].includes(variant))
      extras.tree_text = (path,{maxTokens}={}) => call('glob',{pattern:['**/*'],path,tree:true,...budget(true,maxTokens)},true)
    const run = print => async (command, {cwd, timeoutMs, encoding, ...extra} = {}) => {
      if (/*BOUNDED*/false && timeoutMs != null &&
          (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 240000))
        throw RangeError('timeoutMs must be an integer in 1..240000')
      let max_tokens
      if (overview && print && Object.hasOwn(extra,'maxTokens')) {
        max_tokens = extra.maxTokens
        delete extra.maxTokens
        if (max_tokens !== undefined && (!Number.isSafeInteger(max_tokens) || max_tokens < 16))
          throw Error('maxTokens must be an integer >=16')
      }
      if (Object.keys(extra).length) throw Error('Unknown run option: ' + Object.keys(extra)[0])
      if (cwd != null && !/^(?:[a-z]:[\\/]|[\\/])/i.test(cwd)) cwd = base + cwd
      return call('run', {command, cwd, timeout_ms:timeoutMs, encoding, login_shell:false,max_tokens}, print)
    }
    g.run = run(false)
    if (variant !== 'run') g.run_text = run(true)
  } else if (variant === 'full' || enhanced) {
    g.run = async (cmd, {cwd, maxTokens, yieldMs} = {}) => {
      const r = await g.tools.exec_command({cmd, workdir: cwd, max_output_tokens: maxTokens, yield_time_ms: yieldMs})
      if (typeof r.output !== 'string') throw Error('Unexpected command result: ' + JSON.stringify(r))
      return {output: r.output, exitCode: r.exit_code ?? null,
        ...(r.session_id != null ? {sessionId: r.session_id} : {})}
    }
    g.run_text = async (...args) => {
      const {output, exitCode, sessionId} = await g.run(...args)
      if (output) emit(output)
      if (sessionId != null) g.text('[Running: session_id=' + sessionId + ']\n')
      else if (exitCode !== 0) g.text('[Exit ' + exitCode + ']\n')
    }
  }
})();
