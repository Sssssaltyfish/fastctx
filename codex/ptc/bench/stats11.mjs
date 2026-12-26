// Run from a PTC11 output directory. --progress never publishes partial reports.
// Supply --suites=a,b,c to catch tasks missing from every block.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {guideFor} from './wire.mjs'

const variants=['none','pre','lean','tree','search','deferred','complete']
const args=process.argv.slice(2), progress=args.includes('--progress')
const selected=args.find(x=>x.startsWith('--suites='))?.slice(9).split(',')
assert.ok(args.every(x=>x==='--progress'||/^--suites=[a-z0-9]+(,[a-z0-9]+)*$/.test(x)))
const read=f=>readFileSync(f,'utf8')
function journal(f){
  if(!existsSync(f))return []
  const data=read(f)
  // appendFileSync writes one newline-terminated record at a time.
  const complete=progress?data.slice(0,data.lastIndexOf('\n')+1):data
  return complete.split('\n').filter(Boolean).map(s=>JSON.parse(s))
}
const sum=(a,key)=>a.reduce((s,x)=>s+x[key],0)
const round=x=>+x.toFixed(7)
function usage(events){
  const totals=events.at(-1)[2]
  for(const key of ['inputTokens','cachedInputTokens','cacheWriteInputTokens','outputTokens']){
    if(key==='cacheWriteInputTokens'&&totals[key]==null)continue
    const parts=events.map(e=>e[3][key]??(key==='cacheWriteInputTokens'?0:undefined))
    assert.ok(parts.every(n=>Number.isSafeInteger(n)&&n>=0),'invalid '+key)
    assert.equal(parts.reduce((a,b)=>a+b,0),totals[key],key+' mismatch')
  }
  assert.ok(events.every(([,,,u])=>u.inputTokens>=u.cachedInputTokens+(u.cacheWriteInputTokens??0)))
  const {inputTokens:input,cachedInputTokens:cached,cacheWriteInputTokens:write,outputTokens:output}=totals
  // PTC10 rates, main thread only. An unreported cache write is unknown.
  const usd=write==null?null:round((8*(input-cached-write)+10*write+0.4*cached+40*output)/1e6)
  return {requests:events.length,first:events[0][3].inputTokens,peak:Math.max(...events.map(e=>e[3].inputTokens)),
    input,miss:input-cached,cached,write:write??null,output,usd,usdBasis:usd==null?'unavailable':'usage-estimate'}
}

// Count each generated cell separately, excluding the injected prelude. Avoid
// tokenizer startup per call, and never send code to a shell or evaluate it.
function tokenize(sessions){
  const texts=sessions.flatMap(s=>[s.guide,...s.code,...s.other])
  assert.ok(texts.every(s=>typeof s==='string'&&!s.includes('\0')),'invalid tokenizer input')
  const nonempty=texts.filter(Boolean)
  if(!nonempty.length)return
  assert.ok(process.env.PTC_COUNTER,'PTC_COUNTER must name the token counter executable')
  const p=spawnSync(process.env.PTC_COUNTER,[],{windowsHide:true,input:nonempty.join('\0'),encoding:'utf8'})
  if(p.error)throw p.error
  assert.equal(p.status,0,p.stderr)
  const counts=p.stdout.trimEnd().split(/\r?\n/)
  assert.equal(counts.length,nonempty.length,'wrong number of token counts')
  assert.ok(counts.every(n=>/^\d+$/.test(n)&&Number.isSafeInteger(+n)),'invalid token counts')
  let i=0
  const tokens=s=>s?+counts[i++]:0
  for(const {row,guide,code,other} of sessions){
    row.guideTokens=tokens(guide)
    const sizes=code.map(tokens)
    row.jsTokens=sizes.reduce((n,size)=>n+size,0)
    row.toolSourceTokens=row.jsTokens+other.reduce((n,s)=>n+tokens(s),0)
    // A mixed cell is indivisible. This slice includes tests, comments and
    // payloads when generated in the same call as an edit.
    const edits=/\b(?:write|replace_text|apply_patch|writeFileSync|appendFileSync|writeFile|WriteAllText|WriteAllLines)\s*\(|\b(?:Set-Content|Add-Content|Out-File|sed -i|cat\s*>|tee\s+)|\b(?:await (?:tools\.)?replace)\(/
    row.editCellTokens=sizes.reduce((n,size,i)=>n+(edits.test(code[i])?size:0),0)
    row.otherCellTokens=row.jsTokens-row.editCellTokens
  }
}

// One count per recorded command containing rg, including runs reached via
// wrappers. This is a command-text heuristic, not a count of child processes.
const rg=/(?:^|[;&|({\n]|\s-(?:command|c)\s+|\b(?:command|xargs)\s+)\s*['"]?(?:[^\s'";|&]+[\\/])?rg(?:\.exe)?(?=[\s'";|&)]|$)/i
const nodeInline=/\bnode(?:\.exe)?\s+(?:--(?:no-warnings|disable-warning=\S+)\s+)*(?:--input-type\b|--eval\b|--print\b|-[ep]\b|-(?=\s|$|['"])|<<)|\|\s*node(?:\.exe)?\b/i
const probe=/\bALL_TOOLS\b|\bObject\.(?:keys|entries|values|getOwnPropertyNames)\(\s*tools\s*\)|\btypeof\s+(?:tools\b|run|read|tree_text|grep|glob|replace|jq)\b/
const names=['tree_text','glob','glob_text','grep','grep_text','replace','replace_text','jq']
function behavior(variant,items,trace,injected){
  const calls=trace.filter(x=>x.type==='call'),outputs=trace.filter(x=>x.type==='output')
  assert.equal(new Set(calls.map(x=>x.id)).size,calls.length,'duplicate call')
  assert.deepEqual(calls.map(x=>x.id).sort(),outputs.map(x=>x.id).sort(),'unpaired call')
  const code=calls.filter(x=>x.name==='exec').map(x=>x.code)
  const other=calls.filter(x=>x.name!=='exec').map(x=>x.code)
  // The reviewer can share the host. Match only main-thread source lengths.
  if(variant==='none')assert.equal(injected.length,0)
  else for(const s of code){
    // Codex consumes a scheduling pragma before forwarding the JS to the
    // host. Count the entire generated source, including that first line.
    const body=s.replace(/^\/\/ @exec: \{[^\r\n]*\}\r?\n/,'')
    const i=injected.indexOf(Buffer.byteLength(body))
    assert.ok(i>=0,'missing injection')
    injected.splice(i,1)
  }
  const fast=items.filter(e=>e[2]==='mcpToolCall'),mcp=trace.filter(x=>x.type==='mcp')
  assert.ok(fast.every(e=>e[3]==='fastctx'))
  assert.ok(fast.every(e=>['glob','grep','inspect_local_file','replace','run'].includes(e[4])))
  assert.deepEqual(fast.map(e=>[e[4],!!e[7]?.readable,e[5]]),mcp.map(x=>[x.tool,x.readable,x.status]),'MCP trace mismatch')
  const group=tool=>fast.filter(e=>e[4]===tool)
  const runs=group('run'),reads=group('inspect_local_file'),greps=group('grep')
  const trees=group('glob').filter(e=>e[7]?.tree),globs=group('glob').filter(e=>!e[7]?.tree)
  const writes=group('replace').filter(e=>Array.isArray(e[7]?.changes))
  const replacements=group('replace').filter(e=>!Array.isArray(e[7]?.changes))
  if(variant==='none')assert.equal(fast.length,0)
  if(variant==='pre')assert.equal(runs.length+trees.length+writes.length,0)
  if(['lean','tree','search'].includes(variant)){
    assert.equal(globs.length+replacements.length,0)
    if(variant!=='search')assert.equal(greps.length,0)
    if(variant==='lean')assert.equal(trees.length,0)
  }
  const raw=items.filter(e=>e[2]==='commandExecution').map(e=>e[7])
  const bash=runs.map(e=>e[7]?.command),commands=[...raw,...bash]
  assert.ok(commands.every(x=>typeof x==='string'),'missing command')
  const matching=(a,re)=>a.filter(s=>re.test(s)).length
  const rawRg=matching(raw,rg),runRg=matching(bash,rg)
  const patch=items.filter(e=>e[2]==='fileChange')
  if(raw.length||patch.length||fast.length)assert.ok(calls.length,'missing tool-call trace')
  const display=a=>a.filter(e=>e[7]?.readable).length
  const budget=a=>a.filter(e=>e[7]?.max_tokens!=null).length
  const errors=a=>a.filter(x=>x.status!=='completed'||x.isError).length
  const succeeded=fast.filter((e,i)=>e[5]==='completed'&&!mcp[i].isError)
  const successfulReads=succeeded.filter(e=>e[4]==='inspect_local_file').length
  const successfulWrites=succeeded.filter(e=>e[4]==='replace'&&Array.isArray(e[7]?.changes)).length
  const sites=re=>code.reduce((n,s)=>n+(s.match(re)?.length??0),0)
  const named=Object.fromEntries(names.map(name=>[name+'Sites',sites(new RegExp('\\btools\\.'+name+'\\s*\\(','g'))]))
  const row={
    exec:code.length,jsTokens:0,toolKiB:round(sum(outputs,'bytes')/1024),scriptErrors:outputs.filter(x=>x.body.startsWith('Script failed')).length,
    cacheDenied:outputs.filter(x=>/go11.{1,10}build.{0,240}Access is denied/i.test(x.body)).length,
    escalations:matching(code,/require_escalated/),gitGrep:matching(commands,/\bgit\s+grep\b/),
    firstRunText:+/\brun_text\(/.test(code[0]??''),
    firstStatusAndRules:+(/\bgit\s+status\b/.test(code[0]??'')&&/AGENTS\.md/i.test(code[0])),
    firstSearch:+/\bgit\s+grep\b|\brg\s|\bgrep(?:_text)?\(/.test(code[0]??''),
    polls:matching(code,/\btools\.write_stdin\b/),goTests:matching(commands,/\bgo\s+test\b/),
    fastctx:fast.length,mcpErrors:errors(mcp),mcpMs:sum(mcp,'duration'),mcpKiB:round(sum(mcp,'jsonBytes')/1024),
    rawCommand:raw.length,run:runs.length-display(runs),runText:display(runs),bashErrors:errors(mcp.filter(x=>x.tool==='run')),
    rg:rawRg+runRg,rawRg,runRg,grep:greps.length-display(greps),grepText:display(greps),
    treeCalls:trees.length,glob:globs.length-display(globs),globText:display(globs),
    reads:reads.length,read:reads.length-display(reads),readText:display(reads),
    batchReads:mcp.filter(x=>x.tool==='inspect_local_file'&&x.width>1).length,readPages:reads.filter(e=>e[7]?.cursor!=null).length,
    writes:writes.length,targets:writes.reduce((n,e)=>n+e[7].changes.length,0),
    successfulReads,successfulWrites,usedReadWrite:+(successfulReads>0&&successfulWrites>0),
    replace:replacements.length-display(replacements),replaceText:display(replacements),dryRuns:replacements.filter(e=>e[7]?.dry_run).length,
    applyPatch:patch.length,applied:patch.filter(e=>e[5]==='completed').length,
    budgetCalls:budget(runs),readBudgetCalls:budget(reads),maxTokensCalls:budget(fast),
    nodeInline:matching(commands,nodeInline),nodeFS:matching(commands,/\b(?:readFileSync|writeFileSync|appendFileSync|readdirSync|globSync)\b/),
    // These are source matches, including probes and stored wrappers.
    probes:matching(code,probe),firstProbe:+probe.test(code[0]??''),allTools:matching(code,/\bALL_TOOLS\b/),
    toolsSites:Object.values(named).reduce((a,b)=>a+b,0),...named,
    jqCalls:sites(/\bjq\s*\(/g),wrapper:matching(code,/\bstore\s*\([\s\S]{0,180}?\btools\.exec_command\b/),
    runWrapper:matching(code,/\bstore\s*\([\s\S]{0,180}?\brun(?:_text)?\s*\(/),evalLoad:sites(/\beval\s*\(\s*load\s*\(/g),
    unattributedInjections:injected.length
  }
  return {row,code,other}
}

// Descriptive coverage of the production call sites changed by the reference.
// This is neither a behavioral test nor a condition for passing the suite.
function callers(suite,grade){
  const files=suite==='cache'?['core/scrobbler/play_tracker.go','scanner/cached_genre_repository.go']:
    suite==='singleton'?['core/scrobbler/play_tracker.go','db/db.go','scheduler/scheduler.go','server/events/sse.go']:[]
  const current=suite==='cache'?/\bNewSimpleCache\b/:/\bsingleton\.GetInstance\b/
  const old=suite==='cache'?/\bttlcache\.NewCache\b/:/\bsingleton\.Get\(/
  const migrated=files.filter(path=>{
    const source=read(grade+'/'+path)
    return current.test(source)&&!old.test(source)
  }).length
  return {callerSites:files.length,migrated}
}
const projects=new Map(),folders=new Set(),sessions=[],incomplete=[]
const logs=readdirSync('.').filter(f=>/^ptc11-s\d.*\.log$/.test(f))
for(const log of logs){
  const tag=log.match(/^ptc11-(s[1-9]\d*(?:r[1-9]\d*)?)-([a-z0-9]+)-([a-z]+)\.log$/)
  assert.ok(tag&&variants.includes(tag[3])&&(!selected||selected.includes(tag[2])),'unexpected log '+log)
  const [,block,suite,variant]=tag
  const folder=read(log).split(/\s/)[0]
  if(progress&&!folder){console.log(log,'starting');continue}
  assert.match(folder,/^trial11-[a-zA-Z0-9]{6}$/,log)
  assert.ok(!folders.has(folder.toLowerCase()),'duplicate trial '+folder)
  folders.add(folder.toLowerCase())
  const id={block,suite,variant,folder}
  const events=journal(folder+'/events.jsonl')
  const by=k=>events.filter(e=>e[1]===k)
  function one(k){
    const group=by(k)
    assert.equal(group.length,1,log+' expected one '+k)
    return group[0]
  }
  const u=by('usage'),turns=by('turn'),exits=by('exit')
  if(!turns.some(e=>e[2]==='completed')||exits.at(-1)?.[2]!==0){
    const quota=by('error').some(e=>/usageLimitExceeded|quota exceeded/i.test(e[2]))||turns.some(e=>/quota exceeded/i.test(e[3]))
    const reason=quota?'quota':events.at(-1)?.[1]??'starting'
    console.log(log,'incomplete',reason,'requests',u.length)
    if(!progress)assert.ok(exits.length||by('timeout').length,'pending '+log)
    const cost=u.length?usage(u):{}
    incomplete.push({...id,reason,requests:u.length,usd:cost.usd,usdBasis:cost.usdBasis})
    continue
  }
  assert.deepEqual(one('variant').slice(2),[variant,suite],log)
  assert.equal(one('ordinary')[2],true)
  assert.equal(one('provider')[2],'openai')
  assert.equal(one('auth')[2],'chatgpt')
  assert.equal(one('sandbox')[2],'mxc')
  assert.equal(one('probe')[2],'mxc')
  assert.deepEqual(one('ready').slice(2),['gpt-6.3-astra','workspaceWrite','on-request','auto_review',[]])
  assert.ok(one('setup')[2].endsWith('/codex.exe'))
  assert.equal(one('setup')[4],'bench')
  for(const key of ['wire','wireFailure','upstream','billing','auxiliary','aux-billing','library','verificationError','timeout'])
    assert.equal(by(key).length,0,log+' unexpected '+key)
  const dir=folder+'/user/.codex/.sandbox/'
  const sandbox=readdirSync(dir).filter(f=>f.endsWith('.log')).map(f=>read(dir+f)).join('\n')
  assert.match(sandbox,/MXC/i)
  assert.match(sandbox,/Exited\(0\)/)
  assert.doesNotMatch(sandbox,/setup required|elevated/i)
  const guide=read(folder+'/guide.md')
  assert.equal(guide,guideFor(variant),log+' guide')
  const tree=one('project')[2]
  assert.match(tree,/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
  if(!projects.has(suite))projects.set(suite,tree)
  assert.equal(tree,projects.get(suite),suite+' inconsistent initial project')
  const tools=variant==='none'?[]:['glob','grep','inspect_local_file','replace']
  if(!['none','pre'].includes(variant))tools.push('run')
  assert.deepEqual(one('tools')[2].slice().sort(),tools)
  const stage=one('stage'),turn=one('turn'),verification=one('verification')
  assert.equal(stage[2],1)
  assert.equal(verification[2],1)
  const {pass,bad}=verification[3]
  assert.ok([0,1].includes(pass)&&Array.isArray(bad)&&bad.every(s=>typeof s==='string'))
  const passed=pass===1&&!bad.length
  assert.ok(u.length&&events.indexOf(stage)<events.indexOf(u[0])&&events.indexOf(u.at(-1))<events.indexOf(turn),log+' invalid usage span')
  assert.ok(events.indexOf(turn)<events.indexOf(verification)&&events.indexOf(verification)<events.indexOf(one('exit')))
  const seconds=+turn[0],turnSeconds=round(seconds-stage[0])
  assert.ok(Number.isFinite(seconds)&&turnSeconds>=0)
  const trace=journal(folder+'/calls.jsonl')
  const items=by('item/completed')
  const {row:metrics,code,other}=behavior(variant,items,trace,by('inject').map(e=>e[2]))
  const row={...id,tree,passed,checks:pass,bad:JSON.stringify(bad),guideTokens:0,...usage(u),seconds,turnSeconds,...metrics,...callers(suite,verification[3].grade)}
  sessions.push({row,code,other,guide})
  console.log(block,suite,variant,passed?'ok':'FAIL','estimated main USD',row.usd??'n/a','requests',row.requests,
    'rg',row.rg,'grep',row.grep,'grep_text',row.grepText,'reads',row.reads,'writes',row.writes)
}
if(progress)process.exit()

// Only interrupted attempts can be retried. Include failed verifications in
// the paired analysis. A second completion is never an admissible retry.
const all=sessions.map(s=>s.row),attempts=[...all,...incomplete]
assert.ok(all.length,'no completed PTC11 trials')
const suites=selected??[...new Set(attempts.map(r=>r.suite))].sort()
assert.ok(!suites.includes('all'),'reserved aggregate suite name')
assert.equal(new Set(suites).size,suites.length)
const repeat=r=>parseInt(r.block.slice(1),10)
const blocks=[...new Set(attempts.map(repeat))].sort((a,b)=>a-b)
assert.deepEqual(blocks,blocks.map((_,i)=>i+1),'missing PTC11 block')
for(const suite of suites)for(const variant of variants){
  const group=all.filter(r=>r.suite===suite&&r.variant===variant)
  assert.deepEqual(group.map(repeat).sort((a,b)=>a-b),blocks,suite+' '+variant+' duplicate or missing completion')
}
tokenize(sessions)

const summary=[],aggregate=[]
const keys=Object.keys(all[0]).filter(k=>typeof all[0][k]==='number'||all[0][k]===null)
for(const suite of ['all',...suites])for(const variant of variants){
  const group=all.filter(r=>r.variant===variant&&(suite==='all'||suite===r.suite))
  const totals={},means={}
  for(const k of keys){
    const total=group.every(r=>r[k]!=null)?sum(group,k):null
    totals[k]=total==null?null:round(total)
    means[k]=total==null?null:round(total/group.length)
  }
  const header={suite,variant,n:group.length,passed:group.filter(r=>r.passed).length,usdBasis:means.usd==null?'unavailable':'usage-estimate'}
  summary.push({...header,...means})
  aggregate.push({...header,totals,means})
}
function csv(name,rows,keys=Object.keys(rows[0])){
  const quote=x=>/[",\r\n]/.test(x)?'"'+String(x).replaceAll('"','""')+'"':x
  const lines=[keys,...rows.map(r=>keys.map(k=>quote(r[k])))]
  writeFileSync('ptc11-'+name+'.csv',lines.map(a=>a.join(',')).join('\n')+'\n')
}
csv('results',all)
csv('summary',summary)
csv('incomplete',incomplete,['block','suite','variant','folder','reason','requests','usd','usdBasis'])
writeFileSync('ptc11-aggregate.json',JSON.stringify(aggregate,null,2)+'\n')
console.log('completed',all.length,'requests',sum(all,'requests'),'estimated main USD',
  all.every(r=>r.usd!=null)?round(sum(all,'usd')):'n/a','incomplete',incomplete.length)
