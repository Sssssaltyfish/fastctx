(() => {
  const g = globalThis, api = {}, all = g.ALL_TOOLS
  const prefix = 'mcp__fastctx__'
  for (const [name, fn] of Object.entries(g.tools)) {
    if (!name.startsWith(prefix)) continue
    api[name.slice(prefix.length)] = fn
  }
  g.tools = Object.fromEntries(Object.entries(g.tools).filter(([n]) => !n.startsWith(prefix)))
  g.ALL_TOOLS = all.filter(t => !t.name.startsWith(prefix))
  const call = async (k, args) => {
    if (!api[k]) throw Error('Missing FastCtx binding: '+k)
    const r = await api[k](args)
    if (r.isError) throw Error(r.content?.[0]?.text || k+' failed')
    if (r.structuredContent == null) return r.content
    return r.structuredContent
  }
  const list = (key, args, field) => (async () => {
    const out = []
    for (;;) {
      const r = await call(key, args)
      if (!Array.isArray(r[field])) return r
      if (r.skipped || r.unreachable) throw Error('Incomplete search: '+JSON.stringify({skipped:r.skipped,unreachable:r.unreachable}))
      out.push(...r[field])
      if (r.nextOffset == null) return out
      if (!(r.nextOffset > (args.offset ?? 0))) throw Error('Invalid page cursor')
      args = {...args,offset:r.nextOffset}
    }
  })()
  g.glob = (pattern='**/*',path='.',opt={}) => list('glob',{pattern:[pattern].flat(),path,...opt},'files')
  g.grep = (pattern,path='.',opt={}) => list('grep',{pattern,path,...opt},'matches')
  g.read = async (p,offset=1,limit) => {
    if (Array.isArray(p)) {
      const rows = []
      for (let i=0;i<p.length;i+=32) {
        const files = p.slice(i,i+32).map(x => typeof x==='string'?{path:x,offset,limit}:x)
        rows.push(...(await call('inspect_local_file',{files})).files)
      }
      return rows
    }
    let s = ''
    const end = limit == null ? Infinity : offset + limit
    for (;;) {
      const row = await call('inspect_local_file',{file_path:p,offset,limit})
      if (typeof row.text !== 'string') throw Error('read expects a text file')
      s += row.text
      if (row.nextOffset == null || row.nextOffset >= end) return s
      if (!(row.nextOffset > offset)) throw Error('Invalid line cursor')
      offset = row.nextOffset
      if (end !== Infinity) limit = end - offset
    }
  }
  g.replace = (path,pattern,replacement,opt={}) => call('replace',{
    ...(Array.isArray(path)?{path:'.',paths:path}:{path}),pattern,replacement,...opt
  })
  if (g.ALL_TOOLS.some(t=>t.name.startsWith(prefix)) || Object.keys(g.tools).some(k=>k.startsWith(prefix)) || Object.keys(api).length!==4) throw Error('File catalog mismatch')
  if (/*NS*/false) {
    const n = g.functions ??= {}
    for (const k of ['glob','grep','read','replace']) { n[k] = g[k]; delete g[k] }
    if (typeof n.read !== 'function' || 'read' in g) throw Error('Namespace mismatch')
  }
})();
