// Exploratory extension after one-pair errors. Freeze link17.mjs unchanged.
// The only extra expressive power is a conjunction or a disjunction of two
// Boolean facts. The shortest consistent rules have to agree at prediction.
import {apply,fit,represent} from './link17.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'

const literal=([i,j,s],x)=>(j<0?x.values[i]:x.values[i]===x.values[j])===s
const test=(r,x)=>r.and?literal(r.a,x)&&literal(r.b,x):literal(r.a,x)||literal(r.b,x)
function two(rows){
  const {values,split}=rows[0].x
  const terms=[]
  function add(i,j){
    const t=[i,j,true]
    // A predicate that never changed cannot be identified from these rows.
    if(new Set(rows.map(r=>literal(t,r.x))).size===2)terms.push(t,[i,j,false])
  }
  for(let i=0;i<values.length;i++){
    if(typeof values[i]==='boolean')add(i,-1)
    if(i<split)for(let j=split;j<values.length;j++)if(typeof values[i]===typeof values[j])add(i,j)
  }
  if(terms.length>128)return []
  const rules=[]
  for(let i=0;i<terms.length;i++)for(let j=i+1;j<terms.length;j++)for(const and of [true,false]){
    const r={a:terms[i],b:terms[j],and}
    if(rows.every(s=>test(r,s.x)===(s.label==='wake')))rules.push(r)
  }
  return rules
}
export function fitPair(rows){
  const one=fit(rows)
  const pairs={}
  for(const [k,g] of Map.groupBy(rows.filter(x=>x.x),r=>r.x.key)){
    if(!one.models[k]&&new Set(g.map(s=>s.label)).size===2){
      const candidates=two(g)
      if(candidates.length)pairs[k]=candidates
    }
  }
  return {version:'link-17/2',one,pairs}
}
export function predict(model,x){
  if(!x)return null
  if(model.one.models[x.key])return apply(model.one,x)
  const y=new Set((model.pairs[x.key]??[]).map(r=>test(r,x)))
  return y.size===1?(y.has(true)?'wake':'merge'):null
}
export function loadPair(file){
  const model=JSON.parse(readFileSync(file,'utf8'))
  assert.equal(model.version,'link-17/2')
  return input=>{
    const v=predict(model,represent(input))
    return {label:v??'wake',abstained:v===null}
  }
}
function samples(file){
  const list=JSON.parse(readFileSync(file,'utf8')).rows.filter(r=>r.outcome.label!=='uncertain')
  const rows=[],seen=new Set()
  for(const g of Map.groupBy(list,r=>r.trial).values()){
    if(g.length!==3)continue
    assert.deepEqual(g.map(r=>r.outcome.phase),['close1','close2','close3'])
    assert.ok(g.every(r=>r.suite===g[0].suite&&r.seed===g[0].seed&&r.batch===g[0].batch))
    for(const [i,r] of g.entries()){
      const id=[r.suite,r.seed,i+1].join('/')
      if(seen.has(id))continue
      seen.add(id)
      const prior=r.stateful.goal.split('\nPrevious tool result: ')[1]
      if(!prior)throw Error('no prior in '+id)
      rows.push({id,stage:i+1,x:represent({...r.raw,prior}),label:r.outcome.label})
    }
  }
  return rows
}
function evaluate(rows,model){
  const decisions=rows.map(r=>{
    const vote=model.one?predict(model,r.x):apply(model,r.x)
    return {id:r.id,truth:r.label,vote,correct:(vote??'wake')===r.label}
  })
  return {n:rows.length,answered:decisions.filter(x=>x.vote!==null).length,
    correct:decisions.filter(x=>x.correct).length,FP:decisions.filter(x=>!x.correct&&x.truth==='merge').length,
    FN:decisions.filter(x=>!x.correct&&x.truth==='wake').length,decisions}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [source,prefix,testFile]=process.argv.slice(2)
  const rows=samples(source)
  const train=rows.filter(r=>r.stage<=2),last=rows.filter(r=>r.stage===3)
  const models={
    literal1:fit(train.filter(r=>r.stage===1),'literal'),link1:fit(train.filter(r=>r.stage===1)),
    literal2:fit(train,'literal'),link2:fit(train),pair2:fitPair(train)
  }
  assert.ok(train.length&&last.length)
  const checks={last}
  if(testFile){
    checks.novel=samples(testFile)
    assert.ok(checks.novel.length&&checks.novel.every(x=>!rows.some(y=>x.id===y.id)))
  }
  const scores=[]
  for(const [set,pool] of Object.entries(checks))for(const [method,model] of Object.entries(models)){
    const g=evaluate(pool,model)
    scores.push({method,set,...g})
    console.log(set,method,g.answered,'answered',g.correct+'/'+g.n,'correct',g.FP,'FP',g.FN,'FN')
  }
  writeFileSync(prefix+'-model.json',JSON.stringify(models.pair2))
  writeFileSync(prefix+'-report.json',JSON.stringify({train:train.map(x=>x.id),scores},null,2)+'\n')
}
