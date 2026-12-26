// Build a separate outcome table. Only canonical pre-delivery inputs enter
// the classifier. All subsequent events and policy choices stay in this file.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {extract,restore} from './evidence17.mjs'
import {taskText} from './strategy17.mjs'
import assert from 'node:assert/strict'
const [folder,...names]=process.argv.slice(2)
const read=p=>JSON.parse(readFileSync(p,'utf8'))
const {tasks,batches}=read(join(folder,'workflow.json'))
const canon=new Map(),seen=new Set(),out=[]
for(const [name,all] of Object.entries(batches))for(const [i,r] of all.entries()){
  const {previous,pending,event,prior}=r,original=tasks[r.suite]
  const key=JSON.stringify(restore({goal:taskText(original),previous,pending,event,prior,etaMs:null},original))
  assert.ok(!canon.has(key))
  canon.set(key,{input:name+(i+1),label:r.label})
}
const unmatched=[]
const joined=new Set()
for(const name of names){
  const ledger=read('ptc17-'+name+'-decisions.json')
  const cases=ledger.cases.filter(c=>c.paired)
  const steps=extract(cases.map(c=>({...c,dir:c.trial}))).rows
  for(const c of cases){
    const {batch,suite,seed,variant}=c
    assert.ok(c.episodes.length&&tasks[suite])
    const events=steps.filter(s=>s.trial===c.trial)
    if(c.group==='memory'&&events.length===3){
      assert.deepEqual(events.map(s=>s.outcome.phase),['close1','close2','close3'])
    }
    for(const [i,e] of c.episodes.entries()){
      const key=[batch,suite,seed,variant,e.phase].join('/')
      assert.ok(!seen.has(key))
      seen.add(key)
      const records=events.filter(s=>s.outcome.phase===e.phase)
      assert.ok(records.length<=1)
      const ref=records[0]
      const item=ref&&canon.get(JSON.stringify(ref.restored))
      if(ref){
        assert.ok(item,'no public input for '+key)
        assert.equal(item.label,e.label)
        joined.add(item.input)
      }
      if(!item&&!['none','pre'].includes(variant))unmatched.push(key)
      const h=ref?.evidence
      const v=h&&ledger.candidates.find(r=>r.trial===c.trial&&r.ms===h.ms&&r.source===h.source&&r.owner===h.owner)
      if(h)assert.ok(v)
      const status=item?'observed':['none','pre'].includes(variant)?'no-telemetry':'unverified'
      const row={batch,suite,seed,variant,stage:i+1,phase:e.phase,input:item?.input??null,status,
        target:e.label,chosen:v?.policy,forecast:v?.forecast,abstained:v?.fallback,
        delivery:!v?null:v.wake?'wake':v.merged?'merge':'other',deliveryMs:v?.delay,
        waitedAgain:v?.again,gapMs:e.gap,validGap:e.gapValid??c.gapValid,
        actionMs:e.lag??null,actionCorrect:e.action,productCorrect:e.artifact,passed:e.pass??!!c.pass}
      // A launch cannot have used a return delivered later. Leave identifiers
      // local. Publish only the ordinal of the current stage within the trial.
      if(h?.priorRow!=null)assert.ok(h.priorRow<h.launchRow&&h.launchRow<h.row)
      out.push(row)
    }
  }
}
const text=out.map(x=>JSON.stringify(x)).join('\n')+'\n'
assert.doesNotMatch(text,/trial\d+-|call_[a-z\d]{12}|[a-z]:[\\\/]|r[0-9a-f]{10}\b/i)
writeFileSync(join(folder,'outcomes.jsonl'),text)
console.log('stages',out.length,'by status',Object.fromEntries([...Map.groupBy(out,x=>x.status)].map(([k,g])=>[k,g.length])),
  'joined distinct',joined.size,'of',canon.size,'unmatched',unmatched)
