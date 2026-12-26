// Run in the results directory with PTC_COUNTER pointing to ptc_counter.
// PTC_STUDY=15 or 17 selects a notify-aware study. Default: PTC14.
// Optional: --batch=s1,s2 --variants=none,pre,lean,collect,progress,eta
import {existsSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {gradeIdle} from './study15.mjs'
import {metrics} from './usage.mjs'
import {createHash} from 'node:crypto'

function check(ok,message){if(!ok)throw Error(message)}
const args=process.argv.slice(2)
for(const arg of args)check(/^--(batch|variants)=[\w-]+(,[\w-]+)*$/.test(arg)||/^--report=[\w-]+$/.test(arg),'Unknown option: '+arg)
const option=k=>args.find(s=>s.startsWith('--'+k+'='))?.split('=')[1].split(',')
const batches=option('batch'),requested=option('variants')
const study=process.env.PTC_STUDY??'14',seventeen=study==='17',fifteen=study==='15'||seventeen
check(fifteen||study==='14','Expected PTC_STUDY=14, 15 or 17')
const order=seventeen?(await import('./study17.mjs')).arms:['none','pre','lean','collect',...(fifteen?['bg','adaptive']:['progress','eta','parallel'])]
const prefix='ptc'+study+'-'+(option('report')?option('report')[0]+'-':'')
const trialPattern=new RegExp('^trial'+study+'-[a-zA-Z0-9]{6}$')
const bgOps=['start','settle','join','cancel']
const read=f=>readFileSync(f,'utf8').replace(/^\uFEFF/,'')
const round=x=>+x.toFixed(8)
const sum=(a,k)=>round(a.reduce((s,x)=>s+x[k],0))
const unique=a=>[...new Set(a)]
const natural=(a,b)=>a.localeCompare(b,'en',{numeric:true})
const integer=x=>Number.isSafeInteger(x)&&x>=0
function lines(file){
  return read(file).split(/\r?\n/).filter(s=>s.trim()).map((line,i)=>{
    try{return JSON.parse(line)}catch{throw Error(file+' 第 '+(i+1)+' 行 JSON 不完整')}
  })
}

function reconcile(usage){
  const running={}
  for(const [i,[,,total,last]] of usage.entries()){
    check(total&&last,'usage 缺少 total 或 last')
    for(const key of unique([...Object.keys(last),...Object.keys(total),...Object.keys(running)])){
      running[key]=(running[key]??0)+last[key]
      check(integer(last[key])&&running[key]===total[key],
        'usage #'+(i+1)+' '+key+' 累加 '+running[key]+' ≠ '+total[key])
    }
    metrics(last)
  }
}
function count(texts){
  if(!texts.length)return []
  check(process.env.PTC_COUNTER,'Set PTC_COUNTER to the ptc_counter executable')
  const p=spawnSync(process.env.PTC_COUNTER,[],{input:texts.join('\0'),encoding:'utf8',windowsHide:true})
  if(p.error)throw p.error
  check(p.status===0,p.stderr||'ptc_counter failed')
  const sizes=p.stdout.trim().split(/\s+/).map(Number)
  check(sizes.length===texts.length&&sizes.every(integer),'ptc_counter 返回个数或格式不符')
  return sizes
}

// Classify the whole model request. Mixed code and non-empty stdin are not pure polls.
function action(call){
  if(!call)return 'answer'
  if(call.name==='wait'){
    let args
    try{args=JSON.parse(call.code)}catch{return 'other'}
    return args.terminate?'terminate':'wait'
  }
  const code=call.code.replace(/^\/\/ @exec: [^\n]*\n/,'').trim()
  if(/^await eval\(load\(['"]poll['"]\)\)\(\d+\)\s*;?$/.test(code))return 'poll'
  if(!/tools\.write_stdin\s*\(/.test(code))return 'work'
  const rest=code.replace(/tools\.write_stdin\s*\(\s*\{([^{}]*)\}\s*\)/g,(match,args)=>{
    if(/\bchars\b/.test(args)&&!/(?:^|,)\s*["']?chars["']?\s*:\s*(?:''|""|\x60\x60)(?=\s*(?:,|$))/.test(args))return match
    return /\.\.\.|[()]/.test(args)?match:''
  })
  return /\btools\.|\b(?!text\b|all\b|map\b|log\b|stringify\b|await\b)\w+\s*\(|\bnew\b/.test(rest)?'mixed':'poll'
}
function unchanged(body){
  const marker='\nOutput:\n',index=body.indexOf(marker)
  if(index<0)return false
  const payload=body.slice(index+marker.length).trim()
  if(!payload)return body.startsWith('Script running with cell ID')
  // Several text() calls can concatenate flat records without a separator.
  const records=payload.match(/\{[^{}]*\}\s*/g)
  try{return records?.join('')===payload&&records.every(line=>{
    const item=JSON.parse(line)
    return item.session_id!=null&&item.exit_code==null&&item.output===''
  })}catch{return false}
}
function classify(call){
  const label=action(call),body=call?.body??''
  const pure=label==='wait'||label==='poll'
  const running=body.startsWith('Script running with cell ID')
  const session=/"session_id"\s*:\s*\d+/.test(body)
  const handoff=label==='wait'&&/^Script completed/.test(body)&&(session||/\nOutput:\n\s*\d+\s*$/.test(body))
  const pending=pure&&(running||label==='poll'&&session)
  const extraPayload=call?.outputs.some(y=>y!==call.primary&&y.body.trim())
  return {action:label,pure:+pure,pending:+pending,empty:+(pending&&!extraPayload&&unchanged(body)),handoff:+handoff,
    seconds:call?round((call.end-call.ms)/1000):0}
}
function traceFor(dir){
  const file=dir+'/calls.jsonl',trace=existsSync(file)?lines(file):[]
  const calls=trace.filter(x=>x.type==='call'),outputs=trace.filter(x=>x.type==='output')
  const out=Map.groupBy(outputs,x=>x.id)
  check(out.size===calls.length&&(fifteen||calls.length===outputs.length),'调用 / 返回数或 ID 不符')
  return calls.map((c,i)=>{
    const records=out.get(c.id)
    check(c.id&&records&&integer(c.ms)&&records.every(y=>integer(y.ms)&&c.ms<=y.ms),
      '调用 #'+(i+1)+' ID 或时间不符')
    out.delete(c.id)
    check(typeof c.code==='string'&&records.every(y=>typeof y.body==='string'&&Buffer.byteLength(y.body)===y.bytes),
      '调用 #'+(i+1)+' 源码缺失或输出截断')
    check(!c.code.includes('\0')&&records.every(y=>!y.body.includes('\0')),'工具文本含 NUL，计数器无法分段')
    // notify() may precede or follow the normal Code Mode response for the same ID.
    const primary=records.find(y=>/^Script (?:running with cell ID|completed|failed|terminated)\b/.test(y.body))??records[0]
    return {...c,outputs:records,primary,body:primary.body,end:primary.ms}
  })
}

function inspect(t){
  const {log,variant,suite}=t
  const dir=read(log).trimStart().split(/\s/,1)[0]
  check(trialPattern.test(dir),'无有效 trial'+study+' 目录名')
  t.dir=dir
  const events=lines(dir+'/events.jsonl'),by=k=>events.filter(x=>x[1]===k),first=k=>by(k)[0]?.[2]
  const notifications=by('usage'),turn=by('turn'),stage=by('stage'),exit=by('exit').at(-1)
  // A reconnect can re-emit the identical nonzero cumulative+last pair.
  // Keep a count and still require exact reconciliation and call alignment.
  const usage=seventeen?notifications.filter((x,i,a)=>!i||!x[3]?.totalTokens||
    JSON.stringify(x.slice(2))!==JSON.stringify(a[i-1].slice(2))):notifications
  if(seventeen)t.repeatedUsage=notifications.length-usage.length
  t.observed=usage.length
  t.errors=by('error').length
  t.warnings=by('warning').length
  reconcile(usage)
  t.observedUSD=usage.length?metrics(usage.at(-1)[2]).usd:0
  if(by('timeout').length||!exit||exit[2]!==0||turn.some(x=>x[2]!=='completed')){
    t.status='interrupted'
    throw Error(by('timeout').length?'超时':!exit?'缺少退出记录，可能尚在运行':'exit='+exit[2]+'，turn='+(turn.at(-1)?.[2]??'未开始'))
  }
  check(first('variant')===variant&&by('variant')[0][3]===suite,'文件名与组别或题目不符')
  const ready=by('ready')[0]
  check(ready?.[2]==='gpt-6.3-astra'&&ready[3]==='workspaceWrite'&&ready[4]==='never'&&
    (ready[6]??[]).length===0,'模型、工作区、审批或继承指令不符')
  check(first('ordinary')===true&&first('provider')==='openai'&&first('auth')==='chatgpt'&&
    /[\\/]codex\.exe$/i.test(first('setup'))&&!by('wire').length,'非普通 Codex / ChatGPT 会话')
  check(by('probe').some(x=>x[2]==='mxc')&&first('sandbox')==='mxc','MXC 条件不符')
  check(!by('unexpected approval').length,'出现意外审批')
  const tools=variant==='none'?[]:['glob','grep','inspect_local_file','replace',...(variant==='pre'?[]:['run'])]
  check(Array.isArray(first('tools'))&&first('tools').slice().sort().join()===tools.join(),'FastCtx 工具清单不符')
  const idle=fifteen&&suite==='idle'
  check(stage.length===1&&turn.length===(idle?2:1)&&stage[0][2]===1&&usage.length>0,'任务回合数或 usage 不符')
  const start=+stage[0][0],end=+turn.at(-1)[0]
  check(end>=start&&usage.every(x=>+x[0]>=start&&+x[0]<=end),'usage 与任务时间不符')
  t.wallSec=round(end-start)
  const verify=by('verification')
  check(verify.length===1&&verify[0][2]===1&&typeof verify[0][3]?.pass==='boolean'&&
    !by('verificationError').length&&!by('testError').length,'缺少有效验证或验证程序异常')
  t.passed=+verify[0][3].pass
  t.tree=first('project')
  check(typeof t.tree==='string'&&t.tree.length,'缺少项目版本')
  t.guide=read(dir+'/guide.md')
  if(seventeen){
    check(integer(first('seed')),'缺少随机种子')
    check(!by('telemetryError').length,'非完整的调度记录')
    if(variant!=='none')check(first('parallel')===(variant!=='pre'),'并行设置与实验要求不符')
    t.seed=first('seed')
    const digest=v=>createHash('sha256').update(v).digest('hex')
    t.promptHash=digest(read(dir+'/prompt.txt'))
    t.declarationHash=digest(t.guide)
  }
  check(!t.guide.includes('\0'),'声明含 NUL')
  const calls=traceFor(dir)
  if(idle){
    const events=by('wakeReady').map(([time,,thread,source,name])=>[time,thread,source,name]).concat(by('idleEvent'))
    check(calls.length===2&&usage.length===4&&by('idleInput').length===1&&events.length===1,'跨回合诊断未对齐')
    check(calls[0].end<=turn[0][0]*1000+100&&calls[1].ms>=turn[0][0]*1000-100,'跨回合调用顺序不符')
    t.passed=+gradeIdle(dir+'/project').pass
    const [,,source,name]=events[0],body=first('wakePayload')??(source==='bg'?'bg("receipt") ready':'command session '+name+' exited')
    calls[0].outputs.push({ms:Math.round(by('idleInput')[0][0]*1000),bytes:Buffer.byteLength(body),body})
    calls.splice(1,0,null) // First turn's final answer, followed by the resume.
  }
  check(calls.length+1===usage.length,'usage '+usage.length+' 次，调用 '+calls.length+' 次，无法逐步对齐')
  for(const [i,c] of calls.entries()){
    if(!c)continue
    const prev=i?+usage[i-1][0]:start
    check(c.ms>=prev*1000-100&&c.ms<=usage[i][0]*1000+100&&c.outputs.every(y=>y.ms<=end*1000+100),
      '调用 #'+(i+1)+' 时间与 usage 不符')
  }
  const deliveries=by('delivery')
  t.deliveries=deliveries.length
  for(const kind of ['done','error','progress','ready'])t['delivery_'+kind]=deliveries.filter(x=>x[4]===kind).length
  check(deliveries.every(x=>['done','error','progress','ready'].includes(x[4])&&integer(x[5])),'捎带事件类型或字节数无效')
  t.deliveryBytes=deliveries.reduce((n,x)=>n+x[5],0)
  t.etas=by('eta').length
  t.probes=by('probe').filter(x=>x[2]!=='mxc').length
  if(fifteen){
    const bg=by('bg')
    for(const op of bgOps)t['bg_'+op]=bg.filter(x=>x[2]===op).length
    t.schedules=by('schedule').length
  }
  Object.assign(t,{calls,usage,status:'complete'})
}

const attempts=[],selected=new Map(),issues=[]
for(const log of readdirSync('.').filter(x=>x.startsWith('ptc'+study+'-')&&x.endsWith('.log')).sort(natural)){
  const parts=log.match(/^ptc\d+-([a-zA-Z0-9_]+?)(?:r(\d+))?-([\w-]+)-(\w+)\.log$/)
  if(!parts){issues.push({log,reason:'日志名格式不符'});continue}
  const [,batch,retry,suite,variant]=parts
  if(fifteen&&!batches&&batch==='idle')continue // Separate multi-turn diagnostic.
  if(batches&&!batches.includes(batch)||requested&&!requested.includes(variant))continue
  const t={log,batch,retry:+(retry??0),suite,variant,status:'invalid'}
  attempts.push(t)
  try{inspect(t)}catch(e){t.reason=e.message;continue}
  const key=[batch,suite,variant].join('/')
  const old=selected.get(key)
  if(old){
    const [keep,drop]=t.retry>=old.retry?[t,old]:[old,t]
    drop.status='superseded'
    drop.reason='已由 '+keep.log+' 替代'
    selected.set(key,keep)
  }else selected.set(key,t)
}
const variants=unique(requested??[...order.filter(v=>attempts.some(t=>t.variant===v)),...attempts.map(t=>t.variant)])
const sessions=[...selected.values()].sort((a,b)=>natural(a.batch,b.batch)||natural(a.suite,b.suite)||
  variants.indexOf(a.variant)-variants.indexOf(b.variant))
const block=t=>t.batch+'/'+t.suite
const paired=new Set()
for(const suite of unique(sessions.map(t=>t.suite))){
  const trees=unique(sessions.filter(t=>t.suite===suite).map(t=>t.tree))
  if(trees.length>1&&!seventeen)issues.push({log:suite,reason:'存在不同项目版本，请按批次核对'})
}
for(const key of unique(attempts.map(block))){
  const items=sessions.filter(x=>block(x)===key)
  const missing=variants.filter(v=>!items.some(t=>t.variant===v))
  if(missing.length)issues.push({log:key,reason:'缺少完整组 '+missing.join(', ')})
  const mismatch=unique(items.map(t=>t.tree)).length>1||seventeen&&(
    unique(items.map(t=>t.promptHash)).length>1||unique(items.map(t=>t.seed)).length>1||
    unique(items.filter(t=>!['none','pre'].includes(t.variant)).map(t=>t.declarationHash)).length>1)
  if(mismatch)issues.push({log:key,reason:'项目版本不同，排除配对'})
  if(!missing.length&&!mismatch&&variants.length>1)paired.add(key)
}
for(const batch of batches??[])if(!attempts.some(t=>t.batch===batch))issues.push({log:batch,reason:'未找到批次'})
for(const t of attempts){
  if(t.reason)issues.push({log:t.log,reason:t.reason})
  else if(t.errors)issues.push({log:t.log,reason:'已完成，期间记录 '+t.errors+' 条 error'})
}

const identity=t=>({batch:t.batch,suite:t.suite,variant:t.variant,retry:t.retry,dir:t.dir,
  ...(seventeen?{seed:t.seed,promptHash:t.promptHash,declarationHash:t.declarationHash}:{})})
const sizes=count(sessions.flatMap(t=>[t.guide,...t.calls.filter(Boolean).flatMap(c=>[c.code,...c.outputs.map(y=>y.body)])]))
const outputRows=[]
let cursor=0
for(const t of sessions){
  t.guideTokens=sizes[cursor++]
  t.rows=t.usage.map((event,i)=>{
    const call=t.calls[i]
    const step={...identity(t),step:i+1,callId:call?.id}
    const source=call?sizes[cursor++]:0
    let returned=0,extraOutputs=0,extraReturned=0
    for(const [j,y] of (call?.outputs??[]).entries()){
      const tokens=sizes[cursor++],extra=y!==call.primary
      returned+=tokens
      if(extra){extraOutputs++;extraReturned+=tokens}
      if(fifteen)outputRows.push({...step,ordinal:j+1,ms:y.ms,extra:+extra,bytes:y.bytes,tokens})
    }
    return {...step,...classify(call),...metrics(event[3],source,returned),
      ...(fifteen?{extraOutputs,extraReturned,extraReturnedUSD:round(extraReturned*8e-6)}:{})}
  })
}
check(cursor===sizes.length,'计数器结果未对齐')
const fields=Object.keys(metrics({inputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,
  outputTokens:0,reasoningOutputTokens:0,totalTokens:0}))
const aggregate=(rows,keys)=>Object.fromEntries(keys.map(k=>[k,sum(rows,k)]))
const waitFields=['pure','pending','empty','handoff','seconds']
const sessionFields=['passed','wallSec','deliveries','delivery_done','delivery_error','delivery_progress',
  'delivery_ready','deliveryBytes','etas','probes']
if(fifteen){
  fields.push('extraOutputs','extraReturned','extraReturnedUSD')
  sessionFields.push(...bgOps.map(op=>'bg_'+op),'schedules')
}
function summarize(items){
  const rows=items.flatMap(t=>t.rows),waits=rows.filter(r=>r.pure),empty=waits.filter(r=>r.empty)
  return {n:items.length,...aggregate(items,sessionFields),...aggregate(rows,fields),
    waits:waits.length,cells:waits.filter(r=>r.action==='wait').length,polls:waits.filter(r=>r.action==='poll').length,
    pending:sum(waits,'pending'),empty:empty.length,handoff:sum(waits,'handoff'),
    waitSec:sum(waits,'seconds'),waitUSD:sum(waits,'usd'),emptySec:sum(empty,'seconds'),emptyUSD:sum(empty,'usd')}
}
const details=sessions.map(t=>({...identity(t),tree:t.tree,guide:t.guideTokens,paired:+paired.has(block(t)),...summarize([t])}))
const groups=[],actions=[]
function add(group,items,batch='',suite=''){
  for(const variant of variants){
    const subset=items.filter(t=>t.variant===variant)
    if(!subset.length)continue
    const key={group,batch,suite,variant}
    groups.push({...key,...summarize(subset)})
    const rows=subset.flatMap(t=>t.rows)
    for(const label of [...unique(rows.map(r=>r.action)),'allWait','emptyWait']){
      const part=rows.filter(r=>label==='allWait'?r.pure:label==='emptyWait'?r.empty:r.action===label)
      actions.push({...key,action:label,...aggregate(part,[...waitFields,...fields])})
    }
  }
}
const matched=sessions.filter(t=>paired.has(block(t)))
const upstream=matched.filter(t=>['scheme','sqlglot','arc','chess'].includes(t.suite))
add('upstream',upstream)
add('paired',matched)
add('all',sessions)
for(const batch of unique(sessions.map(t=>t.batch))){
  add('batch',sessions.filter(t=>t.batch===batch),batch)
  add('batchPaired',matched.filter(t=>t.batch===batch),batch)
}
for(const suite of unique(sessions.map(t=>t.suite))){
  add('suite',sessions.filter(t=>t.suite===suite),'',suite)
  add('suitePaired',matched.filter(t=>t.suite===suite),'',suite)
}
const audit=attempts.map(t=>({...identity(t),log:t.log,status:t.status,reason:t.reason,passed:t.passed,
  observed:t.observed,observedUSD:t.observedUSD,errors:t.errors,warnings:t.warnings,
  ...(seventeen?{repeatedUsage:t.repeatedUsage}:{})}))
function csv(name,rows){
  const keys=Object.keys(rows[0]??{})
  const fmt=x=>typeof x==='string'?'"'+x.replaceAll('"','""')+'"':x??''
  const lines=[keys.join(','),...rows.map(r=>keys.map(k=>fmt(r[k])).join(','))]
  writeFileSync(prefix+name+'.csv',lines.join('\n')+'\n')
}
csv('sessions',details)
csv('steps',sessions.flatMap(t=>t.rows))
if(fifteen)csv('outputs',outputRows)
csv('summary',groups)
csv('actions',actions)
csv('attempts',audit)
writeFileSync(prefix+'account.json',JSON.stringify({variants,groups,actions,details,attempts:audit,issues},null,2)+'\n')

const dollars=x=>'$'+x.toFixed(7)
const rate=(x,k)=>x[k]+' / '+dollars(x[k==='total'?'usd':k+'USD'])
const report=['# PTC'+study+' · 任务、等待与用量','',
  '纳入 '+sessions.length+' 个完整会话，覆盖 '+paired.size+' 个完整配对。组别为 '+(variants.join('、')||'无')+'。共检查 '+attempts.length+' 份尝试记录。','',
  '同批次同题每组取重试编号最大的完整会话，验证失败仍计入。配对要求各组齐全且项目版本相同。墙钟秒从任务开始到模型结束，分组时间为各会话之和，排除启动和外部验证。','',
  '用量格为 token / USD。沿用 PTC12 每百万普通输入 8、缓存写入 10、缓存读取 0.40、输出 40 美元的估价。总输入包含普通输入和缓存读写，总量包含输入与输出。推理属于输出。','',
  '工具返回按一次普通输入估价，调用源码按一次输出估价，均由 ptc_counter 用 o200k_base 逐条计数，已与主线程用量重叠。捎带内容随完整工具返回计一次。','',
  '纯等待包括未请求终止的 wait 和仅轮询进程的空输入 write_stdin，按源码近似分类。空等指仍运行且未给出新输出或新句柄。等待秒为调用至返回的时间，等待费用是生成该调用的整次模型请求估价，已计入总额。','']
if(seventeen)report.push('本表只计算主模型。配对另核对提示、种子和调度组的声明。Luna 预判与端到端合计见 stats17.mjs 输出。','')
if(fifteen)report.push('同一调用 ID 的多条返回分别计数，合计归入原调用的工具返回。以 Code Mode 的 Script 状态行为主返回，无匹配时取首条。额外返回单列，已含在工具返回中，不增加模型请求或延长调用时间。逐条记录见 '+prefix+'outputs.csv。','')
function table(headers,rows){
  report.push('| '+headers.join(' | ')+' |','|---|'+'---:|'.repeat(headers.length-1))
  for(const row of rows)report.push('| '+row.join(' | ')+' |')
  report.push('')
}
if(sessions.some(t=>t.suite==='idle'))report.push('跨回合诊断按当前验收器重读两次最终答复、原始 stdout 和回执。将驱动程序按完成事件构造的 job_complete 正文计作第一次调用的额外返回，时间来自 idleInput，精度 0.1 秒。','')
function section(title,rows,label=x=>x.variant){
  if(!rows.length)return
  report.push('## '+title,'')
  table(['组','通过 / 总数','请求','墙钟秒','总量 / USD','纯等待','等待秒','等待 USD','空等','空等秒','空等 USD','捎带'],
    rows.map(x=>[label(x),x.passed+' / '+x.n,x.requests,x.wallSec,rate(x,'total'),x.waits,x.waitSec,dollars(x.waitUSD),
      x.empty,x.emptySec,dollars(x.emptyUSD),x.deliveries]))
  table(['组','普通输入','缓存写入','缓存读取','总输入','输出'],
    rows.map(x=>[label(x),...['plain','write','cached','input','output'].map(k=>rate(x,k))]))
  table(['组','推理','工具返回','调用源码','wait','poll','仍在运行','移交进程','捎带完成 / 错误 / 进展 / 就绪'],
    rows.map(x=>[label(x),...['reasoning','returned','source'].map(k=>rate(x,k)),x.cells,x.polls,x.pending,x.handoff,
      [x.delivery_done,x.delivery_error,x.delivery_progress,x.delivery_ready].join(' / ')]))
  if(fifteen)table(['组','额外返回条数','额外返回 token / USD','后台启动 / 结束 / 等待 / 取消','调度次数'],
    rows.map(x=>[label(x),x.extraOutputs,rate(x,'extraReturned'),bgOps.map(op=>x['bg_'+op]).join(' / '),x.schedules]))
}
section(seventeen?'上游原题配对':'上游原题配对（Scheme 与 SQLGlot）',groups.filter(x=>x.group==='upstream'))
section('配对合计（含受控任务）',groups.filter(x=>x.group==='paired'))
if(sessions.length!==matched.length)section('全部完整会话',groups.filter(x=>x.group==='all'))
if(unique(sessions.map(t=>t.batch)).length>1)
  section('分批次合计',groups.filter(x=>x.group==='batch'),x=>x.batch+' / '+x.variant)
function waitSection(group){
  const waits=actions.filter(x=>x.group===group&&['wait','poll','allWait','emptyWait'].includes(x.action))
  if(!waits.some(x=>x.requests))return
  report.push('## '+(group==='upstream'?'上游原题':matched.length?'配对':'全部完整会话')+' · 纯等待用量','',
    '纯等待合计包含 wait 和 poll，空等是其中的子集。各列按生成调用的请求汇总。','')
  const labels={wait:'wait',poll:'poll',allWait:'纯等待合计',emptyWait:'其中空等'}
  const name=x=>x.variant+' / '+labels[x.action]
  table(['组 / 分类','请求','调用秒','普通输入','缓存写入','缓存读取','总输入'],
    waits.map(x=>[name(x),x.requests,x.seconds,...['plain','write','cached','input'].map(k=>rate(x,k))]))
  table(['组 / 分类','输出','推理','总量 / USD','工具返回','调用源码'],
    waits.map(x=>[name(x),...['output','reasoning','total','returned','source'].map(k=>rate(x,k))]))
}
if(upstream.length)waitSection('upstream')
waitSection(matched.length?'paired':'all')
for(const suite of unique(details.map(t=>t.suite)))section(suite,details.filter(t=>t.suite===suite),x=>x.batch+' / '+x.variant)
if(issues.length){
  report.push('## 异常与重复尝试','')
  table(['日志或批次 / 题目','情况'],issues.map(x=>[x.log,x.reason.replaceAll('|','\\|').replaceAll('\n',' ')]))
}
writeFileSync(prefix+'tokens.md',report.join('\n')+'\n')
for(const x of issues)console.warn(x.log,x.reason)
console.log('完整会话',sessions.length,'配对',paired.size,'尝试',attempts.length)
console.table(groups.filter(x=>x.group==='paired'||x.group==='all')
  .map(({group,variant,passed,n,requests,wallSec,usd,waits,empty,deliveries})=>({group,variant,passed,n,requests,wallSec,usd,waits,empty,deliveries})))
if(!sessions.length)process.exitCode=1
