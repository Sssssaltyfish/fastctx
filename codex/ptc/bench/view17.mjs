// Build a standalone trajectory viewer from the public sample pack only.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {restore} from './evidence17.mjs'
import {taskText} from './strategy17.mjs'
const [file='ptc17-viewer.html',dir=fileURLToPath(new URL('./samples17/',import.meta.url))]=process.argv.slice(2)
const read=f=>readFileSync(join(dir,f),'utf8')
const {tasks,batches}=JSON.parse(read('workflow.json'))
const outcomes=read('outcomes.jsonl').trim().split(/\r?\n/).map(JSON.parse)
const states=new Map()
for(const [split,rows] of Object.entries(batches)){
  for(const [i,r] of rows.entries()){
    const {previous,pending,event,prior}=r
    const v=restore({goal:taskText(tasks[r.suite]),previous,pending,event,prior,etaMs:null},tasks[r.suite])
    states.set(split+(i+1),{split,goal:v.goal.split('\nPrevious tool result: ')[0],previous:v.previous,pending:v.pending,event,prior})
  }
}
const cases=[]
for(const [key,group] of Map.groupBy(outcomes,o=>[o.batch,o.suite,o.phase].join('/'))){
  const ids=new Set(group.map(o=>o.input).filter(Boolean))
  assert.equal(ids.size,1)
  const id=[...ids][0],{batch,suite,seed,phase,stage,target}=group[0]
  assert.ok(group.every(r=>r.seed===seed&&r.target===target))
  assert.ok(states.has(id))
  cases.push({key,id,batch,suite,seed,phase,stage,target,group})
}
for(const u of cases){
  const x=states.get(u.id)
  u.twin=cases.find(v=>v.suite===u.suite&&v.phase===u.phase&&v.target!==u.target&&x.prior&&
    x.event===states.get(v.id).event&&x.goal===states.get(v.id).goal&&x.prior!==states.get(v.id).prior)?.key
}
const data={cases,states:Object.fromEntries(states),tasks}
const template=readFileSync(new URL('./view17.html',import.meta.url),'utf8')
assert.equal(cases.length,60)
assert.equal(cases.filter(x=>x.twin).length,36)
assert.equal((template.match(/__PTC_DATA__/g)??[]).length,1)
const escaped=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')
writeFileSync(file,template.replace('__PTC_DATA__',()=>escaped))
console.log(file,cases.length,'stages',states.size,'inputs',outcomes.length,'observations')
