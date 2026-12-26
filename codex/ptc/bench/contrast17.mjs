// Analyze actual randomized delivery and semantic policy opportunities.
// Use a full variant-matched ledger from stats17, including coin and flip.
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {extract} from './evidence17.mjs'
import {draw,taskText} from './strategy17.mjs'
import {createHash} from 'node:crypto'

const json=p=>JSON.parse(readFileSync(p,'utf8'))
const lines=p=>readFileSync(p,'utf8').trim().split(/\r?\n/).map(JSON.parse)
const key=r=>[r.batch,r.suite,r.seed,r.phase].join('/')
const median=a=>{
  a=a.filter(Number.isFinite).sort((x,y)=>x-y)
  if(!a.length)return null
  return Math.round((a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2)
}
const prefixes=process.argv.slice(3)
const out=process.argv[2]
assert.ok(out&&prefixes.length)
const episodes=[],excluded=[],assigned=[]
let expected=0
for(const p of prefixes){
  const ledger=json(p+'decisions.json')
  const cases=ledger.cases.filter(c=>c.paired&&['campaign','memory'].includes(c.group))
  assert.ok(cases.length)
  const steps=extract(cases.map(c=>({...c,dir:c.trial}))).rows
  for(const c of cases){
    const trace=lines(c.trial+'/calls.jsonl')
    const random=['coin','flip'].includes(c.variant)
    const task=taskText(readFileSync(c.trial+'/prompt.txt','utf8'))
    for(const [i,e] of c.episodes.entries()){
      const id={batch:c.batch,seed:c.seed,suite:c.suite,phase:e.phase,variant:c.variant,trial:c.trial}
      if(random){
        expected++
        const early=draw(task,c.seed,i+1)!==(c.variant==='flip')
        assigned.push({...id,early,label:e.label,pass:e.pass,correct:e.action,artifact:e.artifact,
          gapValid:e.gapValid,late:e.attempted&&!e.inWindow,inWindow:e.inWindow})
      }
      const rows=steps.filter(s=>s.trial===c.trial&&s.outcome.phase===e.phase)
      if(rows.length!==1){
        if(!['none','pre'].includes(c.variant))excluded.push({...id,reason:'evidence '+rows.length})
        continue
      }
      const s=rows[0],h=s.evidence
      const observed=ledger.candidates.find(z=>z.trial===c.trial&&z.ms===h.ms&&z.source===h.source&&z.owner===h.owner)
      assert.ok(observed&&s.outcome.label===e.label,'unaligned observation')
      const decision=trace.find(z=>z.type==='policy'&&z.ms>=h.ms&&z.source===h.source&&z.owner===h.owner)
      if(random){
        if(decision?.ordinal!==i+1||decision.propensity!==.5){
          excluded.push({...id,reason:'assignment missing or shifted'})
          continue
        }
        assert.equal(decision.label==='wake',assigned.at(-1).early)
      }
      const {goal,pending,event,previous}=s.stateful
      const fingerprint=createHash('sha256').update(JSON.stringify([goal,pending,event,previous])).digest('hex')
      const actionWithin=!!e.inWindow
      const direction=observed.wake?'wake':observed.merged?'merge':'other'
      episodes.push({...id,label:e.label,random,assignment:decision?.label,forecast:decision?.forecast,
        score:decision?.score,fallback:observed.fallback,fingerprint,direction,again:observed.again,deliveryMs:observed.delay,
        pass:e.pass,action:e.action,artifact:e.artifact,actionWithin,lag:e.lag,lead:e.lead,
        validPrior:e.stateValid,priorDelivered:!!e.stateEvidence?.output,late:e.attempted&&!e.inWindow})
    }
  }
}
const pairs=[]
for(const [id,g] of Map.groupBy(episodes.filter(e=>e.random),key)){
  const early=g.find(e=>e.assignment==='wake'),defer=g.find(e=>e.assignment==='merge')
  if(g.length!==2||!early||!defer||early.fingerprint!==defer.fingerprint||early.label!==defer.label){
    excluded.push({id,reason:'not a complementary pair with identical visible evidence'})
    continue
  }
  pairs.push({id,label:early.label,early,defer})
}
const groups=[]
for(const [label,g] of Map.groupBy(pairs,x=>x.label)){
  for(const arm of ['early','defer']){
    const items=g.map(x=>x[arm])
    groups.push({label,arm,n:g.length,early:items.filter(x=>x.direction==='wake').length,
      merged:items.filter(x=>x.direction==='merge').length,again:items.filter(x=>x.again).length,
      correct:items.filter(x=>x.action).length,timely:items.filter(x=>x.actionWithin).length,
      passed:items.filter(x=>x.pass).length,artifacts:items.filter(x=>x.artifact).length,
      late:items.filter(x=>x.late).length,p50Ms:median(items.map(x=>x.deliveryMs)),lag:median(items.map(x=>x.lag))})
  }
}
const policies=[]
for(const [name,all] of Map.groupBy(episodes.filter(x=>!x.random),x=>x.variant)){
  for(const [type,sample] of Map.groupBy(all,x=>x.suite)){
    const hit=(label,direction)=>sample.filter(x=>x.label===label&&x.direction===direction).length
    policies.push({name,type,n:sample.length,TP:hit('wake','wake'),FP:hit('merge','wake'),
      FN:hit('wake','merge'),TN:hit('merge','merge'),other:sample.filter(x=>x.direction==='other').length,
      defaulted:sample.filter(x=>x.fallback).length,
      conditional:sample.filter(x=>x.forecast==='CHECK').length,
      direct:sample.filter(x=>x.forecast==='EARLY'||x.forecast==='JOIN').length})
  }
}
for(const [id,g] of Map.groupBy(assigned,key)){
  assert.ok(g.length===2&&g[0].early!==g[1].early,'missing or duplicated assignment '+id)
}
const all=[]
for(const [name,g] of Map.groupBy(assigned,e=>e.label+'/'+(e.early?'early':'defer'))){
  all.push({name,n:g.length,...Object.fromEntries(['gapValid','inWindow','late','correct','artifact','pass'].map(k=>[k,g.filter(x=>x[k]).length]))})
}
writeFileSync(out+'.json',JSON.stringify({expected,groups,pairs,excluded,policies,episodes,all,assigned},null,2)+'\n')
const md=['# PTC17 · 同一决策的交付时间对照','',
  '按批次、任务、种子、阶段与规范化后的公开信息配对。每个可判断阶段预先抽一次签，另一条会话取相反策略。实际是否触发提前交付与分组分开核对。按原分配计分，保留迟交、错误与多余操作。','',
  '预期 '+expected+' 个随机化阶段，得到 '+pairs.length+' 对。主模型和辅助模型用量按整条轨迹计，见同批分项表。阶段共享前序产物，不假设各阶段统计独立。','',
  '| 条件 | 分配 | 数量 | 早返 | 合并 | 原地再等 | 及时动作 | 迟交 | 动作正确 | 产物正确 | 阶段通过 | 交付 p50 ms | 提交延迟 p50 ms |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
for(const g of groups)md.push('| '+[g.label,g.arm,g.n,g.early,g.merged,g.again,g.timely,g.late,g.correct,g.artifacts,g.passed,g.p50Ms??'—',g.lag??'—'].join(' | ')+' |')
md.push('','## 全部随机分配','',
  '按原定顺序统计所有阶段，包括计时异常或未进入预期等待的阶段。窗口内动作只说明提交时间，动作正确还要求选值和回执无误。阶段通过还要求计时有效。','',
  '| 条件与分配 | 数量 | 计时有效 | 及时动作 | 迟交 | 动作正确 | 产物正确 | 阶段通过 |',
  '|---|---:|---:|---:|---:|---:|---:|---:|')
for(const g of all)md.push('| '+[g.name,g.n,g.gapValid,g.inWindow,g.late,g.correct,g.artifact,g.pass].join(' | ')+' |')
md.push('','## 实际交付与业务规则','',
  '正例表示首份结果到达后有独立动作。误唤是提前交付了可以等待的结果，漏唤是延后了可行动的结果。缺少预判、超时及规则无法匹配均按回退计。CHECK 表示内容尚未确定时保留提前交付。','',
  '| 组 | 工作流 | 阶段 | TP | 误唤 | 漏唤 | TN | 未分类 | 明确预判 | CHECK | 回退 |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
for(const g of policies)md.push('| '+[g.name,g.type,g.n,g.TP,g.FP,g.FN,g.TN,g.other,g.direct,g.conditional,g.defaulted].join(' | ')+' |')
md.push('','## 排除项','')
if(!excluded.length)md.push('无。')
for(const x of excluded)md.push('- '+(x.id??key(x))+' '+(x.variant??'')+' '+x.reason)
writeFileSync(out+'.md',md.join('\n')+'\n')
console.log('randomized',expected,'pairs',pairs.length,'excluded',excluded.length)
for(const g of groups)console.log(g.label,g.arm,g.n,g.early,g.merged,g.again,g.correct,g.passed,g.p50Ms,g.lag)
