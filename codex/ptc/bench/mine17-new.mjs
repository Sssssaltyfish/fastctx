// Live snapshots from the host are authoritative. Never backfill a candidate's
// printed text from a later result. In particular, waitMs is a deadline budget.
function project(value,limit=1024) {
  return String(value??'')
    .replace(/(?:https?|ssh):\/\/[^\s"'<>]+/gi,'[url]')
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+/g,'[email]')
    .replace(/\b(?:call_[\w-]+|trial\d+-[\w-]+|ptc\d+\b|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})/gi,'[id]')
    .replace(/\b(?:sk-|ghp_|github_pat_|Bearer\s+)[\w./+-]{8,}/gi,'[redacted]')
    .replace(/\b(?:api[_-]?key|password|authorization|secret|access_token)['"]?\s*[:=]\s*['"]?[^\s,;]+/gi,'[redacted]')
    .replace(/(?:[a-z]:[\\/]+|\/(?:Users|home)\/|\\\\[^\\\s]+\\)[^\s"'<>]*/gi,'[path]')
    .replace(/\b(?:[0-9]{10,}|[\da-f]{24,})\b/gi,'[number]')
    .replace(/\s+/g,' ').trim().slice(0,limit)
}
function summarizeNext(next,peer){
  if(!next)return 'No later tool call was recorded.'
  if(next.wait)return next.wait===peer.cell?'The next call waited on the original cell.':'The next call waited on another cell.'
  if(next.code.includes('write_stdin'))return 'The next execution polled a command session.'
  if(/apply_patch|write\(|replace\(/.test(next.code))return 'The next execution submitted an edit.'
  if(/run(?:_text)?\(|exec_command/.test(next.code))return 'The next execution submitted a command.'
  return 'The next call ran JavaScript.'
}
function hostCandidates(t) {
  const {stats,calls,a,events,add,read,trial,eref,result}=t
  const host=calls.filter(c=>c.type==='host')
  const candidates=host.filter(x=>x.kind==='candidate')
  const seen=new Set()
  stats.candidates=candidates.length
  stats.omitted=[]
  for(const h of candidates){
    const source=String(h.source),owner=String(h.owner)
    const same=x=>x.session===h.session
    const before=host.filter(x=>same(x)&&x.line<h.line)
    const launch=cell=>before.findLast(x=>x.kind==='launch'&&String(x.cell)===cell)
    const sourceLaunch=launch(source),ownerLaunch=launch(owner)
    const priorWait=before.findLast(x=>x.kind==='wait'&&String(x.cell)===owner)
    const resolve=(x,name)=>x&&a.findLast(y=>y.line<x.line&&y.name===name)
    const origin=resolve(sourceLaunch,'exec'),peer=resolve(ownerLaunch,'exec'),wait=resolve(priorWait,'wait')
    const skip=reason=>stats.omitted.push({line:h.line,reason})
    if(!origin||!peer||!wait||wait.wait!==owner||peer===origin||origin.cell!==source||peer.cell!==owner){
      skip('unresolved source, owner or wait')
      continue
    }
    const key=JSON.stringify([h.session,sourceLaunch.line,h.kindOfResult==='notify'?'signal':'completion'])
    if(seen.has(key)){skip('repeat of an earlier candidate');continue}
    seen.add(key)
    const hi=wait.out?.ms??Infinity
    const matches=events.filter(e=>e.ms>=h.ms-1&&e.ms<=hi+1&&String(e[2])===source&&String(e[3])===owner)
    const wake=matches.find(e=>e[1]==='wake'), carried=matches.find(e=>e[1]==='delivery'&&e[4]!=='progress')
    const policy=calls.find(x=>x.type==='policy'&&same(x)&&x.line>h.line&&x.ms<=hi&&String(x.source)===source&&String(x.owner)===owner)
    const next=a[wait.step]
    const later=a.find(x=>x.step>wait.step&&x.wait===source)
    const printed=project(h.input?.event)
    const snapshot=h.input??{}
    const goal=project(snapshot.goal??read(trial+'/prompt.txt'),2400)
    const pending=project(snapshot.pending??ownerLaunch.code)
    const previous=project(snapshot.previous??sourceLaunch.code)
    if(!goal||!previous||!pending){skip('empty pre-decision context');continue}
    const event=printed||({notify:'The other cell sent a notification.',error:'The other cell reported an error.',cached:'A result from the other cell is available.'}[h.kindOfResult]??'The other cell completed without printed output.')
    const delivered=carried?wait.out:later?.out
    const waitActive=wait.ms<=h.ms&&hi>=h.ms&&h.waitMs>0
    // Keep treatment separate from supervision. A model may re-wait after a
    // useful result or take an unrelated action after a redundant interruption.
    add({hostLine:h.line,source:'host-candidate',atMs:h.ms,origin,peer,wait,
      observation:'observed',canMerge:waitActive,delivery:wake?'wake':carried?'piggyback':later?'later-collection':'unconfirmed',
      goal,pending,previous,event,etaMs:Number.isFinite(snapshot.etaMs)&&snapshot.etaMs>=0?snapshot.etaMs:null,
      others:(Array.isArray(snapshot.others)?snapshot.others:[]).map(x=>project(x)).filter(Boolean),
      delivered,next,action:summarizeNext(next,peer),
      reason:'The host observed a candidate. Delivery policy and next action alone cannot establish the utility of an interruption.',
      fact:{hostLine:h.line,sourceLaunch:sourceLaunch.line,ownerLaunch:ownerLaunch.line,waitLine:priorWait.line,
        session:h.session,kind:h.kindOfResult,unsuccessful:h.unsuccessful,waitBudgetMs:h.waitMs,snapshot:!!h.input,printed:!!printed},
      future:{wake:eref(wake),carried:eref(carried),waitOutput:result(wait.out),policyLine:policy?.line,policyChoice:policy?.label}})
  }
  return host.length>0
}
// Uninstrumented clients can still expose two distinct yielded cells and an
// explicit wait. Require unique command-to-cell associations and actual start
// and end times on both sides. Never infer branches from adjacent calls.
function uninstrumented(t){
  const {a,jobs,cells,read,trial,add,eref,result}=t
  const goal=project(read(trial+'/prompt.txt'),2400)
  if(!goal)return
  const single=[]
  for(const x of cells.values()){
    const associated=jobs.filter(e=>e.start&&e.start.ms>=x.ms&&e.start.ms<=x.out.ms&&
      (e[2]==='commandExecution'||e[4]==='run'))
    if(associated.length===1&&associated[0].ms>x.out.ms)single.push([x,associated[0]])
  }
  const seen=new Set()
  for(const wait of a.filter(x=>x.wait&&x.out)){
    const [peer,other]=single.find(([x])=>x.cell===wait.wait)??[]
    if(!peer)continue
    for(const [origin,at] of single){
      if(origin===peer||seen.has(origin)||at.ms<=wait.ms||at.ms>=wait.out.ms||other.ms<=at.ms||origin.out.ms>wait.ms)continue
      const next=a[wait.step]
      const later=a.find(x=>x.step>wait.step&&x.wait===origin.cell)
      if(!later)continue
      seen.add(origin)
      add({source:'unobserved-cell',origin,peer,wait,at,observation:'reconstructed',delivery:'later-collection',
        goal,previous:project(origin.code),pending:project(peer.code),
        event:at[5]==='failed'?'The other command failed.':'The other command returned. Its printed result is unavailable at this boundary.',
        delivered:later.out,next,action:summarizeNext(next,peer),
        reason:'An underlying command finished while the owner was waiting. No host snapshot confirms a cell-level interruption.',
        future:{other:eref(other),waitOutput:result(wait.out)}})
    }
  }
}
export function mineNew(t){
  if(!hostCandidates(t))uninstrumented(t)
}
