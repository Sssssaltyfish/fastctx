/**
 * Run from the directory containing ptcNN-*.log and trialNN-...
 *   node repo/codex/ptc/bench/mine17.mjs [--studies 11,12,14,15] [--prefix mine17]
 *
 * Only row.input is a feature. Everything else is local audit or supervision.
 * A decision is keyed by the first completion, never by every read of its result.
 * observed = a host notification/delivery or an explicit competing wait.
 * reconstructed = an earlier/split delivery of a real result with a live peer.
 * insufficient = no demonstrated choice between two jobs. Always unlabelled.
 * Labels describe plausible utility, not ground truth or realized treatment.
 */
import {readdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs'
import {parseArgs} from 'node:util'
import assert from 'node:assert/strict'
import {mineLegacy} from './mine17-history.mjs'
import {mineNew} from './mine17-new.mjs'

const {values:{studies='10,11,12,14,15',prefix='mine17'}} = parseArgs({
  options:{studies:{type:'string'},prefix:{type:'string'}}
})
assert(/^\d+(,\d+)*$/.test(studies) && /^[\w.-]+$/.test(prefix))
const selected = new Set(studies.split(',').map(Number))
const rows=[], audit=[], seen=new Set(), keys=new Set()
const read = f => existsSync(f) ? readFileSync(f,'utf8').replace(/^\uFEFF/,'') : ''
const count = (items,key) => Object.fromEntries(Object.entries(Object.groupBy(items,r=>r[key])).map(([k,v])=>[k,v.length]))
function jsonl(path) {
  const lines=read(path).trimEnd().split(/\r?\n/)
  return lines.flatMap((line,i)=>{
    if (!line) return []
    const x=JSON.parse(line)
    x.line=i+1
    return [x]
  })
}
function trace(log,trial,study,batch,suite,variant,stats){
  const events=jsonl(trial+'/events.jsonl'), calls=jsonl(trial+'/calls.jsonl')
  for (const e of events) e.ms=Math.round(Number(e[0])*1000)
  const byId=Map.groupBy(calls.filter(x=>x.type==='output'),x=>x.id)
  const a=calls.filter(x=>x.type==='call')
  const cells=new Map(), sessions=new Map()
  for (const [i,x] of a.entries()){
    x.step=i+1
    x.outputs=byId.get(x.id)??[]
    x.out=x.outputs[0]
    x.body=x.out?.body??''
    x.cell=x.body.match(/^Script running with cell ID (\d+)/)?.[1]
    x.wait=x.name==='wait'?JSON.parse(x.code).cell_id?.toString():null
    if(x.cell&&!x.wait)cells.set(x.cell,x)
    for(const s of x.body.matchAll(/"session_id":(\d+)/g))if(!sessions.has(s[1]))sessions.set(s[1],x)
  }
  Object.assign(stats,{calls:a.length,outputs:calls.filter(x=>x.type==='output').length,events:events.length,
    waits:a.filter(x=>x.wait).length,delivered:events.filter(e=>e[1]==='delivery'&&e[4]!=='progress').length,
    progress:events.filter(e=>e[1]==='delivery'&&e[4]==='progress').length,
    cells:cells.size,sessions:sessions.size})
  if (!a.length||!events.length){stats.status='missing-trace';return}
  const ev = name=>events.filter(e=>e[1]===name)
  const command = e=>String(e[7]?.command??(typeof e[7]==='string'?e[7]:''))
  const jobs = ev('item/completed').filter(e=>e[2]==='commandExecution'||e[2]==='mcpToolCall')
  const used = new Set()
  // events.jsonl in older studies has 100 ms resolution. Match one underlying
  // completion by order, tool and distance. Preserve the coarse origin on misses.
  for (const e of jobs) {
    const start=events.findLast(s=>s.line<e.line&&s[1]==='item/started'&&s[2]===e[2]&&s[4]===e[4]&&JSON.stringify(s[7])===JSON.stringify(e[7]))
    e.start=start
    const c=calls.find(x=>!used.has(x.line)&&Math.abs(x.ms-e.ms)<=55&&
      (e[2]==='mcpToolCall' ? x.type==='mcp'&&x.tool===e[4] : x.type==='clock'&&x.event==='item/completed'&&x.tool===e[2]))
    if (c) {used.add(c.line); e.clock=c;e.ms=c.ms}
  }
  const ref=x=>x&&({step:x.step,callId:x.id,callLine:x.line,ms:x.ms,tool:x.name,cell:x.cell??x.wait??undefined})
  const result=x=>x&&({callId:x.id,outputLine:x.line,ms:x.ms})
  const eref=e=>e&&({eventLine:e.line,type:e[1],ms:e.ms,startLine:e.start?.line,startMs:e.start?.ms,
    precisionMs:e.clock||String(e[0]).split('.')[1]?.length>=3?1:100,clockLine:e.clock?.line,toolId:e.clock?.id})
  function add({source,at,atMs=at?.ms,origin,peer,wait,delivery,delivered,observation='reconstructed',canMerge=true,
    goal,pending,event,etaMs=null,previous,others=[],label='uncertain',reason,action,refs=[],fact={},future={},next,group=suite,hostLine}){
    assert(Number.isInteger(atMs)&&atMs>=0 && origin?.ms<=atMs,trial+' invalid origin '+source)
    assert(!canMerge || (peer&&peer.ms<=atMs),trial+' missing peer '+source)
    assert(!wait || wait.ms<=atMs)
    if (!canMerge) {observation='insufficient';label='uncertain'}
    const input={goal,pending,event,etaMs,previous,others}
    for(const field of [goal,pending,event,previous,...others])assert(typeof field==='string'&&field.trim())
    assert(!/call_[\da-f]{16}|[a-z]:[\\/]|\/(?:Users|home)\/|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|trial\d+-|ptc\d+|(?:sk|ghp)[_-][\w-]{12,}|[\w.-]+@[\w.-]+\.\w+/i.test(JSON.stringify(input)),trial+' sensitive projection')
    const id=trial+'-'+(hostLine?'h'+hostLine:at?.line?'e'+at.line:'t'+atMs)
    assert(!keys.has(id),'duplicate source '+id); keys.add(id)
    const after=next??a.find(x=>x.ms>=(delivered?.ms??atMs)&&x.ms>atMs)
    const evidence={log,batch,origin:ref(origin),peer:ref(peer),wait:ref(wait),event:eref(at),
      additional:refs.filter(Boolean).map(eref),...fact}
    const outcome={label,reason,action,delivered:result(delivered),next:ref(after),...future}
    rows.push({id,trial,suite,study,variant,group,source,observation,canMerge,delivery,atMs,input,evidence,outcome})
  }
  const t={a,events,calls,ev,command,jobs,cells,sessions,add,ref,result,eref,trial,suite,study,read,stats}
  const before=rows.length
  if(study===17)mineNew(t)
  else mineLegacy(t)
  stats.decisions=rows.length-before
  stats.status=stats.decisions?'extracted':'no-supported-choice'
}
for(const log of readdirSync('.').sort()){
  const m=log.match(/^ptc(\d+)-([^-]+)-(.+)-([^-]+)\.log$/)
  if(!m||!selected.has(+m[1]))continue
  const [,n,batch,suite,variant]=m,study=+n
  const trial=read(log).match(new RegExp('\\btrial'+n+'-[a-zA-Z0-9]{6}\\b'))?.[0]
  const stats={log,trial,study,suite,variant}
  audit.push(stats)
  if(!trial){stats.status='missing-trial';continue}
  if(seen.has(trial)){stats.status='duplicate';continue}
  seen.add(trial)
  trace(log,trial,study,batch,suite,variant,stats)
}
rows.sort((a,b)=>a.trial.localeCompare(b.trial)||a.atMs-b.atMs)
const summary={logs:audit.length,trials:seen.size,records:rows.length,choices:rows.filter(x=>x.canMerge).length,
  status:count(audit,'status'),labels:count(rows.map(r=>r.outcome),'label'),observation:count(rows,'observation'),
  delivery:count(rows,'delivery'),source:count(rows,'source'),study:count(rows,'study'),group:count(rows,'group'),
  uniqueInputs:new Set(rows.map(r=>JSON.stringify(r.input))).size,uniqueTrials:new Set(rows.map(r=>r.trial)).size}
writeFileSync(prefix+'-decisions.jsonl',rows.map(x=>JSON.stringify(x)+'\n').join(''))
writeFileSync(prefix+'-summary.json',JSON.stringify({...summary,audit},null,2)+'\n')
console.log(JSON.stringify(summary,null,2))
