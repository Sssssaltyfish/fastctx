// A supervised rule restricted to one exact workflow. The training item for
// each side is the first labeled handoff, not an entire roll-out. No model
// call, project reads, business-specific names or code generation at lookup.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'

const digest=s=>createHash('sha256').update(s).digest('hex')
const command=s=>s?.match(/^\s*(?:text\(\s*)?\(?\s*await\s+run(?:_text)?\(\s*(['"])([^'"\\\r\n]+)\1\s*\)\s*\)?(?:\.stdout)?\s*\)?\s*;?\s*$/)?.[2]
function facts(text,root){
  if(!text||text.length>4096)return null
  let obj
  try{obj=JSON.parse(text)?.[root]}catch{return null}
  if(!obj||Array.isArray(obj)||typeof obj!=='object')return null
  const out=[]
  function visit(v,path){
    if(typeof v==='boolean'||Number.isFinite(v)||typeof v==='string'&&/^[\w.-]{1,64}$/u.test(v)){
      out.push([path,typeof v,v])
    }else if(v&&typeof v==='object'&&!Array.isArray(v)&&path.length<3){
      for(const k of Object.keys(v).sort())visit(v[k],[...path,k])
    }
  }
  visit(obj,[])
  return out.length&&out.length<=24?out:null
}
export function represent(x){
  const a=command(x.previous),b=command(x.pending)
  const before=facts(x.prior,'state'),after=facts(x.event,'data')
  if(!a||!b||!before||!after||!x.goal)return null
  const entries=[...before,...after]
  const key=digest(JSON.stringify([x.goal,[a,b].map(s=>s.replace(/([a-zA-Z])\d+$/,'$1#')),
    before.length,entries.map(([path,type])=>[path,type])]))
  return {key,split:before.length,values:entries.map(e=>e[2])}
}

// Learn only from scalar predicates. Compare two ways to represent the
// same data. A literal model can memorize a value. A link model can test
// equality across the two messages without knowing either value in advance.
function predicates(examples,mode){
  const {values,split}=examples[0].x
  const list=[]
  for(let i=0;i<values.length;i++){
    if(mode==='literal'){
      for(const v of new Set(examples.map(e=>e.x.values[i])))list.push({i,v})
    }else{
      if(typeof values[i]==='boolean')list.push({i,v:true})
      if(i<split)for(let j=split;j<values.length;j++)
        if(typeof values[i]===typeof values[j])list.push({i,j})
    }
  }
  return list
}
const test=(p,x)=>x.values[p.i]===(p.j===undefined?p.v:x.values[p.j])
export function fit(samples,mode='link'){
  const models={}
  for(const [key,group] of Map.groupBy(samples.filter(s=>s.x),s=>s.x.key)){
    if(new Set(group.map(s=>s.label)).size!==2)continue
    const consistent=[]
    for(const p of predicates(group,mode)){
      const votes=new Set(group.map(({x,label})=>test(p,x)===(label==='wake')))
      if(votes.size===1)consistent.push({...p,positive:[...votes][0]})
    }
    if(consistent.length)models[key]=consistent
  }
  return {version:'link-17/1',mode,models}
}

export function apply(model,x){
  const votes=new Set((model.models[x?.key]??[]).map(p=>test(p,x)===p.positive))
  return votes.size!==1?null:votes.has(true)?'wake':'merge'
}
export function loadLink(path){
  const model=JSON.parse(readFileSync(path,'utf8'))
  if(model.version!=='link-17/1'||model.mode!=='link')throw Error('not a link model')
  return x=>{
    const prediction=apply(model,represent(x))
    return {label:prediction??'wake',abstained:prediction===null}
  }
}
