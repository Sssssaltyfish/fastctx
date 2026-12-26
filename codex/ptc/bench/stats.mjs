// Run in the experiment output directory. Log names map runs to balanced blocks.
import {readFileSync,readdirSync,existsSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {guideFor} from './wire.mjs'
const read=f=>readFileSync(f,'utf8')
const rows=f=>existsSync(f)?read(f).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[]
const progress=process.argv.includes('--progress')
const ninth=process.argv.includes('--study9')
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
const study8Log=ninth?/^ptc9-([a-z0-9]+)-(clearing|cohort|parcel)-(none|pre|batchread|overview)\.log$/:/^ptc8-([a-z0-9]+)-(audit|ledger|parcel)-(none|pre|fastshell|batchread)\.log$/
if(eighth){
  delete expected.trace
  delete arms.trace
  expected.parcel=[50,72,88]
  for(const suite of Object.keys(expected))arms[suite]=['none','pre','fastshell','batchread']
  if(ninth){
    for(const suite of ['ledger','audit']){delete expected[suite];delete arms[suite]}
    expected.cohort=[8,14]
    expected.clearing=[8,13]
    for(const suite of Object.keys(expected))arms[suite]=['none','pre','batchread','overview']
  }
}
const all=[],failed=[]
const count=(a,k)=>a.reduce((n,r)=>n+r[k],0)
for(const log of readdirSync('.')){
  const tag=log.match(eighth?study8Log:seventh?/^ptc7-([a-z0-9]+)-(trace|ledger|audit)-(named|compact|fastshell)\.log$/:sixth?/^ptc6-([a-z0-9]+)-(trace|ledger|audit)-(jq|neutral|short|bash|named)\.log$/:fifth?/^ptc5-([a-z0-9]+)-(trace|routes|ledger|audit|large|search)-(none|pre|upstream|jq|write|rg)\.log$/:fourth?/^ptc4-([a-z0-9]+)-(trace|routes|ledger|audit)-(none|rules|write|edit|jq)\.log$/:/^ptc3-([a-z0-9]+)-(trace|routes|ledger)-(none|old|core|text|full)\.log$/)
  if(!tag)continue
  const [,block,suite,variant]=tag
  const folder=read(log).split(/\s/)[0]
  if(!folder&&progress)continue
  assert.ok(eighth?new RegExp('^trial'+(ninth?9:8)+'-[a-zA-Z0-9]{6}$').test(folder):folder.startsWith('trial3-'+suite+'-'+variant+'-')&&!folder.includes('/')&&!folder.includes('\\'))
  const events=rows(folder+'/events.jsonl'),cs=rows(folder+'/calls.jsonl')
  const by=k=>events.filter(e=>e[1]===k)
  const u=by('usage'),v=by('verification').map(e=>e[3])
  const {inputTokens:I=0,cachedInputTokens:C=0,cacheWriteInputTokens:W=0,outputTokens:O=0}=u.at(-1)?.[2]??{}
  const usd=Number(((8*(I-C-W)+10*W+0.4*C+40*O)/1e6).toFixed(7))
  const turns=by('turn'),last=events.at(-1)
  const finished=turns.length===expected[suite].length && turns.every(t=>t[2]==='completed') && by('exit').at(-1)?.[2]===0
  if(!finished){
    if(progress||by('exit').length)console.log(block,suite,variant,'incomplete',last?.[1],by('upstream').at(-1)?.[2],u.length,by('backoff').length,usd)
    if(!progress)assert.ok(by('exit').length||(fifth&&u.length===0&&read(log).includes(' ETIMEDOUT')),'pending '+log)
    failed.push({block,suite,variant,usd,requests:u.length,http:by('upstream').at(-1)?.[2]??0})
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
    if(['fastshell','batchread','overview'].includes(variant))expectedNames.push('run')
    assert.deepEqual(by('tools')[0][2].slice().sort(),expectedNames.sort())
  }else assert.equal(read(folder+'/storefront/AGENTS.md'),guideFor(variant))
  assert.equal(by('sandbox')[0][2],'mxc')
  assert.equal(by('probe')[0][2],'mxc')
  assert.equal(by('ready')[0][3],'workspaceWrite')
  assert.equal(by('ready')[0][2],'openai/gpt-6.3-astra')
  assert.ok(by('setup')[0][2].endsWith('/openai-codex.exe'))
  assert.equal(by('setup')[0][4],'bench')
  const sd=folder+'/user/.codex/.sandbox/'
  const sandbox=readdirSync(sd).filter(x=>x.endsWith('.log')).map(x=>read(sd+x)).join('\n')
  assert.match(sandbox,/MXC/i)
  assert.match(sandbox,/Exited\(0\)/)
  assert.doesNotMatch(sandbox,/setup required|elevated/i)
  const wire=by('wire')
  assert.equal(by('wireFailure').length,0)
  assert.equal(by('upstream').filter(e=>e[2]===200).length,u.length,folder)
  assert.ok(wire.length&&wire.every(e=>e[2].variant===variant&&e[2].legacy===(variant==='upstream'?4:variant==='pre'?1:0)))
  if(variant==='upstream')assert.equal(by('upstreamVersion')[0][2],'fastctx 0.2.6')
  for(const k of ['inputTokens','cachedInputTokens','cacheWriteInputTokens','outputTokens'])
    assert.equal(u.reduce((s,e)=>s+e[3][k],0),u.at(-1)[2][k],folder+' '+k)
  assert.ok(u.every(e=>e[3].inputTokens>=e[3].cachedInputTokens+e[3].cacheWriteInputTokens))
  const ok=by('tests').length===expected[suite].length&&by('tests').every(e=>e[2].some(l=>/fail 0$/.test(l)))
  const external=by('item/completed').filter(e=>e[2]==='mcpToolCall'&&e[3]==='bulletins'&&e[5]==='completed')
  const libraryOK=suite!=='clearing'||['NQ-24','NQ-36'].every((id,i)=>{
    const start=+by('stage')[i][0],end=+turns[i][0]
    return external.some(e=>e[4]==='search'&&+e[0]>=start&&+e[0]<=end)&&external.some(e=>e[4]==='fetch'&&e[7]?.id===id&&+e[0]<=end)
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
  if(injected.length)assert.ok(by('auxiliary').length,'unattributed extra injections '+folder)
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
  if(fourth){
    const main=by('billing').map(e=>e[2]), aux=by('aux-billing').map(e=>e[2])
    assert.equal(main.length,u.length,folder+' main billing')
    assert.deepEqual(['input','cached','write','output'].map(k=>count(main,k)),[I,C,W,O],folder+' provider usage')
    assert.equal(aux.length,row.review,folder+' missing reviewer billing')
    assert.ok(aux.every(x=>x.model==='gpt-6-luna'&&x.input>=x.write+x.cached&&x.input<128000),folder+' reviewer rate')
    const reviewUsd=aux.reduce((s,x)=>s+((x.input-x.cached-x.write)*0.10+x.cached*0.01+x.write*0.125+x.output*0.50)/1e6,0)
    const commits=operations.filter(e=>Array.isArray(e[7]?.changes))
    Object.assign(row,{reviewUsd:+reviewUsd.toFixed(9),totalUsd:+(usd+reviewUsd).toFixed(9),
      writes:commits.length,targets:commits.reduce((s,e)=>s+e[7].changes.length,0),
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
    if(!['batchread','fastshell','overview'].includes(variant))assert.equal(bash.length,0)
    Object.assign(row,{bashCalls:bash.length,bashText:bash.filter(x=>x.readable).length,
      bashErrors:bash.filter(x=>x.status!=='completed'||x.isError).length,
      firstWrapper:+/store\(.{0,130}exec_command/.test(exec[0]?.code??'')})
  }
  if(eighth){
    Object.assign(row,{folder,tree:projects.get(suite),reads:m.filter(x=>x.tool==='inspect_local_file').length,
      batchReads:m.filter(x=>x.tool==='inspect_local_file'&&x.width>1).length,
      turns:turns.length})
    for(const i of [0,1,2]){
      const stage=by('stage')[i]?.[0],end=turns[i]?.[0]
      const bills=by('billing').filter(e=>+e[0]>=+stage&&+e[0]<=+end).map(e=>e[2])
      row['turn'+(i+1)+'Requests']=bills.length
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
  }
  all.push(row)
  console.log(block,suite,variant,passed?'ok':'FAIL',row.checks,row.usd,row.requests,row.displays,row.patterns,row.runExec,row.scriptErrors)
}
if(progress)process.exit()
for(const suite of Object.keys(expected)){
  const runs=all.filter(r=>r.suite===suite)
  const sizes=(fourth?arms[suite]:variants).map(v=>runs.filter(r=>r.variant===v).length)
  assert.ok(sizes[0]&&sizes.every(n=>n===sizes[0]),suite+' incomplete pairing')
  if(fifth)for(const v of arms[suite]){
    assert.deepEqual(runs.filter(r=>r.variant===v).map(r=>r.block.slice(-1)).sort(),sixth?['1']:['1','2'],suite+' '+v+' duplicate or missing repeats')
  }
}
const csv=rows=>[Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(r=>r.join(',')).join('\n')+'\n'
const prefix=ninth?'ptc9-':eighth?'ptc8-':seventh?'ptc7-':sixth?'ptc6-':fifth?'ptc5-':fourth?'ptc4-':'ptc3-'
writeFileSync(prefix+'results.csv',csv(all))
if(failed.length)writeFileSync(prefix+'incomplete.csv',csv(failed))
const summary=[]
for(const suite of fourth?Object.keys(arms):['all',...Object.keys(expected)])for(const variant of fourth?arms[suite]:variants){
  const a=all.filter(r=>r.variant===variant&&(suite==='all'||r.suite===suite))
  const row={suite,variant,n:a.length,passed:a.filter(x=>x.passed).length}
  if(fourth)for(const key of ['reviewUsd','totalUsd','review','writes','targets','jqCalls','editCalls','writeCalls','expects'])row[key]=+(count(a,key)/a.length).toFixed(9)
  for(const key of ['first','miss','cached','output','requests','toolKiB','usd','seconds','mcp','scriptErrors','mcpErrors'])row[key]=+(count(a,key)/a.length).toFixed(6)
  summary.push(row)
}
writeFileSync(prefix+'summary.csv',csv(summary))
console.log('completed',all.length,'turns',all.reduce((n,r)=>n+expected[r.suite].length,0),'requests',count(all,'requests'),'USD',count(all,'usd'),'incomplete USD',count(failed,'usd'))
