// Merge non-overlapping final ledgers only. Do not sum intermediate reports
// that contain repeated trials or per-view invoices that reuse reviewer calls.
import {readFileSync,writeFileSync} from 'node:fs'
import {metrics} from './usage.mjs'
import assert from 'node:assert/strict'
const groups=[
  ['dev','已知任务与冒烟',16],['cc','单阶段',84],['field','自由条件',28],
  ['freepair','自由工作流和上游题',56],['campaign','多阶段',44],
  ['memory','前置状态',52],['calibration','新题校准',12],['validation','新题验证',36],
  ['retire','后台完成标记',24]
]
const offline=[['blind','单阶段与多阶段'],['memory-blind','前置状态'],['schema-replay','字段投影']]
const read=path=>readFileSync(path,'utf8').trim()
const name=tag=>'ptc17-'+tag
const load=tag=>JSON.parse(read(name(tag)+'.json'))
const seen=new Set()
const unique=k=>{assert.ok(k&&!seen.has(k),'duplicated or missing trial');seen.add(k)}
const add=(rows,key)=>rows.reduce((n,r)=>n+r[key],0)
function total(rows){
  const sum=k=>add(rows,k)
  const u=metrics({inputTokens:sum('input'),cachedInputTokens:sum('cached'),cacheWriteInputTokens:sum('write'),
    outputTokens:sum('output'),reasoningOutputTokens:sum('reasoning'),totalTokens:sum('total')},sum('source'),sum('returned'))
  u.requests=sum('requests')
  for(const k of Object.keys(u))assert.ok(Math.abs(u[k]-sum(k))<1e-7,'ledger mismatch '+k)
  return u
}
const summaries=[],all=[],aborted=[],main=[],aux=[],replay=[],details=[],reviews=[]
const columns=['plain','cached','write','input','output','reasoning','source','returned','total']
const table=rows=>[
  '| 范围 | 请求 | 普通输入 | 缓存读 | 缓存写 | 输入 | 输出 | 其中推理 | 工具源码 | 工具返回 | 合计 |',
  '|---|'+'---:|'.repeat(10),
  ...rows.map(([label,u])=>'| '+[label,u.requests,...columns.map(k=>u[k]+' / $'+u[k==='total'?'usd':k+'USD'].toFixed(7))].join(' | ')+' |'),''
]
const split=[]
for(const [tag,title,count] of groups){
  const {cases,incomplete}=load(tag+'-decisions')
  const ledger=load(tag+'-account')
  assert.equal(cases.length,count,tag+' needs complete trials')
  assert.equal(cases.length+incomplete.length,ledger.attempts.length)
  assert.ok(['none','pre'].every(v=>ledger.variants.includes(v)))
  assert.ok(cases.every(r=>r.paired||tag==='dev'))
  const pairs=cases.filter(r=>r.paired)
  for(const r of [...cases,...incomplete]){
    unique(r.trial??r.dir)
    assert.ok(r.main&&r.aux&&r.all,'missing actual usage '+tag)
    assert.deepEqual(r.all,total([r.main,r.aux]))
    main.push(r.main)
    aux.push(r.aux)
    if(r.trial){
      assert.equal(r.planned,r.aux.requests,'unresolved review cost '+r.trial)
      all.push(r.all)
    }else aborted.push(r.all)
  }
  const u=total(cases.map(c=>c.all))
  summaries.push({tag,title,n:count,paired:pairs.length,passed:add(cases,'pass'),
    attempts:ledger.attempts.length,recovered:add(cases,'recovered'),repeatedUsage:ledger.attempts.reduce((n,r)=>n+(r.repeatedUsage??0),0),
    errors:add(ledger.attempts,'errors'),reviewTools:add(cases,'reviewTools'),usage:u})
  split.push([title+' '+count,u])
  const raw=read(name(tag)+'-decisions.md')
  const first=raw.indexOf('\n## ')
  assert.ok(first>0)
  details.push('## '+title,'',raw.slice(first+1).replace(/^## /gm,'### '),'')
  if(pairs.length!==count){
    const missed=cases.filter(c=>!c.paired)
    details.push('以下开发会话只有三个参考组，未进入七组对照。','',...table(missed.map(r=>[r.suite+' '+r.variant,r.all])))
  }
}
for(const [tag,title] of offline){
  const report=load(tag)
  assert.equal(report.usage.requests,new Set(report.keys).size)
  const hits=read(name(tag)+'.jsonl').split(/\r?\n/).map(JSON.parse)
  assert.equal(hits.length,report.keys.length)
  assert.deepEqual(hits.map(h=>h.key??h.name).sort(),report.keys.slice().sort())
  assert.deepEqual(report.usage,total(hits.map(h=>h.usage)))
  replay.push(report.usage)
  split.push(['离线评审 '+title,report.usage])
  reviews.push(read(name(tag)+'.md').replace(/^# .+/, '## '+title),'')
}
const result={summaries,complete:all.length,paired:add(summaries,'paired'),attempts:seen.size,
  main:total(main),online:total(aux),offline:total(replay),completed:total(all),incomplete:total(aborted),
  grand:total([...all,...aborted,...replay])}
assert.deepEqual(result.grand,total([result.main,result.online,result.offline]))
const docs=[
  '# PTC17 · 分项用量与调度行为','',
  '范围为本轮基准任务与专门的离线评审。已完成 '+all.length+' 个会话，其中 '+result.paired+' 个进入完整配对。另有 '+aborted.length+' 个中断尝试。以下合计包含未配对、被替代及评审失败但已返回用量的请求。研究过程中的对话与子代理不在任务用量中。','',
  '每格为 token / USD。普通输入、缓存读取、缓存写入、输出按每百万 $8、$0.40、$10、$40 统一折算，用于比较，实际扣费未知。推理计入输出。主模型工具源码和工具返回用 o200k_base 分别按输出和普通输入折算，已经与总量重叠。独立评审的内部工具不进入这两列。','',
  ...table([['主模型含中断',result.main],['在线评审含中断',result.online],['离线评审',result.offline],['总计',result.grand]]),
  '下表按不同实验拆分，任务行已含在线评审。','',...table([...split,['中断尝试',result.incomplete]]),
  '## 各组明细','',
  '下列组间比较只选日志完整、同批同题各组齐全的记录。未通过任务验收的会话照常计入。模型秒从首条任务请求算到最终回答，不含外部验收。异步评审可与主模型重叠，post 在等待中发起。评审的采用数按请求去重，一次生成的规则可以执行多次。','',
  ...details
]
writeFileSync('ptc17-usage.json',JSON.stringify(result,null,2)+'\n')
writeFileSync('ptc17-usage.md',docs.join('\n').trim()+'\n')
writeFileSync('ptc17-review.md',['# PTC17 · 离线 Luna 评审','',...reviews].join('\n').trim()+'\n')
console.log('tasks',result.complete,'matched',result.paired,'attempted',result.attempts,'usage',result.grand)
