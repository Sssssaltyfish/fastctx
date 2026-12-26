/**
 * Post-completion upper bound. One independent, tool-free, ephemeral Luna
 * judgement per distinct input, never in the serving loop. Stable prediction
 * reuse within each view prevents luck on indistinguishable opposite pairs.
 */
import {appendFileSync,readFileSync,existsSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {metrics} from './usage.mjs'
import {openReviewer,project} from './luna16.mjs'

const [file,out,mode='run']=process.argv.slice(2)
assert.ok(file&&out&&['prepare','run','report'].includes(mode))
const jsonl=path=>readFileSync(path,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const {rows}=JSON.parse(readFileSync(file,'utf8'))
const eligible=rows.filter(r=>r.outcome.label!=='uncertain')
const items=[...Map.groupBy(eligible,r=>digest(r.stateful)).values()].map(g=>{
  assert.equal(new Set(g.map(x=>x.outcome.label)).size,1,'conflicting labels in full view')
  return g[0]
})
const views=[
  ['event','action',r=>({...r.focused,goal:'',pending:''})],
  ['raw','action',r=>r.raw],
  ['focus','action',r=>r.focused],
  ['history','action',r=>r.stateful],
  ['review-no-state','review',r=>r.focused],
  ['review','review',r=>r.stateful],
  ['restored','review',r=>r.restored],
  ['permit','permit',r=>r.restored]
]
const jobs=new Map()
const cells=[]
for(const [view,name,transform] of views){
  for(const row of items){
    const input=project(name,[transform(row)])[0]
    const key=digest([name,input])
    jobs.set(key,{key,name,input})
    cells.push({view,key,group:row.group,id:row.id,actual:row.outcome.label})
  }
}
const queue=[...jobs.values()].sort((a,b)=>a.key.localeCompare(b.key))
const log=out+'.jsonl'
const sums=xs=>Object.fromEntries(Object.keys(xs[0]??{}).map(k=>[k,+xs.reduce((a,r)=>a+r[k],0).toFixed(7)]))
const quantile=(l,p)=>l.length?l.slice().sort((a,b)=>a-b)[Math.ceil(p*l.length)-1]:null
const prior=existsSync(log)?jsonl(log):[]
const done=new Map(prior.map(x=>[x.key,x]))
assert.equal(done.size,prior.length,'duplicate request')
const todo=queue.filter(x=>!done.has(x.key))
console.log('distinct full decisions',items.length,'view rows',cells.length,'unique requests',jobs.size,'remaining',todo.length)
if(mode==='prepare')process.exit(0)
if(mode==='run'&&todo.length){
  const reviewer=await openReviewer({compact:true})
  try{
    for(const {key,name,input} of todo){
      const r=await reviewer.judge(name,[{id:'item',...input}],'blind17')
      assert.ok(r.valid&&r.usage&&r.tools===0)
      const row={key,name,effect:r.labels?.[0],pred:r.answer==='W'?'wake':'merge',
        ms:r.ms,turnMs:r.turnMs,usage:metrics(r.usage),model:r.model,tools:r.tools,approval:r.approval,sandbox:r.sandbox}
      appendFileSync(log,JSON.stringify(row)+'\n')
      done.set(key,row)
      if(done.size%10===0)console.log('completed',done.size)
    }
  }finally{await reviewer.close()}
}
assert.ok(queue.every(x=>done.has(x.key)),'unfinished replay')
for(const c of cells){
  const r=done.get(c.key)
  assert.ok(r.model==='gpt-6-luna'&&r.approval==='never'&&r.sandbox==='workspaceWrite'&&r.tools===0)
  c.pred=r.pred
  c.effect=r.effect
  c.correct=c.pred===c.actual
}
const groups=[]
const results=queue.map(x=>done.get(x.key))
for(const [name,subset] of [['all',cells],...Map.groupBy(cells,c=>c.group)]){
  for(const [view,selected] of Map.groupBy(subset,c=>c.view)){
    const unique=[...new Set(selected.map(c=>c.key))].map(k=>done.get(k))
    const count=(actual,correct)=>selected.filter(c=>c.actual===actual&&c.correct===correct).length
    groups.push({name,view,n:selected.length,hit:selected.filter(c=>c.correct).length,
      TP:count('wake',true),FN:count('wake',false),TN:count('merge',true),FP:count('merge',false),
      p50:quantile(unique.map(r=>r.ms),0.5),p95:quantile(unique.map(r=>r.ms),0.95),
      usage:sums(unique.map(r=>r.usage))})
  }
}
const usage=sums(results.map(r=>r.usage))
writeFileSync(out+'.json',JSON.stringify({usage,groups,cells,keys:queue.map(x=>x.key)},null,2)+'\n')
const note=['# PTC17 · 结果到达后的独立评审','',
  'restored 先用完整请求定位当前阶段，再限制长度，并保留前置状态。permit 在相同输入上明确要求逐项核对前置条件。这两项在看到旧方法的错例后加入，属于探索性比较。','',
  '离线，普通 CLI 的 gpt-6-luna low，每个可区分输入使用一个新线程。无标签、未来到达时间、组名或原始日志。event 只给事件，raw 给整段宿主任务摘要和正在等的程序，focus 只取当前规则及命令，history 在需要上一步状态的实验中补上已交付的前置状态。前四种输入使用相同的动作分类提示。review-no-state 和 review 分别在 focus 和 history 上直接判断时机。','',
  '同一提示下无法区分的输入只评一次，预测用于所有对应决策。表中各视图单列去重后的用量，同一请求可被多个视图复用。实跑合计按请求去重。时延为线程启动至回答的毫秒数，不含进程启动。','',
  '| 任务族 | 视图 | 正确 | 应唤且唤 | 误唤 | 漏唤 | 应合且合 | p50 / p95 ms |','|---|---|---:|---:|---:|---:|---:|---:|']
for(const g of groups)note.push('| '+[g.name,g.view,g.hit+'/'+g.n,g.TP,g.FP,g.FN,g.TN,g.p50+' / '+g.p95].join(' | ')+' |')
note.push('','每格为 token / USD，按 PTC12 普通输入、缓存读、缓存写和输出每百万 8、0.40、10、40 折算。推理属于输出，工具源码和返回为重叠项。','',
  '| 视图 | 请求 | 普通输入 | 缓存读 | 缓存写 | 输入 | 输出 | 推理 | 工具源码 | 工具返回 | 总计 |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
for(const {view,usage:u} of [...groups.filter(g=>g.name==='all'),{view:'实跑合计',usage}]){
  note.push('| '+[view,u.requests,...['plain','cached','write','input','output','reasoning','source','returned','total']
    .map(k=>u[k]+' / $'+u[k==='total'?'usd':k+'USD'].toFixed(7))].join(' | ')+' |')
}
writeFileSync(out+'.md',note.join('\n')+'\n')
console.log('actual usage',usage.total,usage.usd)
for(const g of groups.filter(g=>g.name==='all'))console.log(g.view,g.hit+'/'+g.n,'FP/FN',g.FP,g.FN,'p50',g.p50)
