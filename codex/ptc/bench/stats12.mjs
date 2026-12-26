// Account for PTC10/11/12 from raw main-thread events and Code Mode outputs.
// Run in the results directory. --history needs PTC10 and PTC11.
// --fresh uses just a complete six-arm PTC12 block for all six suites.
import assert from 'node:assert/strict'
import {readFileSync,readdirSync,existsSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {guideFor} from './wire.mjs'

const history=process.argv.includes('--history')
const fresh=process.argv.includes('--fresh')
assert.ok(!(history&&fresh))
const prefix=history?'ptc12-history-':'ptc12-'
const arms=['none','pre','io','lean','hits','deferred']
const old=['parcel','cohort','clearing'],pro=['singleton','cache','criteria']
const matrix={10:['none','pre','run','shell','io','complete'],11:['none','pre','lean','tree','search','deferred','complete']}
const read=file=>readFileSync(file,'utf8')
const lines=file=>read(file).split('\n').filter(Boolean).map(line=>JSON.parse(line))
const sum=(a,k)=>a.reduce((s,r)=>s+r[k],0)
const round=n=>+n.toFixed(8)
const estimates=(plain,write,cached,output)=>({
  plain,plainUSD:plain*8e-6,write,writeUSD:write*10e-6,cached,cachedUSD:cached*0.4e-6,
  input:plain+write+cached,inputUSD:(8*plain+10*write+0.4*cached)/1e6,
  output,outputUSD:output*40e-6,total:plain+write+cached+output,
  usd:(8*plain+10*write+0.4*cached+40*output)/1e6
})
function metrics(u,source,returned){
  const {inputTokens:i,cachedInputTokens:c,cacheWriteInputTokens:w,outputTokens:o,reasoningOutputTokens:r}=u
  assert.ok([i,c,w,o,r].every(n=>Number.isSafeInteger(n)&&n>=0)&&c+w<=i&&r<=o)
  return {requests:1,...estimates(i-c-w,w,c,o),reasoning:r,reasoningUSD:r*40e-6,
    source,sourceUSD:source*40e-6,returned,returnedUSD:returned*8e-6}
}
function count(texts){
  assert.ok(texts.every(x=>typeof x==='string'&&!x.includes('\0')))
  const p=spawnSync(process.env.PTC_COUNTER,[],{input:texts.join('\0'),encoding:'utf8',windowsHide:true})
  if(p.error)throw p.error
  assert.equal(p.status,0,p.stderr)
  const sizes=p.stdout.trim().split(/\s+/).map(Number)
  assert.ok(sizes.length===texts.length&&sizes.every(Number.isSafeInteger))
  return sizes
}
const sessions=[],skipped=[],trees=new Map()
for(const log of readdirSync('.').sort()){
  const match=log.match(/^ptc(10|11|12)-s1(?:r\d+)?-([a-z]+)-([a-z]+)\.log$/)
  if(!match)continue
  const [,version,suite,variant]=match,study=+version
  if((history&&study===12)||(fresh&&study!==12))continue
  const dir=read(log).split(/\s/)[0]
  assert.match(dir,/^trial1[012]-[a-zA-Z0-9]{6}$/)
  assert.ok(dir.startsWith('trial'+study+'-'))
  const e=lines(dir+'/events.jsonl'),by=k=>e.filter(x=>x[1]===k)
  const usage=by('usage')
  if(!by('turn').some(x=>x[2]==='completed')||by('exit').at(-1)?.[2]!==0||by('turn').some(x=>x[2]!=='completed')){
    assert.ok(by('exit').length||by('timeout').length,log+' still running')
    skipped.push({log,requests:usage.length,reason:by('turn').at(-1)?.[2]??'startup'})
    continue
  }
  assert.deepEqual(by('variant')[0].slice(2),[variant,suite])
  assert.deepEqual(by('ready')[0].slice(2),['gpt-6.3-astra','workspaceWrite','on-request','auto_review',[]])
  assert.ok(by('setup')[0][2].endsWith('/codex.exe'))
  assert.equal(by('auth')[0][2],'chatgpt')
  assert.equal(by('provider')[0][2],'openai')
  assert.equal(by('probe')[0][2],'mxc')
  assert.equal(by('ordinary')[0][2],true)
  assert.equal(by('wire').length,0)
  assert.deepEqual(by('tools')[0][2].slice().sort(),variant==='none'?[]:
    ['glob','grep','inspect_local_file','replace',...(variant==='pre'?[]:['run'])])
  const guide=read(dir+'/guide.md')
  assert.equal(guide,guideFor(variant),log+' guide')
  const tree=by('project')[0][2]
  if(!trees.has(suite))trees.set(suite,tree)
  assert.equal(tree,trees.get(suite),suite+' changed')
  const expected={parcel:[50,72,88],cohort:[8,14],clearing:[8,13],cache:[1],criteria:[1],singleton:[1]}[suite]
  const checks=by('verification'),tests=by('tests')
  assert.equal(by('stage').length,expected.length)
  assert.equal(by('turn').length,expected.length)
  const passed=checks.length===expected.length&&checks.every((x,i)=>x[3].pass===expected[i]&&!x[3].bad.length)&&
    (!old.includes(suite)||(tests.length===expected.length&&tests.every(t=>t[2].some(line=>/fail 0\b/.test(line)))))&&!by('verificationError').length&&!by('testError').length
  const migrated=suite==='cache'?['core/scrobbler/play_tracker.go','scanner/cached_genre_repository.go'].filter(p=>{
    const s=read(checks[0][3].grade+'/'+p)
    return /\bNewSimpleCache\b/.test(s)&&!/\bttlcache\.NewCache\b/.test(s)
  }).length:null
  const totals=usage.at(-1)[2]
  for(const k of Object.keys(totals))assert.equal(sum(usage.map(x=>x[3]),k),totals[k],log+' '+k)
  const trace=lines(dir+'/calls.jsonl')
  const calls=trace.filter(x=>x.type==='call'),out=trace.filter(x=>x.type==='output')
  assert.equal(calls.length,out.length)
  const injected=by('inject').map(x=>x[2])
  if(variant==='none')assert.equal(injected.length,0)
  const pairs=calls.map((x,i)=>{
    const y=out[i]
    assert.equal(x.id,y.id)
    assert.equal(Buffer.byteLength(y.body),y.bytes,log+' truncated output')
    if(x.name==='exec'&&variant!=='none'){
      const body=x.code.replace(/^\/\/ @exec: \{[^\r\n]*\}\r?\n/,'')
      const index=injected.indexOf(Buffer.byteLength(body))
      assert.ok(index>=0,log+' missing injection '+i)
      injected.splice(index,1)
    }
    return {name:x.name,code:x.code,body:y.body,ms:x.ms}
  })
  const fast=by('item/completed').filter(x=>x[2]==='mcpToolCall'&&x[3]==='fastctx')
  const grep=fast.filter(x=>x[4]==='grep').length
  if(variant==='hits')assert.ok(fast.every(x=>x[4]!=='grep'||!x[7].readable))
  if(['io','lean','none'].includes(variant))assert.equal(grep,0)
  if(variant==='none')assert.equal(fast.length,0)
  assert.ok(!existsSync(dir+'/user/.codex/auth.json'))
  const writes=fast.filter(x=>x[4]==='replace'&&x[7].changes).length
  const reads=fast.filter(x=>x[4]==='inspect_local_file').length
  const runs=fast.filter(x=>x[4]==='run')
  const cmds=[...runs.map(x=>x[7].command),...by('item/completed').filter(x=>x[2]==='commandExecution').map(x=>x[7])]
  const singletons=suite==='singleton'?['scheduler/scheduler.go','db/db.go','core/scrobbler/play_tracker.go','server/events/sse.go']
    .filter(p=>read(checks[0][3].grade+'/'+p).includes('singleton.GetInstance')).length:null
  sessions.push({study,suite,variant,dir,guide,e,pairs,tree,passed:+passed,migrated,singletons,reads,writes,
    run:runs.length,rg:cmds.filter(s=>/(?:^|[\s;|&])rg\s/.test(s)).length,
    gitGrep:cmds.filter(s=>/\bgit\s+grep\b/.test(s)).length,
    extraSites:pairs.filter(p=>/\btools\.(?:tree_text|glob|glob_text|grep|grep_text|replace|replace_text|jq)\(/.test(p.code)).length,
    grep,hitReads:fast.filter(x=>x[4]==='inspect_local_file'&&x[7].select?.some(s=>s?.line!=null)).length})
}
function select(study,suite,variant){
  const hits=sessions.filter(t=>t.study===study&&t.variant===variant&&t.suite===suite)
  assert.equal(hits.length,1,[study,suite,variant,'missing or duplicate'].join(' '))
  return hits[0]
}
if(!fresh)for(const study of [10,11])for(const suite of study===10?old:pro)for(const arm of matrix[study])select(study,suite,arm)
const matched=[]
if(!history)for(const suite of [...old,...pro])for(const arm of arms)
  matched.push(select(fresh||old.includes(suite)||['io','hits'].includes(arm)?12:11,suite,arm))

// Classify the next action from its generated source. Mixed programs keep their
// entire cost. Exact wait calls and conservative empty-stdin polls take priority.
const edits=/\b(?:write|replace_text|apply_patch|writeFileSync|appendFileSync|writeFile|WriteAllText|WriteAllLines)\s*\(|\b(?:Set-Content|Add-Content|Out-File|sed -i|cat\s*>|tee\s+)|\bawait (?:tools\.)?replace\(/
const tests=/\b(?:go (?:test|build)|node --test|npm test|gofmt|git diff|git status)\b/
function category(p,previous,index){
  if(!p)return 'answer'
  const s=p.code
  if(p.name==='wait')return 'wait'
  if(/^await eval\(load\(['"]poll['"]\)\)\(\d+\)\s*$/.test(s.trim()))return 'poll'
  if(/tools\.write_stdin\(/.test(s)&&!/(?:tools\.(?:exec_command|apply_patch)|\b(?:read|run|write|read_text|run_text))\s*\(|\bload\(['"](?!poll)/.test(s)&&
    !/chars\s*:\s*["'\x60][^"'\x60]/.test(s))return 'poll'
  if(previous&&/Access is denied/i.test(previous.body)&&/require_escalated/.test(s))return 'accessRetry'
  if(edits.test(s))return 'edit'
  if(index===0)return 'start'
  if(tests.test(s))return 'verify'
  if(/bulletins|ALL_TOOLS/.test(s))return 'discovery'
  if(/\b(?:grep|grep_text|read|read_text|glob|glob_text|run|run_text|exec_command)\s*\(/.test(s))return 'inspect'
  return 'other'
}
function noProgress(body,action){
  // A completed Code Mode cell may hand off a still-running process.
  // Even if stdout is empty this is new state for the caller.
  if(action==='wait'&&!body.startsWith('Script running with cell ID'))return false
  if(!body.includes('\nOutput:\n'))return false
  const payload=body.slice(body.indexOf('\nOutput:\n')+9).trim()
  if(!payload)return body.startsWith('Script running with cell ID')
  // Adjacent text() blocks can produce multiple JSON objects with no newline.
  // Parse only flat records with empty output. A completed member, partial
  // output, a non-JSON suffix or a nested record makes the batch informative.
  try{
    const records=payload.match(/\{[^{}]*\}\s*/g)
    return records?.join('')===payload&&records.every(line=>{
      const item=JSON.parse(line)
      return item.session_id!=null&&item.exit_code==null&&item.output===''
    })
  }catch{return false}
}
const sizes=count(sessions.flatMap(t=>[t.guide,...t.pairs.flatMap(p=>[p.code,p.body])]))
let cursor=0
const keys=Object.keys(metrics({inputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,outputTokens:0,reasoningOutputTokens:0},0,0))
const aggregate=rows=>Object.fromEntries(keys.map(k=>[k,round(sum(rows,k))]))
for(const t of sessions){
  t.guideTokens=sizes[cursor++]
  const turns=t.e.filter(x=>x[1]==='stage')
  let i=0
  t.rows=[]
  for(const start of turns){
    const end=t.e.findIndex((x,j)=>j>t.e.indexOf(start)&&x[1]==='turn')
    const updates=t.e.slice(t.e.indexOf(start),end).filter(x=>x[1]==='usage')
    assert.ok(updates.length>0)
    let last=null
    for(const [j,event] of updates.entries()){
      const call=j+1===updates.length?null:t.pairs[i++]
      if(j+1!==updates.length)assert.ok(call&&call.ms>=start[0]*1000-100&&call.ms<=event[0]*1000+100,t.dir+' call ordering')
      const categoryName=category(call,last,j)
      const pending=['poll','wait'].includes(categoryName)&&
        (/^Script running with cell ID/.test(call.body)||/"session_id"\s*:\s*\d+/.test(call.body))
      t.rows.push({study:t.study,suite:t.suite,variant:t.variant,dir:t.dir,turn:start[2],step:j+1,action:categoryName,
        pending:+pending,empty:+(pending&&noProgress(call.body,categoryName)),denied:+/go11.{1,10}build.{0,240}Access is denied/i.test(call?.body??''),
        ...metrics(event[3],call?sizes[cursor++]:0,call?sizes[cursor++]:0)})
      last=call
    }
  }
  assert.equal(i,t.pairs.length,t.dir+' call count')
  assert.equal(t.rows.length,t.e.filter(x=>x[1]==='usage').length)
}
assert.equal(cursor,sizes.length)
function csv(name,rows){
  if(!rows.length)return
  const fields=Object.keys(rows[0])
  const fmt=x=>typeof x==='number'?round(x):x==null?'':JSON.stringify(x)
  writeFileSync(prefix+name+'.csv',[fields.join(','),...rows.map(r=>fields.map(k=>fmt(r[k])).join(','))].join('\n')+'\n')
}
function summarize(group,items){
  const rows=items.flatMap(t=>t.rows),polls=rows.filter(x=>['poll','wait'].includes(x.action))
  return {group,n:items.length,passed:sum(items,'passed'),...aggregate(rows),
    ...Object.fromEntries(['grep','hitReads','reads','writes','run','rg','gitGrep','extraSites'].map(k=>[k,sum(items,k)])),denied:sum(rows,'denied'),
    polls:polls.length,pending:sum(polls,'pending'),empty:sum(polls,'empty'),pollUSD:round(sum(polls,'usd')),
    emptyUSD:round(sum(polls.filter(p=>p.empty),'usd')),
    pollCached:sum(polls,'cached'),pollSource:sum(polls,'source')}
}
const groups=[],categories=[]
function add(name,items){
  for(const variant of new Set(items.map(t=>t.variant))){
    const group=items.filter(x=>x.variant===variant)
    groups.push({variant,guide:group[0].guideTokens,...summarize(name,group)})
  }
  const rows=items.flatMap(t=>t.rows)
  for(const action of new Set(rows.map(x=>x.action))){
    const subset=rows.filter(x=>x.action===action)
    categories.push({group:name,action,pending:sum(subset,'pending'),empty:sum(subset,'empty'),...aggregate(subset)})
  }
}
if(!fresh)for(const study of [10,11])add('ptc'+study,sessions.filter(t=>t.study===study))
if(!history){
  add('paired',matched)
  add('multi',matched.filter(t=>old.includes(t.suite)))
  add('navidrome',matched.filter(t=>pro.includes(t.suite)))
  add('sensitivity',matched.filter(t=>!['cache','criteria'].includes(t.suite)))
}
const details=sessions.map(t=>({study:t.study,suite:t.suite,variant:t.variant,folder:t.dir,tree:t.tree,
  guide:t.guideTokens,migrated:t.migrated,singletons:t.singletons,...summarize(matched.includes(t)?'paired':'history',[t])}))
csv('sessions',details)
csv('steps',sessions.flatMap(t=>t.rows))
csv('summary',groups)
csv('actions',categories)
csv('interruptions',skipped)
writeFileSync(prefix+'account.json',JSON.stringify({groups,categories,details,skipped},null,2)+'\n')
console.log('validated',sessions.length,'matched',matched.length,'interruptions',skipped.length)
for(const g of groups.filter(x=>x.group===(history?'ptc11':'paired')))
  console.log(g.variant,g.passed,g.requests,g.source,g.returned,g.output,g.usd,g.polls,g.pending,g.grep,g.hitReads)

// Diagnostic subsets are printed separately so they cannot be added to usage.
const dollars=x=>'$'+x.toFixed(5)
const cost=(x,k)=>x[k]+' / '+dollars(x[k+'USD'])
const report=['# PTC12 · Token 与价格分解','',
  '每格为 tokens / USD。沿用每百万普通输入 8、缓存写入 10、命中 0.40、输出 40 美元的比较口径。主线程用量按每次更新相加。总输入包含普通输入、写入和命中。总量包含输入与输出。','',
  '工具返回包含每次调用返回给模型的完整文本和执行状态。按一次普通输入估算，不含重复缓存读取。工具源码包含调用实参，按一次输出估算。两项用 o200k_base 逐条独立计数，与用量有重叠。推理为输出的子集。','']
function table(title,rows,name){
  report.push('## '+title,'',
    '| 组 | 请求 | 普通输入 | 缓存写入 | 缓存命中 | 总输入 | 总输出 | 总量 / USD |',
    '|---|---:|---:|---:|---:|---:|---:|---:|')
  for(const x of rows)report.push('| '+[name(x),x.requests,...['plain','write','cached','input','output'].map(k=>cost(x,k)),x.total+' / '+dollars(x.usd)].join(' | ')+' |')
  report.push('','| 组 | 工具返回 | 工具调用源码 | 推理（总输出子集） |','|---|---:|---:|---:|')
  for(const x of rows)report.push('| '+[name(x),...['returned','source','reasoning'].map(k=>cost(x,k))].join(' | ')+' |')
  report.push('')
}
const labels={paired:'六题合计',multi:'三道多轮任务',navidrome:'三道 Navidrome 原题',sensitivity:'事后敏感性分析（去掉迁移范围不同的 cache 和等待差异大的 criteria）',ptc10:'PTC10 历史组',ptc11:'PTC11 历史组'}
for(const [k,title] of Object.entries(labels)){
  const rows=groups.filter(x=>x.group===k)
  if(rows.length)table(title,rows,x=>x.variant)
}
if(!history)for(const suite of [...old,...pro]){
  const rows=details.filter(t=>t.suite===suite)
  table(suite,rows,x=>x.variant+' (PTC'+x.study+')')
}
report.push('## 请求分类说明','',
  '按此次生成的工具调用源码归类，每条请求计一次。answer 包含每一轮的最终答复。wait 和 poll 为调度等待与进程轮询。accessRetry 表示上一次返回含访问拒绝，本次源码显式请求权限。其余标签按混合代码中的编辑、首次探索、验证、发现工具和查看数据等特征归类。分类是近似值，调用返回的成本不一定发生在发出调用的那次请求。','')
for(const [k,title] of Object.entries(labels)){
  const rows=categories.filter(x=>x.group===k)
  if(rows.length)table(title+' · 按请求分类',rows,x=>x.action)
}
writeFileSync(prefix+'tokens.md',report.join('\n'))
