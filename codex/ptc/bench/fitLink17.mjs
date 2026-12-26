import {fit,apply,represent} from './link17.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const [file,prefix,trainBatches,external]=process.argv.slice(2)
const digest=s=>createHash('sha256').update(s).digest('hex')
const raw=readFileSync(file,'utf8')
const rows=JSON.parse(raw).rows
const usable=rows.filter(r=>['wake','merge'].includes(r.outcome.label))
const samples=[]
const ref=new Set()
for(const [trial,g] of Map.groupBy(usable,r=>r.trial)){
  // Exclude interrupted or incomplete attempts from this experiment. Do not
  // use the first available row as a substitute for a missing first stage.
  if(g.length!==3)continue
  for(const [i,r] of g.entries()){
    const prior=r.stateful.goal.split('\nPrevious tool result: ')[1]
    if(!prior)throw Error('missing prior')
    const input={...r.raw,prior}
    const x=represent(input)
    const id=digest(JSON.stringify([r.suite,r.seed,i]))
    if(ref.has(id))continue
    ref.add(id)
    samples.push({trial,x,label:r.outcome.label,seed:r.seed,batch:r.batch,suite:r.suite,stage:i+1,id})
  }
}
const training=trainBatches.split(',')
const seen=samples.filter(r=>training.includes(r.batch))
const train=seen.filter(r=>r.stage===1)
const later=seen.filter(r=>r.stage!==1)
const novel=external?samples.filter(r=>external.split(',').includes(r.batch)):[]
assert.ok(train.length&&later.length)
assert.ok(!novel.some(r=>training.includes(r.batch)))
const report={source:digest(raw),train:train.map(s=>s.id),results:[]}
for(const mode of ['literal','link']){
  const model=fit(train,mode)
  const payload=JSON.stringify(model)
  if(mode==='link')writeFileSync(prefix+'-model.json',payload)
  const timing=[]
  for(let i=0;i<2000;i++){
    const x=later[i%later.length].x
    const start=performance.now()
    apply(model,x)
    timing.push((performance.now()-start)*1000)
  }
  timing.sort((a,b)=>a-b)
  for(const [name,subset] of [['later',later],['novel',novel]]){
    if(!subset.length)continue
    const decisions=subset.map(s=>{
      const vote=apply(model,s.x),prediction=vote??'wake'
      return {id:s.id,suite:s.suite,seed:s.seed,stage:s.stage,truth:s.label,vote,prediction,correct:s.label===prediction}
    })
    const n=f=>decisions.filter(f).length
    const result={mode,name,model:digest(payload),bytes:Buffer.byteLength(payload),uniqueKeys:Object.keys(model.models).length,
      lookupP50Us:timing[1000],n:decisions.length,answered:n(s=>s.vote!=null),hit:n(s=>s.correct),
      TP:n(s=>s.prediction==='wake'&&s.correct),TN:n(s=>s.prediction==='merge'&&s.correct),
      FN:n(s=>s.prediction==='merge'&&!s.correct),FP:n(s=>s.prediction==='wake'&&!s.correct),decisions}
    report.results.push(result)
    console.log(mode,name,'n',result.n,'answered',result.answered,'correct',result.hit,'FP',result.FP,'FN',result.FN,'keys',result.uniqueKeys)
  }
}
writeFileSync(prefix+'-report.json',JSON.stringify(report,null,2)+'\n')
