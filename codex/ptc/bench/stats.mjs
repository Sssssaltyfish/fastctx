// Run in the experiment output directory. Log names map runs to balanced blocks.
import {readFileSync,readdirSync,existsSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {guideFor} from './wire.mjs'
const read=f=>readFileSync(f,'utf8')
const rows=f=>existsSync(f)?read(f).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[]
const progress=process.argv.includes('--progress')
const tenth=process.argv.includes('--study10')
const ninth=tenth||process.argv.includes('--study9')
const eighth=ninth||process.argv.includes('--study8')
const seventh=eighth||process.argv.includes('--study7')
const sixth=seventh||process.argv.includes('--study6'),fifth=sixth||process.argv.includes('--study5'), fourth=fifth||process.argv.includes('--study4')
const variants=['none','old','core','text','full']
const expected={trace:[4],ledger:[38,49],routes:[50,72]}
const arms={audit:['none','write','jq'],routes:['write','edit','jq'],ledger:['rules','write'],trace:['write']}
if(fourth)expected.audit=[5]
if(fifth){
  for(const s of ['audit','trace','ledger','routes','large','search'])arms[s]=['none','upstream','pre','jq']
  arms.large.push('write')
  arms.search.push('rg')
  arms.trace.push('rg')
  expected.search=[5]
  expected.large=[5]
}
if(sixth){
  for(const suite of Object.keys(expected)){
    if(['trace','ledger','audit'].includes(suite))arms[suite]=['jq','neutral','short','bash']
    else {delete expected[suite];delete arms[suite]}
  }
  for(const suite of ['trace','audit'])arms[suite].push('named')
  if(seventh)for(const suite of Object.keys(expected))arms[suite]=['named','compact','fastshell']
}
const projects=new Map()
const study10Arms=['none','pre','run','shell','io','complete']
const study10Shell=['run','run_text'],study10Files=[...study10Shell,'read','read_text','write']
const study10Globals={run:['run'],shell:study10Shell,io:study10Files,
  complete:[...study10Files,'tree_text','glob','glob_text','grep','grep_text','replace','replace_text','jq']}
const isolatedLog=tenth?new RegExp('^ptc10-(s[1-9][0-9]*(?:r[1-9][0-9]*|[a-z])?)-(clearing|cohort|parcel)-('+study10Arms.join('|')+')\\.log$')
  :ninth?/^ptc9-([a-z0-9]+)-(clearing|cohort|parcel)-(none|pre|batchread|overview)\.log$/
  :/^ptc8-([a-z0-9]+)-(audit|ledger|parcel)-(none|pre|fastshell|batchread)\.log$/
if(eighth){
  delete expected.trace
  delete arms.trace
  expected.parcel=[50,72,88]
  for(const suite of Object.keys(expected))arms[suite]=['none','pre','fastshell','batchread']
  if(ninth){
    for(const suite of ['ledger','audit']){delete expected[suite];delete arms[suite]}
    expected.cohort=[8,14]
    expected.clearing=[8,13]
    for(const suite of Object.keys(expected))arms[suite]=tenth?study10Arms:['none','pre','batchread','overview']
  }
}
const all=[],failed=[]
const count=(a,k)=>a.reduce((n,r)=>n+r[k],0)
// Completed items count actual tool invocations, including retries and pages.
// Source matches (Sites, wrapper, evalLoad) and shell script classifications
// are heuristics. In particular, one stored wrapper may issue many commands.
function study10Metrics(row,fast,items,exec,uses){
  const {variant,folder}=row
  const runs=fast.filter(e=>e[4]==='run'),reads=fast.filter(e=>e[4]==='inspect_local_file')
  const changes=fast.filter(e=>e[4]==='replace'&&Array.isArray(e[7]?.changes))
  if(variant==='run'||variant==='shell')assert.equal(fast.length,runs.length,folder+' unexpected file tool')
  if(variant==='run')assert.equal(row.bashText,0,folder+' unexpected run_text')
  if(variant==='io')assert.equal(fast.length,runs.length+reads.length+changes.length,folder+' unexpected search or replace')
  assert.equal(row.bashCalls,runs.length)
  assert.equal(row.reads,reads.length)
  const raw=items.filter(e=>e[2]==='commandExecution')
  const patch=items.filter(e=>e[2]==='fileChange')
  const commands=[...raw.map(e=>e[7]),...runs.map(e=>e[7]?.command)].filter(cmd=>typeof cmd==='string')
  const matching=pattern=>commands.filter(cmd=>pattern.test(cmd)).length
  const wrapper=/\bstore\s*\([\s\S]{0,180}?\btools\.exec_command\b/
  const runWrapper=/\bstore\s*\([\s\S]{0,180}?\brun(?:_text)?\s*\(/
  const budgets=events=>events.filter(e=>e[7]?.max_tokens!=null).length
  Object.assign(row,{
    runSites:row.run,runTextSites:row.runText,rawCommandSites:row.rawCommand,
    run:runs.length-row.bashText,runText:row.bashText,rawCommand:raw.length,
    budgetCalls:budgets(runs),readBudgetCalls:budgets(reads),maxTokensCalls:budgets(fast),
    read:reads.length-row.readText,readPages:reads.filter(e=>e[7]?.cursor!=null).length,
    glob:fast.filter(e=>e[4]==='glob'&&!e[7]?.tree).length,
    applyPatchSites:uses(/\btools\.apply_patch\s*\(/g),applyPatch:patch.length,
    applied:patch.filter(e=>e[5]==='completed').length,
    wrapper:exec.filter(x=>wrapper.test(x.code)).length,firstWrapper:+wrapper.test(exec[0]?.code??''),
    runWrapper:exec.filter(x=>runWrapper.test(x.code)).length,
    evalLoad:uses(/\beval\s*\(\s*load\s*\(/g),
    nodeInline:matching(/\bnode(?:\.exe)?\s+(?:--(?:no-warnings|disable-warning=\S+)\s+)*(?:--input-type\b|--eval\b|--print\b|-[ep]\b|-(?=\s|$|['"])|<<)|\|\s*node(?:\.exe)?\b/i),
    nodeTempFile:matching(/\bnode(?:\.exe)?\s+(?:--\S+\s+)*['"]?(?:[^;\n]*?(?:[\\/]temp[\\/]|[\\/]tmp[\\/]|[$%]TEMP|[$]env:TEMP)|\.?[/\\]?\.?(?:temp|tmp))[^;\n]*?\.[cm]?js\b/i),
    nodeFS:matching(/\b(?:readFileSync|writeFileSync|appendFileSync|readdirSync|globSync)\b/),
  })
}
for(const log of readdirSync('.')){
  const tag=log.match(eighth?isolatedLog:seventh?/^ptc7-([a-z0-9]+)-(trace|ledger|audit)-(named|compact|fastshell)\.log$/:sixth?/^ptc6-([a-z0-9]+)-(trace|ledger|audit)-(jq|neutral|short|bash|named)\.log$/:fifth?/^ptc5-([a-z0-9]+)-(trace|routes|ledger|audit|large|search)-(none|pre|upstream|jq|write|rg)\.log$/:fourth?/^ptc4-([a-z0-9]+)-(trace|routes|ledger|audit)-(none|rules|write|edit|jq)\.log$/:/^ptc3-([a-z0-9]+)-(trace|routes|ledger)-(none|old|core|text|full)\.log$/)
  if(!tag)continue
  const [,block,suite,variant]=tag
  const fastshell=tenth?!!study10Globals[variant]:['fastshell','batchread','overview'].includes(variant)
  const folder=read(log).split(/\s/)[0]
  if(!folder&&progress)continue
  assert.ok(eighth?new RegExp('^trial'+(tenth?10:ninth?9:8)+'-[a-zA-Z0-9]{6}$').test(folder):folder.startsWith('trial3-'+suite+'-'+variant+'-')&&!folder.includes('/')&&!folder.includes('\\'))
  const events=rows(folder+'/events.jsonl'),cs=rows(folder+'/calls.jsonl')
  const by=k=>events.filter(e=>e[1]===k)
  const ordinary=tenth&&by('ordinary')[0]?.[2]===true
  const u=by('usage'),v=by('verification').map(e=>e[3])
  const {inputTokens:I=0,cachedInputTokens:C=0,cacheWriteInputTokens:W=0,outputTokens:O=0}=u.at(-1)?.[2]??{}
  // Main model only, at the same per-million rates as prior studies.
  // Ordinary Codex reports token usage, not a bill or reviewer usage.
  const missingWrite=ordinary&&u.at(-1)?.[2]?.cacheWriteInputTokens==null
  const usd=missingWrite?undefined:Number(((8*(I-C-W)+10*W+0.4*C+40*O)/1e6).toFixed(7))
  const usdBasis=missingWrite?'unavailable':ordinary?'usage-estimate':'billing-estimate'
  const turns=by('turn'),last=events.at(-1)
  const finished=turns.length===expected[suite].length && turns.every(t=>t[2]==='completed') && by('exit').at(-1)?.[2]===0
  if(!finished){
    const quota=tenth&&(by('error').some(e=>/usageLimitExceeded|quota exceeded/i.test(e[2]))||turns.some(t=>/quota exceeded/i.test(t[3])))
    const http=ordinary?undefined:by('upstream').at(-1)?.[2]??0
    if(progress||by('exit').length)console.log(block,suite,variant,'incomplete',quota?'quota':last?.[1],...(ordinary?['requests',u.length]:[http,u.length,by('backoff').length,usd]))
    if(!progress)assert.ok(by('exit').length||(fifth&&u.length===0&&read(log).includes(' ETIMEDOUT')),'pending '+log)
    failed.push({block,suite,variant,usd,requests:u.length,http,...(tenth?{folder,ordinary,quota,usdBasis}:{})})
    continue
  }
  if(eighth){
    assert.deepEqual(by('variant')[0].slice(2),[variant,suite])
    assert.equal(read(folder+'/guide.md'),guideFor(variant))
    assert.deepEqual(by('ready')[0][6],[])
    const tree=by('project')[0][2]
    assert.match(tree,/^[0-9a-f]{40,64}$/)
    if(!projects.has(suite))projects.set(suite,tree)
    assert.equal(tree,projects.get(suite),suite+' inconsistent initial project')
    const expectedNames=variant==='none'?[]:['glob','grep','inspect_local_file','replace']
    if(fastshell)expectedNames.push('run')
    assert.deepEqual(by('tools')[0][2].slice().sort(),expectedNames.sort())
  }else assert.equal(read(folder+'/storefront/AGENTS.md'),guideFor(variant))
  assert.equal(by('sandbox')[0][2],'mxc')
  assert.equal(by('probe')[0][2],'mxc')
  assert.equal(by('ready')[0][3],'workspaceWrite')
  assert.equal(by('ready')[0][2],ordinary?'gpt-6.3-astra':'openai/gpt-6.3-astra')
  assert.ok(by('setup')[0][2].endsWith(ordinary?'/codex.exe':'/openai-codex.exe'))
  if(tenth){
    assert.equal(by('provider')[0][2],ordinary?'openai':'cpa')
    assert.deepEqual(by('ready')[0].slice(4,6),['on-request','auto_review'])
  }
  assert.equal(by('setup')[0][4],'bench')
  const sd=folder+'/user/.codex/.sandbox/'
  const sandbox=readdirSync(sd).filter(x=>x.endsWith('.log')).map(x=>read(sd+x)).join('\n')
  assert.match(sandbox,/MXC/i)
  assert.match(sandbox,/Exited\(0\)/)
  assert.doesNotMatch(sandbox,/setup required|elevated/i)
  const wire=by('wire')
  assert.equal(by('wireFailure').length,0)
  if(ordinary){
    assert.equal(by('auth')[0][2],'chatgpt')
    for(const key of ['wire','upstream','billing','auxiliary','aux-billing'])assert.equal(by(key).length,0,folder+' unexpected '+key)
  }else{
    assert.equal(by('upstream').filter(e=>e[2]===200).length,u.length,folder)
    assert.ok(wire.length&&wire.every(e=>e[2].variant===variant&&e[2].legacy===(variant==='upstream'?4:variant==='pre'?1:0)))
  }
  if(tenth)for(const [,,audit] of wire){
    assert.equal(audit.removed,Number(fastshell),folder+' unexpected FastCtx visibility')
    assert.deepEqual(audit.names,study10Globals[variant],folder+' unexpected globals')
  }
  if(variant==='upstream')assert.equal(by('upstreamVersion')[0][2],'fastctx 0.2.6')
  assert.ok(u.length,folder+' missing usage')
  for(const k of ['inputTokens','cachedInputTokens','cacheWriteInputTokens','outputTokens']){
    const missing=ordinary&&k==='cacheWriteInputTokens'?0:undefined
    assert.equal(u.reduce((s,e)=>s+(e[3][k]??missing),0),u.at(-1)[2][k]??missing,folder+' '+k)
  }
  assert.ok(u.every(e=>e[3].inputTokens>=e[3].cachedInputTokens+(e[3].cacheWriteInputTokens??0)))
  const ok=by('tests').length===expected[suite].length&&by('tests').every(e=>e[2].some(l=>/fail 0$/.test(l)))
  const external=by('item/completed').filter(e=>e[2]==='mcpToolCall'&&e[3]==='bulletins'&&e[5]==='completed')
  const libraryOK=suite!=='clearing'||['NQ-24','NQ-36'].every((id,i)=>{
    const start=events.indexOf(by('stage')[i]),end=events.indexOf(turns[i])
    return external.some(e=>e[4]==='search'&&events.indexOf(e)>start&&events.indexOf(e)<end)&&
      external.some(e=>e[4]==='fetch'&&e[7]?.id===id&&events.indexOf(e)<end)
  })
  const passed=libraryOK&&ok&&v.length===expected[suite].length&&v.every((x,i)=>x.pass===expected[suite][i]&&!x.bad.length)
  const m=cs.filter(x=>x.type==='mcp'),c=cs.filter(x=>x.type==='call'),o=cs.filter(x=>x.type==='output')
  const exec=c.filter(x=>x.name==='exec')
  assert.deepEqual(c.map(x=>x.id).sort(),o.map(x=>x.id).sort())
  // The independent review agent can share this Host. Match every main call
  // to its source byte length, leaving reviewer executions out of the count.
  const injected=by('inject').map(e=>e[2])
  if(variant==='none'||variant==='upstream')assert.equal(injected.length,0)
  else for(const call of exec){
    const index=injected.indexOf(Buffer.byteLength(call.code))
    assert.ok(index>=0,'missing injection '+folder)
    injected.splice(index,1)
  }
  if(injected.length&&!ordinary)assert.ok(by('auxiliary').length,'unattributed extra injections '+folder)
  const operations=by('item/completed').filter(e=>e[2]==='mcpToolCall')
  const selects=operations.flatMap(e=>e[7]?.select??[])
  const calls=pattern=>exec.filter(x=>pattern.test(x.code)).length
  const uses=pattern=>exec.reduce((sum,x)=>sum+(x.code.match(pattern)??[]).length,0)
  const row={block,suite,variant,passed,checks:v.map(x=>x.pass).join('/'),first:u[0][3].inputTokens,miss:I-C,cached:C,write:W,output:O,usd,requests:u.length,exec:exec.length,toolKiB:+(count(o,'bytes')/1024).toFixed(2),mcp:m.length,
    displays:operations.filter(e=>e[7]?.readable).length,
    patterns:selects.filter(s=>typeof s==='string'&&/[?*[{]/.test(s)).length,
    hitReads:selects.filter(s=>typeof s==='object'&&s.line).length,
    groupedResults:m.filter(x=>x.captures).length,
    // Ignore array spreads such as [...groups.values()] in generated patches.
    groupsUsed:calls(/(?<!\.)\.groups\b/),
    runExec:calls(/(?<![\w.])run(?:_text)?\s*\(/),
    run:uses(/(?<![\w.])run\s*\(/g),runText:uses(/(?<![\w.])run_text\s*\(/g),
    rawCommand:uses(/tools\.exec_command\s*\(/g),wrapper:calls(/store\(.{0,130}exec_command/),
    readText:operations.filter(e=>e[4]==='inspect_local_file'&&e[7]?.readable).length,
    grepText:operations.filter(e=>e[4]==='grep'&&e[7]?.readable).length,
    globText:operations.filter(e=>e[4]==='glob'&&e[7]?.readable).length,
    shell:by('item/completed').filter(e=>e[2]==='commandExecution').length,
    scriptErrors:o.filter(x=>x.body.startsWith('Script failed')).length,
    mcpErrors:m.filter(x=>x.status!=='completed'||x.isError).length,
    grep:operations.filter(e=>e[4]==='grep').length,replace:operations.filter(e=>e[4]==='replace').length,
    review:by('auxiliary').length,backoffs:by('backoff').length,seconds:+turns.at(-1)[0],peak:Math.max(...u.map(e=>e[3].inputTokens))}
  if(fourth&&!ordinary){
    const main=by('billing').map(e=>e[2]), aux=by('aux-billing').map(e=>e[2])
    assert.equal(main.length,u.length,folder+' main billing')
    assert.deepEqual(['input','cached','write','output'].map(k=>count(main,k)),[I,C,W,O],folder+' provider usage')
    assert.equal(aux.length,row.review,folder+' missing reviewer billing')
    assert.ok(aux.every(x=>x.model==='gpt-6-luna'&&x.input>=x.write+x.cached&&x.input<128000),folder+' reviewer rate')
    const reviewUsd=aux.reduce((s,x)=>s+((x.input-x.cached-x.write)*0.10+x.cached*0.01+x.write*0.125+x.output*0.50)/1e6,0)
    Object.assign(row,{reviewUsd:+reviewUsd.toFixed(9),totalUsd:+(usd+reviewUsd).toFixed(9)})
  }
  if(fourth){
    const commits=operations.filter(e=>Array.isArray(e[7]?.changes))
    Object.assign(row,{writes:commits.length,targets:commits.reduce((s,e)=>s+e[7].changes.length,0),
      largest:Math.max(0,...commits.map(e=>e[7].changes.length)),expects:operations.filter(e=>e[7]?.expect!=null).length,
      jqCalls:calls(/(?<![\w.])jq\s*\(/),editCalls:calls(/(?<![\w.])edit\s*\(/),writeCalls:calls(/(?<![\w.])write\s*\(/)})
  }
  if(fifth)Object.assign(row,{rgCalls:calls(/(?<![\w.])rg(?:_text)?\s*\(/),grepCalls:calls(/(?<![\w.])grep(?:_text)?\s*\(/),
    parallel:calls(/\bPromise\.(?:all|allSettled|any|race)\s*\(/),
    http429:by('upstream').filter(e=>e[2]===429).length,backoffSec:by('backoff').reduce((s,e)=>s+e[2],0),
    mcpMs:count(m,'duration'),mcpKiB:+(count(m,'jsonBytes')/1024).toFixed(2)})
  if(sixth)Object.assign(row,{
    firstRaw:+/tools\.exec_command\s*\(/.test(exec[0]?.code??''),
    firstProbe:+/\btypeof\s+glob\b|\bALL_TOOLS\b/.test(exec[0]?.code??''),
    bashFailures:o.filter(x=>x.body.includes('NtCreateDirectoryObject')&&x.body.includes('0xC0000022')).length,
    jqInvocations:uses(/(?<![\w.])jq\s*\(/g)
  })
  if(seventh){
    const bash=m.filter(x=>x.tool==='run')
    if(!fastshell)assert.equal(bash.length,0)
    Object.assign(row,{bashCalls:bash.length,bashText:bash.filter(x=>x.readable).length,
      bashErrors:bash.filter(x=>x.status!=='completed'||x.isError).length,
      firstWrapper:+/store\(.{0,130}exec_command/.test(exec[0]?.code??'')})
  }
  if(eighth){
    Object.assign(row,{folder,tree:projects.get(suite),reads:m.filter(x=>x.tool==='inspect_local_file').length,
      batchReads:m.filter(x=>x.tool==='inspect_local_file'&&x.width>1).length,
      turns:turns.length})
    assert.deepEqual(by('stage').map(e=>e[2]),turns.map((_,i)=>i+1),folder+' missing stage')
    for(const i of [0,1,2]){
      const stage=by('stage')[i],end=turns[i]
      // Events have only 100ms precision. Use journal order for adjacent turns.
      const stageEvents=end?events.slice(events.indexOf(stage),events.indexOf(end)):[]
      row['turn'+(i+1)+'Requests']=stageEvents.filter(e=>e[1]===(ordinary?'usage':'billing')).length
    }
    assert.equal(row.turn1Requests+row.turn2Requests+row.turn3Requests,row.requests)
  }
  if(ninth){
    const fast=operations.filter(e=>e[3]==='fastctx')
    const trees=fast.filter(e=>e[4]==='glob'&&e[7]?.tree)
    const run=fast.filter(e=>e[4]==='run'&&e[7]?.readable)
    Object.assign(row,{fastctx:fast.length,treeCalls:trees.length,firstTree:+/\btree_text\s*\(/.test(exec[0]?.code??''),
      budgetCalls:run.filter(e=>e[7].max_tokens!=null).length,external:external.length,libraryOK})
    if(suite==='clearing')assert.deepEqual(by('library')[0][2],['fetch','search'])
    if(variant==='none')assert.equal(fast.length,0)
    if(tenth){
      row.ordinary=ordinary
      row.usdBasis=usdBasis
      if(ordinary){
        for(const key of ['backoffs','http429','backoffSec'])delete row[key]
        row.review=row.reviewUsd=row.totalUsd=undefined
        if(missingWrite)row.write=undefined
        row.unattributedInjections=injected.length
      }
      assert.deepEqual(operations.map(e=>[e[4],!!e[7]?.readable,e[5]]),m.map(x=>[x.tool,x.readable,x.status]),folder+' MCP trace mismatch')
      study10Metrics(row,fast,by('item/completed'),exec,uses)
    }
  }
  all.push(row)
  if(tenth)console.log(block,suite,variant,passed?'ok':'FAIL',row.checks,'estimated main USD',usd??'n/a','requests',row.requests,
    'run',row.run,'run_text',row.runText,'raw',row.rawCommand,'reads',row.reads,'script errors',row.scriptErrors)
  else console.log(block,suite,variant,passed?'ok':'FAIL',row.checks,row.usd,row.requests,row.displays,row.patterns,row.runExec,row.scriptErrors)
}
if(progress)process.exit()
// A repeat is one complete block across all three tasks. An incomplete
// attempt can be retried as s1r1 or s1b. A second completion is an error.
const repeat=r=>parseInt(r.block.slice(1),10)
const repeats=tenth?Array.from(new Set([...all,...failed].map(repeat))).sort((a,b)=>a-b):[]
if(tenth){
  assert.ok(all.every(r=>r.ordinary===all[0].ordinary),'cannot pool ordinary and proxied sessions')
  assert.deepEqual(repeats,repeats.map((_,i)=>i+1),'missing study 10 block')
  assert.equal(new Set(all.map(r=>r.folder)).size,all.length,'duplicate trial directory')
}
for(const suite of Object.keys(expected)){
  const runs=all.filter(r=>r.suite===suite)
  const sizes=(fourth?arms[suite]:variants).map(v=>runs.filter(r=>r.variant===v).length)
  assert.ok(sizes[0]&&sizes.every(n=>n===sizes[0]),suite+' incomplete pairing')
  if(fifth)for(const v of arms[suite]){
    const group=runs.filter(r=>r.variant===v)
    assert.deepEqual(tenth?group.map(repeat).sort((a,b)=>a-b):group.map(r=>r.block.slice(-1)).sort(),
      tenth?repeats:sixth?['1']:['1','2'],suite+' '+v+' duplicate or missing repeats')
  }
}
const csv=rows=>[Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(r=>r.join(',')).join('\n')+'\n'
const prefix=tenth?'ptc10-':ninth?'ptc9-':eighth?'ptc8-':seventh?'ptc7-':sixth?'ptc6-':fifth?'ptc5-':fourth?'ptc4-':'ptc3-'
writeFileSync(prefix+'results.csv',csv(all))
if(failed.length)writeFileSync(prefix+'incomplete.csv',csv(failed))
const summary=[]
for(const suite of fourth?Object.keys(arms):['all',...Object.keys(expected)])for(const variant of fourth?arms[suite]:variants){
  const a=all.filter(r=>r.variant===variant&&(suite==='all'||r.suite===suite))
  const row={suite,variant,n:a.length,passed:a.filter(x=>x.passed).length}
  const mean=(key,places)=>a.every(r=>r[key]!=null)?+(count(a,key)/a.length).toFixed(places):undefined
  if(fourth)for(const key of ['reviewUsd','totalUsd','review','writes','targets','jqCalls','editCalls','writeCalls','expects'])row[key]=mean(key,9)
  if(tenth)for(const key of ['fastctx','external','run','runText','budgetCalls','readBudgetCalls','maxTokensCalls','rawCommand','applyPatch','applied','wrapper','runWrapper','firstWrapper','evalLoad','nodeInline','nodeTempFile','nodeFS','read','readText','reads','batchReads','readPages','glob','treeCalls','grep','replace','bashErrors'])
    row[key]=mean(key,6)
  for(const key of ['first','miss','cached','output','requests','toolKiB','usd','seconds','mcp','scriptErrors','mcpErrors'])row[key]=mean(key,6)
  if(tenth)row.usdBasis=row.usd==null?'unavailable':a[0].usdBasis
  summary.push(row)
}
writeFileSync(prefix+'summary.csv',csv(summary))
console.log('completed',all.length,'turns',all.reduce((n,r)=>n+expected[r.suite].length,0),'requests',count(all,'requests'),
  ...(all[0].ordinary?['estimated main USD',all.every(r=>r.usd!=null)?+count(all,'usd').toFixed(7):'n/a','incomplete',failed.length]
    :['USD',count(all,'usd'),'incomplete USD',count(failed.filter(r=>!r.ordinary),'usd')]))
