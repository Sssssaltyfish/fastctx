// Paired projection comparison. One request is evaluated on all six facts
// with the same schema. The model sees a schema and instructions only.
import {openReviewer} from './luna16.mjs'
import {condition,projectSchema,schemaPolicy} from './schema17.mjs'
import {metrics} from './usage.mjs'
import {appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const [path,out='ptc17-schema-replay',mode='report']=process.argv.slice(2)
const {tasks,batches}=JSON.parse(readFileSync(path,'utf8'))
const rows=[...batches.memory,...batches.validation]
const suites=['newsroom','cutover','conservation','lockfile']
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const order=[]
for(let n=0;n<4;n++)for(let i=0;i<suites.length;i++){
  const suite=suites[(n+i)%suites.length],tests=rows.filter(r=>r.suite===suite)
  assert.equal(tests.length,6)
  for(const focus of [i%2===0,i%2!==0]){
    const xs=tests.map(r=>projectSchema(tasks[suite],r,focus))
    assert.equal(new Set(xs.map(x=>x.key)).size,1)
    const {row}=xs[0],policy=schemaPolicy(row.prior)
    order.push({name:suite+'-'+n+'-'+Number(focus),hash:digest([row,policy.schema,policy.instruction]),
      suite,tests,focus,xs,row,policy})
  }
}
assert.equal(new Set(order.map(x=>x.hash)).size,8)
const lines=file=>readFileSync(file,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const log=out+'.jsonl'
const prior=existsSync(log)?lines(log):[]
const index=new Map(prior.map(r=>[r.name,r]))
assert.equal(index.size,prior.length)
for(const job of order)if(index.has(job.name))assert.equal(index.get(job.name).hash,job.hash)
if(mode==='run'&&prior.length<order.length){
  const reviewer=await openReviewer({compact:true})
  try{
    for(const {name,hash,suite,focus,row,policy} of order){
      if(index.has(name))continue
      let result
      try{
        result=await reviewer.judge('rules',[{...row,id:'candidate'}],'compare17-'+name,policy)
      }catch(e){
        const saved=lines(join(reviewer.root,'reviews.jsonl')).at(-1)
        if(saved.tag!=='compare17-'+name||saved.valid||!saved.usage||!saved.tools)throw e
        result=saved
      }
      const {tools,valid,rules,model,sandbox,approval,ms}=result
      const item={name,hash,suite,focus,tools,valid,rules,model,sandbox,approval,ms,usage:metrics(result.usage)}
      appendFileSync(log,JSON.stringify(item)+'\n')
      index.set(name,item)
      if(index.size%8===0)console.log('completed',index.size)
    }
  }finally{await reviewer.close()}
}
assert.equal(index.size,order.length)
const scored=[]
for(const {name,xs,tests} of order){
  const r=index.get(name)
  assert.ok(r.model==='gpt-6-luna'&&r.approval==='never'&&r.sandbox==='workspaceWrite'&&(!r.valid||!r.tools))
  const votes=xs.map(x=>r.valid?condition(r.rules,x.values):undefined)
  const available=votes.every(x=>typeof x==='boolean')
  const fp=tests.filter((x,i)=>x.label==='merge'&&votes[i]!==false).length
  const fn=tests.filter((x,i)=>x.label==='wake'&&votes[i]===false).length
  scored.push({...r,available,fp,fn,perfect:available&&!fp&&!fn})
}
const agg=(rows,k)=>rows.reduce((v,r)=>v+Number(r[k]),0)
const usage=rows=>Object.fromEntries(Object.keys(rows[0].usage).map(k=>[k,+agg(rows.map(r=>r.usage),k).toFixed(7)]))
const summary=[]
for(const suite of ['all',...suites])for(const focus of [false,true]){
  const sample=scored.filter(r=>(suite==='all'||r.suite===suite)&&r.focus===focus)
  const ms=sample.map(x=>x.ms).sort((a,b)=>a-b)
  const t={suite,focus,n:sample.length,p50:(ms[ms.length/2-1]+ms[ms.length/2])/2,usage:usage(sample)}
  for(const k of ['tools','valid','available','perfect','fp','fn'])t[k]=agg(sample,k)
  summary.push(t)
}
const cost=usage(scored)
writeFileSync(out+'.json',JSON.stringify({summary,usage:cost,keys:order.map(x=>x.name)},null,2)+'\n')
const report=['# PTC17 · 给 Luna 任务规则和字段类型','',
  '将相同的四个工作流逐一配对。每种输入开四个独立的普通 CLI 临时线程，交替顺序，每次只传当前阶段的指令模板、两个命令模板及已公开字段的名字与类型。full 保留操作说明，focus 删去给执行者的两个 exec cell 段落。模型不见业务取值或标签。保留被拒的请求及其用量。','',
  '每次判断产生一条规则，在该工作流六个实际赋值上分别执行。可用要求六次都能计算，全对要求六次方向都正确。空规则、类型错误或评审使用工具时都回退到立即交付。误唤和漏唤包含回退的实际方向。重复判断只能衡量这四个模板的稳定性。','',
  '| 工作流 | 输入 | 请求 | 调用工具 | 可用规则 | 六次全对 | 误唤 | 漏唤 | p50 ms |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|']
for(const t of summary)report.push('| '+[t.suite,t.focus?'focus':'full',t.n,t.tools,t.available,t.perfect,t.fp,t.fn,t.p50].join(' | ')+' |')
report.push('','下表按 PTC12 统一口径折算，每格为 token / USD。推理计入输出。离线评审没有主模型工具调用，内部工具若有使用，相关用量已包含在总计。','',
  '| 输入 | 请求 | 普通输入 | 缓存读 | 缓存写 | 输入 | 输出 | 推理 | 主工具源码 | 主工具返回 | 总计 |',
  '|---|'+'---:|'.repeat(10))
for(const [label,u] of [['full',summary[0].usage],['focus',summary[1].usage],['合计',cost]]){
  report.push('| '+[label,u.requests,...['plain','cached','write','input','output','reasoning','source','returned','total']
    .map(k=>u[k]+' / $'+u[k==='total'?'usd':k+'USD'].toFixed(7))].join(' | ')+' |')
}
writeFileSync(out+'.md',report.join('\n')+'\n')
for(const x of summary.slice(0,2))console.log(x.focus,x.n,x.perfect,x.available,x.fp,x.fn,x.p50,x.usage.usd)
