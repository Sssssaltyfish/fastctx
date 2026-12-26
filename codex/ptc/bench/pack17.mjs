// A small redistributable set of decision inputs. The published version
// contains only lab-authored instructions and deidentified benchmark facts.
// No local paths, trial identifiers, model responses, tool transcripts,
// elapsed time, grading code or actions taken after the event.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {restore,views} from './evidence17.mjs'
import {taskText} from './strategy17.mjs'
const [mode,path,...args]=process.argv.slice(2)
const target=fileURLToPath(new URL('./samples17/',import.meta.url))
const read=p=>readFileSync(p,'utf8')
const lines=p=>read(p).trim().split(/\r?\n/).map(JSON.parse)
const emit=(p,rows)=>writeFileSync(p,rows.map(x=>JSON.stringify(x)).join('\n')+'\n')
// The frozen fitLink17 probe uses positional indices. Validate its input
// before writing the subset, and again before making a training table.
function checkStages(rows){
  for(const [key,group] of Map.groupBy(rows,r=>JSON.stringify([r.suite,r.seed]))){
    if(!group.some(r=>r.phase.startsWith('close')))continue
    assert.deepEqual(group.map(r=>r.phase),['close1','close2','close3'],'incomplete or reordered stages '+key)
    assert.equal(new Set(group.map(r=>r.batch)).size,1)
  }
}
const check=data=>assert.doesNotMatch(JSON.stringify(data),/trial\d+-|call_[a-z\d]{12}|[a-z]:[\\\/]|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|r[0-9a-f]{10}\b|(?:sk|ghp)[_-][\w-]{12,}/i)
if(mode==='build'){
  mkdirSync(path,{recursive:true})
  const keep=new Set(lines('ptc17-frozen/predictions.jsonl').map(x=>x.id))
  const aliases=new Map()
  const history=lines('ptc17-train.jsonl').filter(x=>keep.has(x.id)).map((r,i)=>{
    if(!aliases.has(r.trial))aliases.set(r.trial,'history-'+(aliases.size+1))
    return {id:'h'+(i+1),trial:aliases.get(r.trial),group:r.group,observation:r.observation,
      source:r.source,input:r.input,outcome:{label:r.outcome.label}}
  })
  assert.equal(keep.size,history.length)
  check(history)
  emit(join(path,'history.jsonl'),history)
  const tasks={},batches={}
  for(const pair of args){
    const [name,file]=pair.split('=')
    const rows=JSON.parse(read(file)).rows.filter(x=>x.outcome.label!=='uncertain')
    const kept=new Map()
    for(const r of rows){
      assert.ok(['channels','pressroom','observatory','cutover','newsroom','lockfile','conservation'].includes(r.group))
      const k=JSON.stringify(r.restored)
      if(kept.has(k)){assert.equal(kept.get(k).label,r.outcome.label);continue}
      const original=read(r.trial+'/prompt.txt')
      if(tasks[r.suite])assert.equal(tasks[r.suite],original)
      tasks[r.suite]=original
      const prior=r.stateful.goal.split('\nPrevious tool result: ')[1]
      const {previous,pending,event}=r.raw
      const x={goal:taskText(original),previous,pending,event,etaMs:null,prior}
      const clean=views(x)
      assert.deepEqual(clean.focused,r.focused)
      assert.deepEqual(clean.stateful,r.stateful)
      assert.deepEqual(restore(x,original),r.restored)
      kept.set(k,{suite:r.suite,group:r.group,batch:r.batch,seed:r.seed,phase:r.outcome.phase,
        previous,pending,event,prior,label:r.outcome.label})
    }
    batches[name]=[...kept.values()]
    checkStages(batches[name])
    check(batches[name])
  }
  check(tasks)
  writeFileSync(join(path,'workflow.json'),JSON.stringify({tasks,batches},null,2)+'\n')
  console.log('packed history',history.length,'workflows',Object.entries(batches).map(([k,v])=>[k,v.length]))
}else if(mode==='unpack'){
  const src=args[0]??target
  const dest=path??'samples17'
  mkdirSync(dest,{recursive:true})
  const {tasks,batches}=JSON.parse(read(join(src,'workflow.json')))
  const history=lines(join(src,'history.jsonl'))
  emit(join(dest,'history.jsonl'),history)
  const training=[...history]
  for(const [name,entries] of Object.entries(batches)){
    checkStages(entries)
    const rows=entries.map((r,i)=>{
      const original=tasks[r.suite]
      const x={goal:taskText(original),pending:r.pending,previous:r.previous,event:r.event,prior:r.prior,etaMs:null}
      const trial=r.suite+'-'+r.seed
      return {id:name+(i+1),group:r.group,trial,batch:r.batch,seed:r.seed,suite:r.suite,
        observation:'observed',...views(x),restored:restore(x,original),outcome:{label:r.label,phase:r.phase}}
    })
    writeFileSync(join(dest,name+'-evidence.json'),JSON.stringify({rows})+'\n')
    for(const v of ['raw','focused','stateful','restored']){
      const records=rows.map(({raw,focused,stateful,restored,...r})=>({...r,input:({raw,focused,stateful,restored})[v]}))
      emit(join(dest,name+'-'+v+'.jsonl'),records)
      if(name==='stage'&&v==='focused')training.push(...records)
    }
    console.log(name,rows.length)
  }
  emit(join(dest,'augmented.jsonl'),training)
}else throw Error('Expected build OUTDIR stage=SOURCE memory=SOURCE ... or unpack OUTDIR [INPUTDIR]')
