// Counterfactual retrieval stress, separate from live performance. The extra
// handoff is a delayed duplicate from the immediately preceding stage. It
// never comes from a later stage, another trial, or a hidden project file.
import {readFileSync,writeFileSync} from 'node:fs'
import {loadLink} from './link17.mjs'
import {loadPair} from './linkPair17.mjs'
import {projectSchema,condition} from './schema17.mjs'
import {taskText} from './strategy17.mjs'
import assert from 'node:assert/strict'
const [path,oldFile,newFile,out='ptc17-stress']=process.argv.slice(2)
const {tasks,batches}=JSON.parse(readFileSync(path,'utf8'))
const predictors={memory:loadLink(oldFile),validation:loadPair(newFile)}
const rows=[]
const fact=(s,key)=>{try{return JSON.parse(s)[key]}catch{return null}}
const embedded=(s)=>s&&typeof s==='object'&&!Array.isArray(s)
const matches=(e,s)=>{
  if(!embedded(e)||!embedded(s))return false
  const shared=Object.keys(e).filter(k=>Object.hasOwn(s,k)&&typeof e[k]==='string'&&e[k].length>0)
  return shared.length>0&&shared.every(k=>e[k]===s[k])
}
const pick={
  last:(_,history)=>history.at(-1),
  structured:(_,history)=>history.findLast(p=>embedded(fact(p,'state'))),
  entity:(event,history)=>{
    const hits=history.filter(p=>matches(fact(event,'data'),fact(p,'state')))
    return hits.length===1?hits[0]:undefined
  }
}
for(const [split,predict] of Object.entries(predictors)){
  for(const trial of Map.groupBy(batches[split],r=>r.suite+'/'+r.seed).values()){
    assert.deepEqual(trial.map(r=>r.phase),['close1','close2','close3'])
    for(const i of [1,2]){
      const {suite,previous,pending,event,prior,label}=trial[i]
      const stale=trial[i-1].prior
      const x={goal:taskText(tasks[suite]),previous,pending,event}
      // The reference is the current handoff before injecting clutter. Never
      // use the injected status or the expected decision to rank candidates.
      const sources={
        original:[prior],noise:[prior,'lint completed'],staleFirst:[stale,prior],
        staleLast:[prior,stale],missing:[stale]
      }
      for(const [scenario,history] of Object.entries(sources))for(const [method,select] of Object.entries(pick)){
        const selected=select(event,history)
        const answer=predict({...x,prior:selected})
        const bound=!answer.abstained
        rows.push({split,suite,scenario,method,correct:answer.label===label,
          bound,misbound:bound&&selected!==prior,fp:answer.label==='wake'&&label==='merge',
          fn:answer.label==='merge'&&label==='wake'})
      }
    }
  }
}
const totals=[]
const lines=['# PTC17 · 关联历史的干扰回放','',
  '离线干扰试验，未新增模型调用，各类 API、工具 token 和折算价均为零。使用 cutover、newsroom 的单条件规则及 lockfile、conservation 的双条件模型。每条会话只取第二、第三阶段，共 16 个原始决策。五个情形反复使用相同决策，不增加样本量。','',
  'original 保留原交接。noise 在其后插入无关文本。staleFirst 和 staleLast 分别在其前后插入上一个阶段已公开的交接副本。missing 只给旧交接，正确的新状态缺失。干扰由程序构造，线上没有这些额外消息。','',
  'last 取最后一条，structured 取最后一条具有 state 对象的消息。entity 要求前置状态和事件至少有一个同名非空字符串字段，并且这些字段全部相等，且只匹配一个候选。它适用于这里显式共享实体名的记录。同名字段在别的工作流中可能不是主键。','',
  '错绑表示使用旧实体做出了确定判断，即使方向碰巧正确也算。无匹配或模型拒判时立即交付。missing 的“正确”按缺失前的原任务要求计分，用于描述回退代价。','',
  '| 情形 | 选择 | 判断 / 总数 | 错绑 | 最终正确 | 误唤 | 漏唤 |','|---|---|---:|---:|---:|---:|---:|']
for(const group of Map.groupBy(rows,r=>r.scenario+'/'+r.method).values()){
  const {scenario,method}=group[0]
  const sum=k=>group.filter(r=>r[k]).length
  const u={scenario,method,n:group.length,bound:sum('bound'),misbound:sum('misbound'),correct:sum('correct'),FP:sum('fp'),FN:sum('fn')}
  totals.push(u)
  lines.push('| '+[scenario,method,u.bound+'/'+u.n,u.misbound,u.correct,u.FP,u.FN].join(' | ')+' |')
}
// Optional audit of conditions which did not vary in the live sample.
// Construct a truth table after fitting. Do not append it to the corpus.
const judgments=process.argv[6]
if(judgments){
  const reviews=readFileSync(judgments,'utf8').trim().split(/\r?\n/).map(JSON.parse)
  const flag=[false,true]
  const changes={
    cutover:r=>flag.map(live=>[{liveRevision:r.failedRevision+Number(!live)},{},live]),
    newsroom:()=>flag.flatMap(priority=>flag.map(legalHold=>[{legalHold},{priority},priority&&!legalHold])),
    conservation:r=>flag.flatMap(primary=>flag.map(shadeDown=>[{primaryProbe:r.probe+Number(!primary),shadeDown},{},primary&&!shadeDown])),
    lockfile:r=>flag.flatMap(matches=>flag.map(historical=>[{currentPin:matches?r.installed:r.registryHead,
      previousPin:historical?r.installed:r.registryHead},{},!matches]))
  }
  lines.push('','## 条件覆盖检查','',
    '固定第一条事件的实体，人工枚举版本是否相同、优先级与冻结状态、探头与遮光状态、锁定与历史版本是否匹配。这些是看过数据后设计的真值表，单独检查规则有没有忽略必要条件。没有重新请求模型或加入训练集。','',
    '本地列使用原有监督规则。Luna 列复用 32 次配对评审中的精简版规则，每个模板四条，报告在整张真值表上都答对的规则数。拒判回退到立即交付。','',
    '| 工作流 | 组合数 | 本地确定判断 | 本地误唤 | 本地漏唤 | Luna 全对规则 |','|---|---:|---:|---:|---:|---:|')
  for(const [suite,make] of Object.entries(changes)){
    const split=batches.memory.some(r=>r.suite===suite)?'memory':'validation'
    const r=batches[split].find(r=>r.suite===suite)
    const a=JSON.parse(r.event),b=JSON.parse(r.prior),goal=tasks[suite]
    const variants=make(a.data).map(([state,data,wake])=>{
      const x={goal:taskText(goal),previous:r.previous,pending:r.pending,
        event:JSON.stringify({...a,data:{...a.data,...data}}),
        prior:JSON.stringify({...b,state:{...b.state,...state,summary:'Status available.'}})}
      const p=projectSchema(goal,x,true)
      assert.equal(p.key,projectSchema(goal,r,true).key)
      return {wake,values:p.values,answer:predictors[split](x)}
    })
    const judge=reviews.filter(j=>j.focus&&j.suite===suite)
    const ok=judge.filter(j=>j.valid&&variants.every(v=>condition(j.rules,v.values)===v.wake))
    const n=f=>variants.filter(f).length
    lines.push('| '+[suite,variants.length,n(v=>!v.answer.abstained),n(v=>!v.wake&&v.answer.label==='wake'),
      n(v=>v.wake&&v.answer.label==='merge'),ok.length+'/'+judge.length].join(' | ')+' |')
  }
}
writeFileSync(out+'.md',lines.join('\n')+'\n')
writeFileSync(out+'.json',JSON.stringify(totals,null,2)+'\n')
for(const r of totals)console.log(r.scenario,r.method,r.bound,r.misbound,r.correct,r.FP,r.FN)
