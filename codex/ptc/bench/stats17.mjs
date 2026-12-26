// Run after stats14.mjs with PTC_STUDY=17. Use its validated per-request
// ledger. Keep auxiliary calls separate from the primary action counts.
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {metrics} from './usage.mjs'
import {controlled,natural,upstream,campaigns,field,memory} from './study17.mjs'
import assert from 'node:assert/strict'

const prefix=process.argv[2]??'ptc17-'
assert.match(prefix,/^ptc17-(?:[\w-]+-)?$/)
const read=path=>readFileSync(path,'utf8')
const lines=path=>read(path).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const account=JSON.parse(read(prefix+'account.json'))
const round=n=>+n.toFixed(7)
const sum=(rows,key)=>round(rows.reduce((n,row)=>n+row[key],0))
const empty=metrics({inputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,outputTokens:0,reasoningOutputTokens:0,totalTokens:0})
empty.requests=0
const totals=rows=>Object.fromEntries(Object.keys(empty).map(k=>[k,sum(rows,k)]))
const median=a=>a.length?(a.sort((x,y)=>x-y),round((a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2)):null
const type=s=>controlled.includes(s)?'controlled':natural.includes(s)?'natural':upstream.includes(s)?'upstream':campaigns.includes(s)?'campaign':field.includes(s)?'field':memory.includes(s)?'memory':'development'
const cases=[],candidates=[]
// A session may reject a completed review before the forecast reaches
// telemetry (e.g. an unexpected tool). Charge it once from the independent
// ledger. The multiset check also detects missing or replayed usage.
function reconcile(events,forecasts){
  const paths=new Set(events.filter(e=>e[1]==='forecastDir').map(e=>e[2]))
  const records=[]
  for(const dir of paths){
    assert.match(dir,/^review16-[\w-]+$/)
    const path=dir+'/reviews.jsonl'
    if(existsSync(path))records.push(...lines(path))
  }
  const charges=records.map(r=>{
    assert.ok(r.model==='gpt-6-luna'&&r.sandbox==='workspaceWrite'&&r.approval==='never')
    assert.ok(!r.tools||!r.valid,'review using tools cannot decide')
    return metrics(r.usage)
  })
  const unmatched=records.slice()
  for(const f of forecasts){
    assert.ok(f.model==='gpt-6-luna'&&f.sandbox==='workspaceWrite'&&f.approval==='never'&&!f.tools)
    const i=unmatched.findIndex(r=>JSON.stringify(metrics(r.usage))===JSON.stringify(metrics(f.usage)))
    assert.ok(i>=0,'forecast not found in review ledger')
    unmatched.splice(i,1)
  }
  assert.ok(unmatched.every(r=>!r.valid),'unaccounted valid review')
  return {aux:totals(charges),recovered:unmatched.length,reviewTools:sum(records,'tools')}
}
for(const d of account.details){
  const {batch,suite,variant,dir,seed}=d
  const events=lines(dir+'/events.jsonl'),by=k=>events.filter(e=>e[1]===k)
  const grade=by('verification')[0][3]
  const trace=lines(dir+'/calls.jsonl'),all=k=>trace.filter(x=>x.type===k)
  const forecasts=all('forecast'),choices=all('policy'),calls=all('call')
  const group=type(suite)
  const identity={group,batch,suite,seed,variant,paired:d.paired,trial:dir}
  const host=all('host').filter(h=>h.kind==='candidate')
  const {aux,recovered,reviewTools}=reconcile(events,forecasts)
  const starts=all('forecastStart')
  // Resolve the decision the host actually applied. A timeout, a local
  // abstention and a preflight miss can each return immediately without
  // employing a semantic prediction.
  const reviews=by('review').map(r=>{
    const c=choices.find(x=>x.source===r[2]&&x.owner===r[3])
    const fallback=r[4]==='fallback'||!c||!!c.abstained||
      !!c.forecast&&!['JOIN','CHECK','EARLY'].includes(c.forecast)
    return {source:r[2],owner:r[3],decision:r[4],elapsed:r[5],choice:c,fallback}
  })
  const effective=reviews.filter(r=>!r.fallback)
  const used=new Set(effective.filter(x=>x.choice.number).map(x=>x.choice.number))
  const forecastMs=forecasts.map(x=>x.elapsed)
  const usedLeads=choices.filter(x=>Number.isFinite(x.leadMs)).map(x=>x.leadMs)
  const main=totals([d])
  let repeat=0,early=0,carried=0
  const released=new Set()
  for(const h of host){
    const wait=calls.findLast(x=>x.ms<=h.ms&&x.name==='wait'&&String(JSON.parse(x.code).cell_id)===h.owner)
    const out=wait&&trace.find(x=>x.id===wait.id&&x.type==='output'&&x.ms>=h.ms-1&&/^Script /.test(x.body))
    const next=wait&&calls[calls.indexOf(wait)+1]
    const yielded=out?.body.startsWith('Script running with cell ID')
    const wake=by('wake').some(x=>x[2]===h.source&&x[3]===h.owner&&Number(x[0])*1000>=h.ms-1&&Number(x[0])*1000<=(out?.ms??h.ms)+1)
    const choice=choices.find(x=>x.source===h.source&&x.owner===h.owner&&x.ms>=h.ms&&x.ms<=(out?.ms??h.ms))
    const review=reviews.find(r=>r.source===h.source&&r.owner===h.owner)
    const again=!!(yielded&&next?.name==='wait'&&String(JSON.parse(next.code).cell_id)===h.owner&&!JSON.parse(next.code).terminate)
    if(wake&&yielded&&!released.has(wait.id)){
      early++
      repeat+=+again
      released.add(wait.id)
    }
    const merged=!!(out&&!yielded&&out.body.includes('[cell '+h.source+' '))
    carried+=+merged
    candidates.push({...identity,ms:h.ms,kind:h.kindOfResult,source:h.source,owner:h.owner,
      returned:out?.ms,delay:out?out.ms-h.ms:null,wake,merged,again,
      policy:choice?.label,score:choice?.score,forecast:choice?.forecast,leadMs:choice?.leadMs,
      fallback:review?.fallback,review:review?.decision,elapsed:review?.elapsed})
  }
  // Each controlled trial has one normative decision. Multi-stage campaigns
  // supply a separate record for every attempted stage and for missing ones.
  const episodes=group==='controlled'?[{phase:'only',label:grade.required?'wake':'merge',
    action:!!grade.action,gap:grade.gap,lead:grade.lead,lag:grade.lag}]:grade.episodes??[]
  const relevant=episodes.filter(x=>x.label==='wake'&&(group!=='field'||x.eligible))
  cases.push({...identity,pass:d.passed,wallSec:d.wallSec,guide:d.guide,tree:d.tree,promptHash:d.promptHash,
    main,aux,all:totals([main,aux]),waits:d.waits,empty:d.empty,waitSec:d.waitSec,deliveries:d.deliveries,
    candidate:host.length,ordinary:host.filter(h=>h.kindOfResult==='done'&&h.source!==h.owner&&!h.unsuccessful&&h.input).length,
    early,repeat,carried,choices:choices.length,planned:starts.length,forecastMs,usedLeads,recovered,reviewTools,
    forecastsUsed:used.size,forecastErrors:starts.length-forecasts.filter(x=>x.valid).length,
    scheduled:by('schedule').filter(e=>e[4]>0).length,actualDecisions:effective.length,
    fallbacks:reviews.length-effective.length,
    late:forecasts.filter(f=>f.late).length,localSelectUs:choices.map(c=>c.costUs).filter(Number.isFinite),
    wakeChoices:choices.filter(x=>x.label==='wake').length,
    opportunities:relevant.length,met:relevant.filter(x=>group==='field'?x.earlyAction:x.action).length,
    protocol:grade.protocol,gapValid:grade.gapValid,episodes,
    overlapMs:grade.overlapMs,lagMs:grade.lagMs,modelHash:by('frozen')[0]?.[2]})
}
const groups=[]
const groupNames={development:'已知任务',controlled:'单阶段控制',natural:'自由工作流',upstream:'上游原题',campaign:'多阶段控制',field:'自由条件任务',memory:'需要上一步状态'}
for(const [group,title] of Object.entries(groupNames)){
  const set=cases.filter(r=>r.group===group&&r.paired)
  if(!set.length)continue
  for(const variant of account.variants){
    const subset=set.filter(r=>r.variant===variant)
    if(!subset.length)continue
    const keys=['pass','wallSec','waits','empty','waitSec','candidate','early','repeat','carried','choices','planned',
      'forecastsUsed','forecastErrors','scheduled','wakeChoices','opportunities','met','actualDecisions','fallbacks','ordinary','late']
    groups.push({group,title,variant,n:subset.length,...Object.fromEntries(keys.map(k=>[k,sum(subset,k)])),
      ...Object.fromEntries(['main','aux','all'].map(k=>[k,totals(subset.map(r=>r[k]))])),
      forecastP50:median(subset.flatMap(r=>r.forecastMs)),leadP50:median(subset.flatMap(r=>r.usedLeads)),
      protocolMisses:subset.filter(r=>r.protocol===false).length,
      unplannedGaps:subset.reduce((n,r)=>n+Number(r.gapValid===false)+r.episodes.filter(e=>e.gapValid===false).length,0)})
  }
}
const out=['# PTC17 · 完整配对与调度行为','','只使用通过日志完整性校验且同批同题各组齐全的记录。未通过任务验收的会话照常计入。用量包括主模型与所有已返回用量的 Luna 请求，另列评审。未返回用量的尝试不能算作免费。模型秒从第一条任务请求到最终回答，排除外部验收。异步评审可与主模型重叠，post 在等待中发起，耗时不可相加。','',
  '每格为 token / USD。按每百万普通输入 $8、缓存读取 $0.40、缓存写入 $10、输出 $40 统一折算。此口径只为比较，不代表 Luna 实价或实际扣费。推理已计入输出。工具源码和返回用 o200k_base 按输出、普通输入价格估计，与总用量重叠。','']
const table=(header,rows)=>{
  out.push('| '+header.join(' | ')+' |','|---|'+'---:|'.repeat(header.length-1))
  for(const row of rows)out.push('| '+row.join(' | ')+' |')
  out.push('')
}
const money=v=>'$'+v.toFixed(7)
const token=(u,k)=>u[k]+' / '+money(u[k==='total'?'usd':k+'USD'])
for(const [group,title] of Object.entries(groupNames)){
  const rows=groups.filter(r=>r.group===group)
  if(!rows.length)continue
  out.push('## '+title,'')
  table(['组','通过','主请求','评审请求','模型秒','纯等待','空等','主模型合计','评审合计','端到端合计'],
    rows.map(r=>[r.variant,r.pass+'/'+r.n,r.main.requests,r.aux.requests,r.wallSec,r.waits,r.empty,...['main','aux','all'].map(k=>token(r[k],'total'))]))
  table(['组','普通完成 / 全部候选','ETA 合并尝试','策略命中 / 回退','早返','早返后原地再等','共同返回','采用评审 / 发起','无效 / 迟到','预判提前量中位 ms','赶上窗口 / 需要','未按启动协议 / 计时异常阶段'],
    rows.map(r=>[r.variant,r.ordinary+'/'+r.candidate,r.scheduled,r.actualDecisions+'/'+r.fallbacks,r.early,r.repeat,r.carried,r.forecastsUsed+'/'+r.planned,r.forecastErrors+'/'+r.late,r.leadP50??'—',r.opportunities?r.met+'/'+r.opportunities:'—',r.protocolMisses+'/'+r.unplannedGaps]))
  const data=rows.flatMap(r=>[[r.variant,r.all],...(r.aux.requests?[[r.variant+' 主',r.main],[r.variant+' 评审',r.aux]]:[])])
  table(['组','普通输入','缓存读','缓存写','输入合计','输出','其中推理','工具源码','工具返回'],
    data.map(([name,u])=>[name,...['plain','cached','write','input','output','reasoning','source','returned'].map(k=>token(u,k))]))
}
const incomplete=account.attempts.filter(r=>r.status!=='complete')
// Attempt overhead belongs to the campaign budget, never to a paired trial.
for(const a of incomplete){
  if(!a.observed||!a.dir||!existsSync(a.dir+'/calls.jsonl'))continue
  const trace=lines(a.dir+'/calls.jsonl')
  const usage=lines(a.dir+'/events.jsonl').filter(x=>x[1]==='usage')
  if(!usage.length)continue
  const calls=trace.filter(c=>c.type==='call').map(c=>c.code)
  const bodies=trace.filter(c=>c.type==='output').map(c=>c.body)
  const texts=[...calls,...bodies]
  const counts=texts.length?execFileSync(process.env.PTC_COUNTER,[],{
    input:texts.join('\0'),encoding:'utf8',windowsHide:true}).trim().split(/\s+/).map(Number):[]
  assert.equal(counts.length,texts.length)
  const add=items=>items.reduce((n,v)=>n+v,0)
  a.main={...metrics(usage.at(-1)[2],add(counts.slice(0,calls.length)),add(counts.slice(calls.length))),requests:a.observed}
  Object.assign(a,reconcile(lines(a.dir+'/events.jsonl'),trace.filter(c=>c.type==='forecast')))
  a.all=totals([a.main,a.aux])
}
out.push('## 口径和未配对记录','',
  '候选只记录装有观测桥的组在等待期间收到的公开事件。none 和 pre 无此观测，零计数不能解读为没有异步。额外策略按实际收到的评审决定计。早返要求宿主已发送唤醒且目标仍在运行。原地再等统计下一个调用又等待相同 cell。共同返回要求目标已结束且响应中带有另一 cell 的结果。错过窗口不自动归咎于调度。计时器校准使用独立作业。','',
  '检查 '+account.attempts.length+' 个尝试，完整 '+cases.length+' 个，配对 '+cases.filter(c=>c.paired).length+' 个，未配对的完整会话另见主账本。未完成或被替代 '+incomplete.length+' 个。','')
if(incomplete.length){
  table(['尝试','状态','已知主请求折算','已知评审折算','原因'],incomplete.map(x=>[x.log,x.status,x.main?money(x.main.usd):'—',x.aux?money(x.aux.usd):'—',String(x.reason).replaceAll('|','/')]))
  if(incomplete.some(x=>x.all))table(['未入配对','普通输入','缓存读','缓存写','输入合计','输出','其中推理','工具源码','工具返回','合计'],
    incomplete.filter(x=>x.all).flatMap(x=>['main','aux','all'].map(k=>[x.log+' '+k,
      ...['plain','cached','write','input','output','reasoning','source','returned','total'].map(j=>token(x[k],j))])))
}
const replayed=account.attempts.filter(x=>x.repeatedUsage||x.errors)
if(sum(cases,'recovered'))out.push('独立评审账本补回 '+sum(cases,'recovered')+' 次已返回用量但判断被拒的评审。评审调用工具 '+sum(cases,'reviewTools')+' 次，未用作决策，其用量已计入评审总计。工具源码和返回列只分析主模型。','')
if(replayed.length)table(['会话','重复的用量通知','错误事件'],replayed.map(x=>[x.log,x.repeatedUsage,x.errors]))
writeFileSync(prefix+'decisions.json',JSON.stringify({groups,cases,candidates,incomplete},null,2)+'\n')
writeFileSync(prefix+'decisions.md',out.join('\n')+'\n')
console.log('attempts',account.attempts.length,'complete',cases.length,'matched',cases.filter(c=>c.paired).length,
  'candidates',candidates.length,'policy',sum(cases,'choices'),'forecast',sum(cases,'planned'),'used',sum(cases,'forecastsUsed'))
console.log('issues',incomplete.filter(x=>!x.reason?.includes('尚在运行')).map(x=>[x.log,x.reason]))
