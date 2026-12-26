// Audited wait decisions from the original PTC10-12 block. Run after stats12.
// Labels are external, bound to exact local traces by hash. Never execute traces.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
const read=file=>readFileSync(file,'utf8')
const lines=file=>read(file).split(/\r?\n/).filter(Boolean)
const jsonl=file=>lines(file).map(s=>JSON.parse(s))
const sha=s=>createHash('sha256').update(s).digest('hex')
const round=x=>+x.toFixed(8)
const sum=(a,k)=>round(a.reduce((s,x)=>s+x[k],0))
const csv=(name,a)=>{
  const fields=Object.keys(a[0])
  const fmt=x=>typeof x==='string'?'"'+x.replaceAll('"','""')+'"':x??''
  writeFileSync('ptc13-'+name+'.csv',[fields.join(','),...a.map(x=>fields.map(k=>fmt(x[k])).join(','))].join('\n')+'\n')
}
const [header,...data]=lines('ptc12-steps.csv'),fields=header.split(',')
const steps=data.map(s=>{
  // stats12 uses JSON primitives without embedded commas in these columns.
  const a=JSON.parse('['+s+']')
  assert.equal(a.length,fields.length)
  return Object.fromEntries(fields.map((key,i)=>[key,a[i]]))
})
const sessions=JSON.parse(read('ptc12-account.json')).details
assert.ok([10,11,12].every(n=>sessions.some(x=>x.study===n)),'Use the original study 10–12 block from stats12 without --fresh')
const waits=[],commands=[],mixed=[]
const isWait=r=>['wait','poll'].includes(r.action)
// Only infer target identity for literal, single-handle calls. An intervening
// command or a change of handle layer breaks an adjacent same-target pair.
function target(c){
  if(c.action==='wait')return 'cell/'+JSON.parse(c.code).cell_id
  const ids=[...c.code.matchAll(/\bsession_id\s*:\s*(\d+)/g)]
  return ids.length===1?'session/'+ids[0][1]:null
}
function transition(c,next){
  if(!next||!isWait(next))return 'other'
  if(next.action==='wait'&&JSON.parse(next.code).terminate)return 'terminate'
  if(c.action!==next.action)return 'layer'
  if(!target(c)||!target(next))return 'unknown'
  return target(c)===target(next)?'same':'changed'
}
const ids=new Set()
function spans(t){
 const open=new Map(),events=[]
 for(const e of t.e){
   if(e[2]!=='commandExecution'&&!(e[2]==='mcpToolCall'&&e[3]==='fastctx'&&['run','replace'].includes(e[4])))continue
   const cmd=e[7]?.command??e[7], key=JSON.stringify(e[7])
   if(e[1]==='item/started'){
     if(open.has(key))throw Error('overlap '+t.dir)
     const a={start:+e[0],kind:e[4]??'native',cmd,idx:events.length}
     open.set(key,a);events.push(a)
   }else if(e[1]==='item/completed'){
     const a=open.get(key)
     if(!a)throw Error('missing start '+t.dir)
     a.end=+e[0];a.time=+(a.end-a.start).toFixed(1);a.status=e[5];a.error=String(e[8]??'');open.delete(key)
   }
 }
 return events
}
for(const {study,suite,variant,folder:dir} of sessions){
  const e=jsonl(dir+'/events.jsonl'),calls=jsonl(dir+'/calls.jsonl')
  const rows=steps.filter(r=>r.dir===dir&&r.action!=='answer')
  const outputs=calls.filter(x=>x.type==='output')
  const cells=calls.filter(x=>x.type==='call').map((x,i)=>{
    assert.equal(x.id,outputs[i].id)
    return {...rows[i],ms:x.ms,end:outputs[i].ms,code:x.code,body:outputs[i].body}
  })
  assert.equal(cells.length,rows.length)
  for(const [i,c] of cells.entries()){
    if(!isWait(c)){
      if(/tools\.write_stdin\(|load\(['"]poll['"]\)/.test(c.code))mixed.push({study,suite,variant,dir,turn:c.turn,step:c.step})
      continue
    }
    const seconds=(c.end-c.ms)/1000
    const handoff=c.action==='wait'&&/^Script completed/.test(c.body)&&
      (/"session_id"\s*:\s*\d+/.test(c.body)||/\nOutput:\n\s*\d+\s*$/.test(c.body))
    const id=[dir,c.turn,c.step].join('/')
    assert.ok(!ids.has(id));ids.add(id)
    const next=cells[i+1]?.turn===c.turn?cells[i+1]:null
    const result={...rows[i],id,hash:sha(c.code+'\0'+c.body),
      next:next?.action??'answer',nextIsWait:+!!(next&&isWait(next)),
      transition:transition(c,next),nextEmpty:next?.empty??0,
      seconds,handoff:+handoff,reviewTimeout:+c.body.includes('automatic permission approval review did not finish'),
      initialSec:round(c.ms/1000),finalSec:round(c.end/1000),
      requestedMs:c.action==='wait'?JSON.parse(c.code).yield_time_ms??null:
        +(c.code.match(/\byield_time_ms\s*:\s*(\d+)/)?.[1]??0)||null}
    waits.push(result)
  }
  if(study===10)continue
  for(const a of spans({e,dir})){
    if(a.end==null||typeof a.cmd!=='string'||a.kind!=='native'||!/\bgo\s+test\b/.test(a.cmd))continue
    commands.push({study,suite,variant,dir,event:a.idx,start:a.start,end:a.end,seconds:a.time,status:a.status})
  }
}
const labelFile='ptc13-review.tsv'
const seed=['id\thash\tclass\tlaterStep\tevidence',...waits.map(w=>[w.id,w.hash,'','',''].join('\t'))]
if(process.argv.includes('--template')){
  writeFileSync('ptc13-template.tsv',seed.join('\n')+'\n',{flag:'wx'})
  process.exit(0)
}
const reviewed=existsSync(labelFile)
if(reviewed){
  const labels=lines(labelFile).slice(1)
  assert.equal(labels.length,waits.length)
  const index=new Map(labels.map(line=>{const [id,hash,kind,later,note]=line.split('\t');return [id,{hash,kind,later:+later,note}]}))
  for(const w of waits){
    const label=index.get(w.id)
    assert.equal(label?.hash,w.hash,w.id+' review mismatch')
    const {kind,later,note}=label
    assert.ok(['W','D','R','U'].includes(kind)&&note)
    assert.equal(kind==='R',w.seconds<=0.5&&!w.empty&&!w.pending,w.id)
    if(kind==='W')assert.ok(later>w.step&&steps.some(x=>x.dir===w.dir&&x.turn===w.turn&&x.step===later&&!isWait(x)&&x.action!=='answer'))
    else assert.equal(later,0)
    Object.assign(w,{kind,later,note,firstOpportunity:0})
  }
}
const stats=(group,a)=>{
  const keys=['seconds','input','inputUSD','plain','plainUSD','cached','cachedUSD','write','writeUSD','output','outputUSD',
    'total','usd','source','sourceUSD','returned','returnedUSD','reasoning','reasoningUSD']
  return {group,n:a.length,trials:new Set(a.map(x=>x.dir)).size,empty:sum(a,'empty'),emptySec:sum(a.filter(x=>x.empty),'seconds'),
    ...Object.fromEntries(keys.map(k=>[k,sum(a,k)]))}
}
const groups=[stats('all',waits),...['wait','poll'].map(k=>stats(k,waits.filter(x=>x.action===k))),
  ...[11,12].map(k=>stats('ptc'+k,waits.filter(x=>x.study===k))),stats('unchanged',waits.filter(x=>x.empty)),
  stats('newHandle',waits.filter(x=>x.handoff)),
  stats('unchangedThenWait',waits.filter(x=>x.empty&&x.nextIsWait)),
  stats('unchangedThenSame',waits.filter(x=>x.empty&&x.transition==='same')),
  stats('unchangedTwiceSame',waits.filter(x=>x.empty&&x.transition==='same'&&x.nextEmpty)),
  stats('unchangedThenWork',waits.filter(x=>x.empty&&!x.nextIsWait&&x.next!=='answer'))]
if(reviewed)for(const kind of ['W','D','R','U']){
  const a=waits.filter(w=>w.kind===kind)
  groups.push(stats(kind,a))
  groups.push(stats(kind+'Unchanged',a.filter(w=>w.empty)))
  if(kind==='W'){
    groups.push(stats('WThenWait',a.filter(w=>w.empty&&w.nextIsWait)))
    groups.push(stats('WThenWork',a.filter(w=>w.empty&&!w.nextIsWait&&w.next!=='answer')))
    groups.push(stats('WLong',a.filter(w=>w.seconds>=5)))
    const seen=new Set()
    for(const w of a){
      const key=[w.dir,w.turn,w.later].join('/')
      w.firstOpportunity=+!seen.has(key);seen.add(key)
    }
    groups.push(stats('firstW',a.filter(w=>w.firstOpportunity)))
  }
}
const longest=waits.filter(x=>x.empty).sort((a,b)=>b.seconds-a.seconds).slice(0,5)
const byDir=[...new Set(waits.map(x=>x.dir))].map(dir=>stats(dir,waits.filter(x=>x.dir===dir)))
csv('waits',waits)
csv('summary',groups)
csv('commands',commands)
if(mixed.length)csv('mixed',mixed)
console.table(groups.map(({group,n,trials,empty,emptySec,seconds,usd})=>({group,n,trials,empty,emptySec,seconds,usd})))

// Train on the earlier block only. These are end-to-end tool event durations
// including queue/review and any other commands in the same shell invocation.
// A landmark sample contains only operations still active at that elapsed time.
const quantile=(a,p)=>[...a].sort((x,y)=>x-y)[Math.ceil(a.length*p)-1]
const train=commands.filter(x=>x.study===11).map(x=>x.seconds)
const test=commands.filter(x=>x.study===12).map(x=>x.seconds)
const remaining=(a,t)=>a.filter(d=>d>t).map(d=>round(d-t))
const forecasts=[]
for(const t of [0,10,20,30,60]){
  const a=remaining(train,t),b=remaining(test,t)
  if(!a.length||!b.length)continue
  const fixed=Math.max(0,round(quantile(train,0.5)-t))
  const p50=quantile(a,0.5),p80=quantile(a,0.8)
  const error=f=>b.map(n=>Math.abs(n-f))
  const mean=arr=>round(arr.reduce((a,b)=>a+b,0)/arr.length)
  forecasts.push({elapsed:t,train:a.length,test:b.length,fixed,p50,p80,actualMedian:quantile(b,0.5),actualMax:Math.max(...b),
    naiveMAE:mean(error(fixed)),conditionalMAE:mean(error(p50)),medianAE:round(quantile(error(p50),0.5)),
    within5:error(p50).filter(x=>x<=5).length,covered80:b.filter(x=>x<=p80).length})
}
// All policies race the actual terminal event against a timer. This replay
// holds observed durations fixed, assumes free rearming and suppresses all
// intermediate output. It cannot predict speedups, token savings or deadlock.
const policies=[]
for(const [name,cap,interval] of [
  ['fixed1',1,()=>1],['fixed5',5,()=>5],['fixed10',10,()=>10],['fixed30',30,()=>30],
  ['backoff',30,(_,i)=>Math.min(30,2**i)],
  ...[0.5,0.8].map(p=>['conditional'+p,30,t=>quantile(remaining(train,t),p)??30])]){
  const runs=remaining(test,10).map(r=>{
    let elapsed=0,wakes=0
    while(true){
      const next=round(elapsed+Math.max(1,Math.min(cap,interval(10+elapsed,wakes))))
      if(next>=r)break
      wakes++;elapsed=next
    }
    return wakes
  })
  policies.push({name,cap,n:runs.length,emptyTimers:runs.reduce((s,x)=>s+x,0),
    noTimer:runs.filter(x=>x===0).length,maxTimers:Math.max(...runs)})
}
const meta={groups,byDir,reviewed,mixed:mixed.length,commandCounts:[train.length,test.length],
  shortCellRequests:waits.filter(w=>w.empty&&w.action==='wait'&&w.requestedMs!=null&&w.requestedMs<=1000).length,
  shortProcessRequests:waits.filter(w=>w.empty&&w.action==='poll'&&w.requestedMs!=null&&w.requestedMs<=1000).map(w=>[w.id,w.requestedMs,w.seconds]),
  trainQuantiles:[0.5,0.8,0.95,1].map(p=>quantile(train,p)),
  testQuantiles:[0.5,0.8,0.95,1].map(p=>quantile(test,p)),forecasts,policies,
  longest:longest.map(w=>w.id),uniqueWorkSteps:waits.filter(x=>x.firstOpportunity).length}
writeFileSync('ptc13-analysis.json',JSON.stringify(meta,null,2)+'\n')
console.table(forecasts)
console.table(policies)
