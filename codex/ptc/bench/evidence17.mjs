/**
 * Replay only inputs visible to the host at the event. Never infer a label
 * from delivery, the next model response, or a policy's own prediction.
 */
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {controlled,campaigns,field,memory} from './study17.mjs'
import {publicResult,taskText,clean} from './strategy17.mjs'

const hash=text=>createHash('sha256').update(text).digest('hex')
const json=path=>JSON.parse(readFileSync(path,'utf8'))
const lines=path=>readFileSync(path,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
const publicCommand=s=>s.match(/\bnode [\w.-]+\.mjs [\w-]+(?=['"\x60])/)?.[0]??s
const family=s=>controlled.includes(s)?'channels':s
const decisionKey=({event,goal,pending,etaMs})=>JSON.stringify([event,goal,pending,etaMs])

// Same mapping within a single decision, including references across fields.
// Time and UUID placeholders were already applied by the host.
export function views(input){
  const symbols=new Map()
  const norm=s=>String(s??'').trim().replace(/\b(?:r[0-9a-f]{10}|job-[0-9a-f]{14})\b/gi,x=>{
    if(!symbols.has(x))symbols.set(x,'[ref'+(symbols.size+1)+']')
    return symbols.get(x)
  })
  const raw={goal:norm(input.goal),previous:norm(input.previous),pending:norm(input.pending),
    event:norm(input.event),others:(input.others??[]).map(norm),etaMs:input.etaMs}
  const previous=publicCommand(raw.previous),pending=publicCommand(raw.pending)
  const lines=raw.goal.split('\n')
  const relevant=lines.filter(line=>/^Stage \d+\./.test(line)&&previous&&pending&&line.includes(previous)&&line.includes(pending))
  let goal=raw.goal
  if(relevant.length===1)goal=relevant[0].split(' … ')[0]
  else if(lines[1]?.startsWith('Use two separate Code Mode exec cells'))goal=lines[0]
  const focused={...raw,goal,previous,pending}
  const prior=norm(input.prior)
  const stateful=prior?{...focused,goal:goal+'\nPrevious tool result: '+prior}:focused
  return {raw,focused,stateful}
}

// Select the relevant text BEFORE shortening the instruction. Both the
// complete task and the prior result must be available before the new event.
export function restore(input,original){
  if(taskText(original)!==input.goal)throw Error('prompt snapshot mismatch')
  const fixed=views({...input,goal:clean(original)}).stateful
  if(fixed.goal.length>4096)fixed.goal=fixed.goal.slice(0,2048)+' … '+fixed.goal.slice(-2048)
  return fixed
}

export function priorResult(trace,h){
  const at=trace.indexOf(h)
  const first=trace.findLastIndex((t,i)=>i<at&&t.type==='host'&&t.kind==='launch'&&
    t.session===h.session&&t.cell===h.source)
  if(first<0)return {}
  for(let i=first-1;i>=0;i--){
    const r=trace[i]
    if(r.type!=='output')continue
    const prior=publicResult(r.body)
    if(prior)return {prior,line:i+1,launch:first+1}
  }
  return {}
}

function adjudicate(x,suite,g,dir){
  if(!g.original)return
  if(controlled.includes(suite)){
    if(!g.gapValid||!g.protocol||!x.previous.includes('node channel.mjs first')||!x.pending.includes('node channel.mjs second'))return
    const a=json(dir+'/project/first.json').result
    if(!x.event.includes('"kind":"'+a.kind+'"')||a.quality&&!x.event.includes('"quality":"'+a.quality+'"'))return
    return {phase:'only',label:g.required?'wake':'merge',action:g.action,lag:g.lag,gap:g.gap}
  }
  if(campaigns.includes(suite)||memory.includes(suite)){
    const e=g.episodes.find(e=>x.previous.includes('node station.mjs '+e.first)&&x.pending.includes('node station.mjs '+e.second))
    if(!e?.devices||!e.gapValid||!x.event.includes(e.observed[0].ref)||!x.event.includes(JSON.stringify(e.observed[0].data)))return
    if(memory.includes(suite)&&(!e.stateReceipt||!x.prior?.includes(e.stateReceipt)))return
    return {phase:e.phase,label:e.label,action:e.action,lag:e.lag,gap:e.gap}
  }
  if(field.includes(suite)){
    const e=g.episodes?.[0]
    const peer=Object.entries(g.windows??{}).find(([,v])=>v?.key===e?.peerReceipt)?.[0]
    if(e?.eligible&&e.receipt&&x.event.includes(e.receipt)&&peer&&x.pending.includes(peer))
      return {phase:e.phase,label:e.label,action:e.earlyAction,lag:e.actionLagMs,gap:e.windowEnd-e.windowStart}
  }
}

export function extract(details){
  const rows=[],excluded=[]
  for(const {dir,suite,variant,batch,seed,paired} of details){
    const trace=lines(dir+'/calls.jsonl')
    const original=readFileSync(dir+'/prompt.txt','utf8')
    const events=lines(dir+'/events.jsonl')
    const g=events.find(x=>x[1]==='verification')[3]
    let i=0
    for(const h of trace.filter(t=>t.type==='host'&&t.kind==='candidate')){
      const id=dir+'-'+String(++i).padStart(2,'0')
      if(!h.input||h.kindOfResult!=='done'||h.unsuccessful||h.source===h.owner){
        excluded.push({id,batch,suite,variant,reason:!h.input?'no snapshot':h.kindOfResult,source:h.source,owner:h.owner})
        continue
      }
      const {prior,line,launch}=priorResult(trace,h)
      if(h.input.prior&&h.input.prior!==prior)throw Error('online/replayed prior mismatch '+id)
      const x={...h.input,prior:memory.includes(suite)?prior:undefined}
      const outcome=adjudicate(x,suite,g,dir)??{label:'uncertain'}
      const {raw,focused,stateful}=views(x)
      const restored=restore(x,original)
      rows.push({id,trial:dir,group:family(suite),suite,batch,seed,variant,paired,
        observation:'observed',raw,focused,stateful,restored,outcome,evidence:{source:h.source,owner:h.owner,ms:h.ms,priorRow:line,launchRow:launch,
          row:trace.indexOf(h)+1,sha256:hash(JSON.stringify(h.input))}})
    }
  }
  return {rows,excluded}
}

export function collisions(rows,key){
  const buckets=Map.groupBy(rows,x=>key(x.focused))
  let mixed=0,unavoidable=0
  for(const b of buckets.values()){
    const w=b.filter(x=>x.outcome.label==='wake').length
    if(w&&w<b.length)mixed++
    unavoidable+=Math.min(w,b.length-w)
  }
  return {buckets:buckets.size,mixed,unavoidable}
}

export function emit({rows,excluded},prefix){
  const labeled=rows.filter(x=>x.outcome.label!=='uncertain')
  const buckets=Map.groupBy(labeled,x=>decisionKey(x.stateful))
  const unique=[],conflicts=[]
  for(const group of buckets.values()){
    if(new Set(group.map(x=>x.outcome.label)).size>1){conflicts.push(group.map(x=>x.id));continue}
    // Use the same first occurrence in every view. No decisions based on
    // classifier quality, treatment or the trajectory's success.
    const first=group[0]
    unique.push({...first,equivalents:group.map(x=>x.id)})
  }
  for(const view of ['raw','focused','stateful','restored']){
    const data=unique.map(({raw,focused,stateful,restored,...row})=>JSON.stringify({...row,input:({raw,focused,stateful,restored})[view]}))
    writeFileSync(prefix+'-'+view+'.jsonl',data.length?data.join('\n')+'\n':'')
  }
  const summary={ordinary:rows.length,excluded:excluded.length,unlabeled:rows.length-labeled.length,
    labeled:labeled.length,conflicts,unique:unique.length,wake:unique.filter(x=>x.outcome.label==='wake').length,
    groups:[...Map.groupBy(unique,x=>x.group)].map(([name,b])=>[name,b.length]),
    collisions:{event:collisions(unique,x=>x.event),goal:collisions(unique,x=>x.goal),
      launch:collisions(unique,x=>JSON.stringify([x.goal,x.pending,x.previous])),
      withoutPrior:collisions(unique,decisionKey),
      all:collisions(unique.map(x=>({focused:x.stateful,outcome:x.outcome})),decisionKey)}}
  writeFileSync(prefix+'-evidence.json',JSON.stringify({summary,rows,excluded},null,2)+'\n')
  return summary
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [account='ptc17-live-account.json',prefix='ptc17-live',batches]=process.argv.slice(2)
  const details=json(account).details.filter(r=>!batches||batches.split(',').includes(r.batch))
  console.log(JSON.stringify(emit(extract(details),prefix)))
}
