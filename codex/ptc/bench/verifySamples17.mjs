// Independent offline replay using only the three public sample files.
// Check that labels and the actual scheduled choice are not conflated.
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {taskText} from './strategy17.mjs'
import {loadLink} from './link17.mjs'
import {loadPair} from './linkPair17.mjs'
const [dest='ptc17-replay',folder=fileURLToPath(new URL('./samples17/',import.meta.url))]=process.argv.slice(2)
const run=(file,...args)=>execFileSync(process.execPath,[fileURLToPath(new URL(file,import.meta.url)),...args],{stdio:'inherit'})
const read=p=>readFileSync(p,'utf8')
const source=JSON.parse(read(join(folder,'workflow.json')))
const outcomes=read(join(folder,'outcomes.jsonl')).trim().split(/\r?\n/).map(JSON.parse)
mkdirSync(dest,{recursive:true})
run('pack17.mjs','unpack',dest,folder)
const file=s=>join(dest,s+'-evidence.json')
const model=s=>join(dest,s+'-model.json')
const lookup=new Map()
for(const [split,records] of Object.entries(source.batches)){
  for(const [index,r] of records.entries())lookup.set(split+(index+1),r)
}
run('fitLink17.mjs',file('memory'),join(dest,'old'),'h1,h2')
const combine=['calibration','validation'].flatMap(name=>JSON.parse(read(file(name))).rows)
writeFileSync(file('combined'),JSON.stringify({rows:combine})+'\n')
run('fitLink17.mjs',file('combined'),join(dest,'fresh'),'v5,v6','v7,v8')
run('linkPair17.mjs',file('calibration'),join(dest,'pair'),file('validation'))
const sha={
  old:'9c13e58b4c72fb0b5da3b1897431d191eb2f51ad869e03515e65b4d9375a81e3',
  fresh:'aba1f39df185e6ae767fb0521ed6d1344bf45ddd91c396bfd0e063b96d947739',
  pair:'f458830bcbfa634278c87691e0b1ae0991d75d440bc2d91a6f2728311794bb47'
}
for(const name of Object.keys(sha))assert.equal(createHash('sha256').update(read(model(name))).digest('hex'),sha[name])
const predict={old:loadLink(model('old')),fresh:loadLink(model('fresh')),pair:loadPair(model('pair'))}
const coverage=new Set()
const seen=new Set()
const decisions={old:[],fresh:[],pair:[]}
for(const o of outcomes){
  const id=[o.suite,o.seed,o.variant,o.phase].join('/')
  assert.ok(!seen.has(id))
  seen.add(id)
  if(!o.input){
    assert.ok(o.status==='no-telemetry'&&['none','pre'].includes(o.variant)||o.status==='unverified'&&!o.validGap)
    continue
  }
  coverage.add(o.input)
  const r=lookup.get(o.input)
  assert.equal(o.target,r.label)
  assert.equal(o.status,'observed')
  if(!['link','pair'].includes(o.variant))continue
  const k=o.variant==='pair'?'pair':o.input.startsWith('memory')?'old':'fresh'
  const {previous,pending,event,prior}=r
  const pred=predict[k]({goal:taskText(source.tasks[r.suite]),previous,pending,event,prior})
  assert.equal(o.suite,r.suite)
  assert.equal(o.seed,r.seed)
  assert.equal(o.phase,r.phase)
  assert.equal(o.chosen,pred.label,'decision differs from replay '+id)
  assert.equal(o.abstained,pred.abstained,'different fallback '+id)
  decisions[k].push(o)
}
assert.equal(coverage.size,lookup.size)
for(const [model,rows] of Object.entries(decisions)){
  assert.equal(rows.length,12)
  const n=f=>rows.filter(f).length
  console.log(model,'selected',n(r=>r.chosen===r.target),'delivered',n(r=>r.delivery===r.target),
    'misses',n(r=>r.target==='wake'&&!r.actionCorrect),'repeats',n(r=>r.waitedAgain))
}
const key=o=>[o.batch,o.suite,o.seed,o.phase].join('/')
const random=outcomes.filter(o=>['coin','flip'].includes(o.variant))
let valid=0
for(const pair of Map.groupBy(random,key).values()){
  assert.equal(pair.length,2)
  if(pair.some(r=>!r.input))continue
  assert.equal(pair[0].input,pair[1].input)
  assert.deepEqual(new Set(pair.map(o=>o.chosen)),new Set(['wake','merge']))
  valid++
}
console.log('paired randomized decisions',valid,'of',random.length/2,'distinct linked inputs',coverage.size)
run('stress17.mjs',join(folder,'workflow.json'),model('old'),model('pair'),join(dest,'stress'))
