// Audit supervision after collection. Never read a private trial or a model.
import {readFileSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {taskText} from './strategy17.mjs'
import {restore} from './evidence17.mjs'
import {represent} from './link17.mjs'
import {fitPair,predict} from './linkPair17.mjs'

const [prefix='ptc17-supervision',dir=fileURLToPath(new URL('./samples17/',import.meta.url))]=process.argv.slice(2)
const read=f=>readFileSync(join(dir,f),'utf8').trim()
const {tasks,batches}=JSON.parse(read('workflow.json'))
const all=read('outcomes.jsonl').split(/\r?\n/).map(JSON.parse)
const inputs=new Map()
for(const [name,items] of Object.entries(batches))for(const [i,row] of items.entries()){
  const {suite,previous,pending,event,prior,label}=row,original=tasks[suite]
  const input={goal:taskText(original),previous,pending,event,prior,etaMs:null}
  const key=JSON.stringify(restore(input,original))
  inputs.set(name+(i+1),{key,x:represent(input),label,suite})
}
assert.equal(new Set([...inputs.values()].map(r=>r.key)).size,inputs.size)
const rows=all.filter(o=>o.input).map(o=>{
  const {key,label,suite}=inputs.get(o.input)
  // Two channel fixtures swap inputs between seeds using identical prompts.
  assert.equal(tasks[o.suite],tasks[suite])
  assert.equal(o.target,label)
  assert.ok(['merge','wake'].includes(o.delivery))
  assert.equal(typeof o.waitedAgain,'boolean')
  assert.ok(o.validGap&&o.gapMs>0)
  return {...o,key}
})
const distinct=g=>new Set(g.map(o=>o.key)).size
const count=(g,test)=>g.filter(test).length
const fp=(r,v)=>v==='wake'&&r.target==='merge'
const fn=(r,v)=>v==='merge'&&r.target==='wake'
const act=r=>Number.isFinite(r.actionMs)&&r.actionMs<r.gapMs?'wake':'merge'
const rewait=r=>r.waitedAgain?'merge':'wake'
const proxies=[]
for(const [name,proxy] of [['窗口内启动',act],['未原地再等',rewait]])for(const delivery of ['wake','merge']){
  const group=rows.filter(o=>o.delivery===delivery)
  const errors=group.filter(r=>proxy(r)!==r.target)
  proxies.push({name,delivery,n:group.length,unique:distinct(group),bad:errors.length,affected:distinct(errors),
    fp:count(group,r=>fp(r,proxy(r))),fn:count(group,r=>fn(r,proxy(r)))})
}
const early=new Set(rows.filter(r=>r.delivery==='wake').map(r=>r.key))
const hidden=[...inputs].filter(([,o])=>!early.has(o.key)).map(([k])=>k)
const both=count([...Map.groupBy(rows,r=>r.key).values()],g=>new Set(g.map(r=>r.delivery)).size===2)
const partitions=[
  ['单次会话',r=>[r.batch,r.suite,r.seed,r.variant].join('/')],
  ['同题同种子',r=>[r.suite,r.seed].join('/')],
  ['相同可见输入',r=>r.key],
  ['同套件名所有种子',r=>r.suite],
  ['同指令所有别名',r=>tasks[r.suite]],
]
const leaks=[]
for(const [name,unit] of partitions){
  let hit=0,correct=0,miss=0,missedWakes=0
  const keys=new Set()
  const groups=Map.groupBy(rows,unit)
  for(const [fold,test] of groups){
    const memory=new Map()
    for(const r of rows)if(unit(r)!==fold){
      if(memory.has(r.key))assert.equal(memory.get(r.key),r.target)
      memory.set(r.key,r.target)
    }
    for(const r of test){
      if(memory.has(r.key)){hit++;keys.add(r.key)}
      const vote=memory.get(r.key)??'wake'
      if(r.target===vote)correct++
      if(fp(r,vote))miss++
      if(fn(r,vote))missedWakes++
    }
  }
  leaks.push({name,groups:groups.size,hit,keys:keys.size,correct,fp:miss,fn:missedWakes})
}
// The annotation candidates are described only by typed facts. Equalities
// involving a constant yield the same bit throughout the pool.
function signature({split,values}){
  const bits=[]
  for(const [i,v] of values.entries()){
    if(typeof v==='boolean')bits.push(+v)
    if(i<split)for(let j=split;j<values.length;j++)
      if(typeof v===typeof values[j])bits.push(+(v===values[j]))
  }
  return bits.join('')
}
const sweeps=[],details=[]
for(const suite of new Set(batches.calibration.map(r=>r.suite))){
  const group=split=>[...inputs].filter(([id,r])=>id.startsWith(split)&&r.suite===suite).map(([id,r])=>({id,...r}))
  const pool=group('calibration'),test=group('validation')
  assert.equal(pool.length,6)
  assert.equal(test.length,6)
  assert.equal(new Set([...pool,...test].map(r=>r.x.key)).size,1)
  const profiles=pool.map(r=>signature(r.x))
  const total=new Set(profiles).size
  for(let k=1;k<=pool.length;k++){
    const sets=[]
    for(let mask=1;mask<(1<<pool.length);mask++){
      const selected=profiles.map((_,i)=>i).filter(i=>mask&(1<<i))
      if(selected.length!==k)continue
      sets.push({selected,coverage:new Set(selected.map(i=>profiles[i])).size})
    }
    const best=Math.max(...sets.map(x=>x.coverage))
    const scores=sets.map(({selected,coverage})=>{
      const training=selected.map(i=>pool[i])
      const model=fitPair(training)
      let answered=0,correct=0,FP=0,FN=0
      for(const r of test){
        const decision=predict(model,r.x)
        if(decision!==null)answered++
        const vote=decision??'wake'
        if(vote===r.label)correct++
        else if(vote==='wake')FP++
        else FN++
      }
      const result={suite,k,ids:training.map(r=>r.id),coverage,best:coverage===best,answered,correct,FP,FN}
      details.push(result)
      return result
    })
    for(const [kind,rows] of [['全部',scores],['覆盖优先',scores.filter(r=>r.best)]]){
      const mean=field=>rows.reduce((s,r)=>s+r[field],0)/rows.length
      sweeps.push({suite,k,total,kind,n:rows.length,coverage:mean('coverage'),answered:mean('answered'),correct:mean('correct'),
        perfect:count(rows,r=>r.correct===test.length),FP:mean('FP'),FN:mean('FN'),anyFN:count(rows,r=>r.FN>0)})
    }
  }
}
const table=(names,body)=>['| '+names.join(' | ')+' |','|---|'+'---:|'.repeat(names.length-1),...body.map(r=>'| '+r.join(' | ')+' |')].join('\n')
const out=['# PTC17 · 从历史里能学到什么',
  '只用公开样本。'+all.length+' 个阶段结果中，有 '+rows.length+' 条能关联到决策输入，共 '+inputs.size+' 个不同输入。无遥测或时序核对未通过的记录不做负例。此项离线分析没有新增模型调用，各类 API、工具 token 和折算价均为零。',
  '## 从行为反推标签会漏掉什么',
  '把窗口内启动了独立操作当作应唤醒，或把未立即再等同一个 cell 当作应唤醒。两种标签都以原任务要求核对。误唤和漏唤列表示按这种方式标注会写错多少行。按实际交付方式分组。',
  table(['唤醒代理','实际交付','行数','不同输入','错标行','涉及输入','误唤','漏唤'],
    proxies.map(x=>[x.name,x.delivery,x.n,x.unique,x.bad,x.affected,x.fp,x.fn])),
  '共 '+both+' 个输入同时观察到两种交付。提前交付覆盖了 '+early.size+' 个输入。当前任务规定了先等待哪个 cell。未再等也可能表示转向别的工作，不能直接推广到自由任务。只从已有策略选择早返的事件中学习也会有选择偏差。',
  '## 留出一整条会话，仍可能记住答案',
  '按下列单位逐组留出。训练侧只记住规范化的可见输入及对应标签，没见过就投唤醒。查找键由指令、两条命令、事件与前置状态重建，不含试验编号和验收字段。命中表示同一个输入在训练侧出现过。各行用相同的 '+rows.length+' 次观察计分，重复执行较多的输入权重大。',
  table(['一次留出','组数','命中行','命中不同输入','最终正确','误唤','漏唤'],
    leaks.map(x=>[x.name,x.groups,x.hit,x.keys,x.correct,x.fp,x.fn])),
  '改变种子也可能生成同一份可见状态。verify 和 rendezvous 的指令相同，两个种子交换了先完成的质检结果。评估新任务时需要同时阻断别名、会话、相同决策和任务族。评估重复流程时可以保留模板，但要单列重复输入、同模板新值和新模板。',
  '## 同一标注预算应当挑哪些样本',
  '两种新工作流各有六个校准输入和六个验证输入。对每个标注预算穷举校准集子集，以同一个双条件算法训练。“全部”表示对子集等权，不按标签平衡。“覆盖优先”只在标注前计算布尔属性及跨消息同类型字段是否相等，保留不同取值组合最多的子集，对并列者等权。特征不包含验证值、业务标签或评估结果。',
  '除子集数、全对和有漏唤外，各列为平均数。每个子集在同一组六个验证输入上打分，拒判立即交付。全对或有漏唤表示满足条件的子集个数，不能视为独立测试次数。',
  table(['工作流','标注','抽法','子集','覆盖组合','明确判断','正确 / 6','误唤','漏唤','全对','有漏唤'],
    sweeps.map(x=>[x.suite,x.k,x.kind,x.n,x.coverage.toFixed(2)+' / '+x.total,...[x.answered,x.correct,x.FP,x.FN].map(y=>y.toFixed(2)),x.perfect,x.anyFN])),
  '这是看过四个工作流后选择的特征表达。覆盖度衡量当前表示能区分多少情况。它不能发现未出现的字段关系，也不能保证当前布尔条件足以解释所有目标。'
]
writeFileSync(prefix+'.md',out.join('\n\n')+'\n')
writeFileSync(prefix+'.json',JSON.stringify({observed:rows.length,hidden,both,proxies,leaks,sweeps,details},null,2)+'\n')
console.log(rows.length,'observations',inputs.size,'inputs',hidden.length,'unexposed',details.length,'label subsets')
