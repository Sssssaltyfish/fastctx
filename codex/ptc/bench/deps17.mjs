// From the directory holding ptcNN-*.log and trialNN-... (Node 26):
// node --expose-internals repo/codex/ptc/bench/deps17.mjs [--studies 10,11,12,13,14,15,17] [--prefix deps17]
// Read-only trace analysis. Node's bundled Acorn parses JS without running it.
// Outputs describe retrospective evidence only. No scheduling targets are assigned.
import {readFileSync,readdirSync,existsSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {parseArgs} from 'node:util'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const acorn=createRequire(import.meta.url)('internal/deps/acorn/acorn/dist/acorn')
const {values:{studies='10,11,12,13,14,15,17',prefix='deps17'}}=parseArgs({options:{studies:{type:'string'},prefix:{type:'string'}}})
assert(/^\d+(,\d+)*$/.test(studies)&&/^[\w.-]+$/.test(prefix))
const selected=new Set(studies.split(',').map(Number))
const hash=x=>createHash('sha256').update(x).digest('hex').slice(0,20)
const read=f=>existsSync(f)?readFileSync(f,'utf8').replace(/^\uFEFF/,''):''
const unique=xs=>[...new Set(xs)]
const group=(xs,key,fn)=>Object.fromEntries(Object.entries(Object.groupBy(xs,key)).map(([k,v])=>[k,fn(v)]))
const count=(xs,key=x=>x)=>group(xs,key,v=>v.length)
const truth=(xs,key)=>xs.filter(key).length
const uuid=/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/ig
const parse=(path)=>read(path).split(/\r?\n/).flatMap((s,i)=>{
  if(!s.trim())return []
  const x=JSON.parse(s)
  x.line=i+1
  if(Array.isArray(x))x.ms=Math.round(Number(x[0])*1000)
  return [x]
})
const property=x=>x?.computed?x.property?.value:x?.property?.name
function name(x){
  if(x?.type==='Identifier')return x.name
  if(x?.type==='MemberExpression')return name(x.object)+'.'+property(x)
  return ''
}
const func=x=>/^(?:ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(x.type)
const verb=k=>/^(?:run|read|write|grep|replace|tree|glob|inspect_local_file|tools\.[\w$]+)(?:_text)?$/.test(k)
const sink=k=>['text','notify','store','bg'].includes(k)
const literal=x=>x?.type==='Literal'?x.value:x?.type==='TemplateLiteral'&&!x.expressions.length?x.quasis[0].value.cooked:undefined
function walk(x,visit,parents=[]){
  if(!x?.type)return
  visit(x,parents)
  for(const v of Object.values(x)){
    if(Array.isArray(v))for(const y of v)walk(y,visit,[...parents,x])
    else if(v?.type)walk(v,visit,[...parents,x])
  }
}
// Call-site counts exclude strings, comments and embedded shell programs.
// Simple variable flow suggests a sink. Shadowing and control flow remain unresolved.
function inspect(code){
  let ast
  try{ast=acorn.parse(code,{ecmaVersion:'latest',allowAwaitOutsideFunction:true,allowReturnOutsideFunction:true})}
  catch(e){return {errorLine:e.loc?.line??0,features:['parse-error'],stores:[],loads:[],calls:[],numbers:[]}}
  const features=new Set(),stores=[],loads=[],calls=[],numbers=[],vars=new Set(),bindings=[]
  walk(ast,(x,p)=>{
    if(x.type==='Literal'&&Number.isInteger(x.value)&&x.value>0)numbers.push(String(x.value))
    if(x.type==='Literal'&&typeof x.value==='string'||x.type==='TemplateElement'){
      const s=x.type==='TemplateElement'?x.value.raw:x.value
      if(/Promise\.(all|race|allSettled)\s*\(/.test(s))features.add('promise-in-string')
      if(/\b(?:Start-Job|Start-Process|spawn|execFile)\b|&\s*[\w$]+=\$!|\bwait\s+["']?\$/.test(s))features.add('possible-child-orchestration')
    }
    if(func(x)&&x.async)features.add('async-function')
    if(x.type==='VariableDeclarator'&&x.id.type==='Identifier'&&x.init)bindings.push([x.id.name,x.init])
    if(x.type!=='CallExpression')return
    const k=name(x.callee),scope=p.findLast(func)
    if(['Promise.all','Promise.race','Promise.allSettled','Promise.any'].includes(k))features.add(k)
    if(k.endsWith('.then'))features.add('then')
    if(k==='tools.exec_command')features.add('native-launch-site')
    if(k==='tools.write_stdin')features.add('native-poll-site')
    if(k==='bg')features.add(x.arguments.length>1?'bg-start-site':'bg-join-site')
    if(k==='eval')features.add('dynamic-code')
    if(k==='store'||k==='load'){
      features.add(k)
      const key=literal(x.arguments[0])
      if(typeof key==='string')(k==='store'?stores:loads).push({key,value:x.arguments[1],at:x.start})
    }
    if(scope?.async&&verb(k))features.add('api-in-async-function')
    if(scope?.async&&sink(k))features.add('sink-in-async-function')
    if(verb(k)&&p.some(y=>y.type==='CallExpression'&&name(y.callee)==='text'))features.add('direct-print')
    if(verb(k)||sink(k)||k==='load'||k.startsWith('Promise.')||k.endsWith('.then'))calls.push({k,x})
  })
  function hasData(x){
    let yes=false
    walk(x,(n,p)=>{
      if(n.type==='CallExpression'&&(verb(name(n.callee))||name(n.callee)==='bg'||name(n.callee).startsWith('Promise.')))yes=true
      if(n.type==='Identifier'&&vars.has(n.name)&&p.at(-1)?.property!==n)yes=true
    })
    return yes
  }
  for(const [k,v] of bindings)if(hasData(v))vars.add(k)
  for(const it of stores){
    const v=literal(it.value)
    it.kind=typeof v==='string'?(v.includes('write_stdin')?'poll-helper':'literal'):hasData(it.value)?'result-expression':'other'
    delete it.value
  }
  for(const {k,x} of calls)if(sink(k)&&x.arguments.some(hasData))features.add('result-to-'+k)
  if(features.has('Promise.all')&&features.has('sink-in-async-function'))features.add('possible-branch-output')
  return {features:[...features].sort(),stores,loads,calls:calls.map(x=>x.k),numbers:unique(numbers)}
}

function inspectSteps(calls){
  const outputs=Map.groupBy(calls.filter(x=>x.type==='output'),x=>x.id)
  let cell=0
  return calls.filter(x=>x.type==='call').map((x,i)=>{
    const out=outputs.get(x.id)??[]
    const step=i+1
    const exec=x.name==='exec'
    const host=calls.find(c=>c.type==='host'&&c.kind==='launch'&&c.line>x.line&&c.line<(out[0]?.line??Infinity))
    const yielded=out.find(y=>/^Script running with cell ID \d+/.test(y.body))?.body.match(/cell ID (\d+)/)?.[1]
    const id=exec?String(++cell):String(JSON.parse(x.code).cell_id)
    const a=exec?inspect(x.code):{features:[],stores:[],loads:[],calls:[],numbers:[]}
    return {...x,step,exec,cell:host?.cell??yielded??id,cellBasis:host?'host':yielded||!exec?'wire':'ordinal',
      out,end:out[0]?.ms,hostLine:host?.line,...a}
  })
}
const refer=x=>x&&({step:x.step,line:x.line,id:x.id,ms:x.ms,cell:x.cell,tool:x.name})
function cacheLinks(steps){
  const latest=new Map(),links=[]
  for(const s of steps){
    for(const l of s.loads){
      const v=latest.get(l.key)
      if(!v)continue
      const link={from:v.step,to:s.step,slot:v.slot,kind:v.kind,producerReturned:v.ready}
      links.push(link)
      if(v.kind==='poll-helper'&&s.features.includes('dynamic-code'))s.features.push('loaded-poll-helper')
    }
    for(const [i,k]of s.stores.entries())latest.set(k.key,{step:s.step,slot:i+1,kind:k.kind,ready:/^Script completed/.test(s.out[0]?.body)})
  }
  return links
}
function sessionLinks(steps){
  const launches=new Map(),links=[],batches=[]
  for(const s of steps){
    const chunks=[]
    for(const y of s.out)for(const m of y.body.matchAll(/\{"chunk_id":"[^"]+".*?"output":"(?:\\.|[^"\\])*"\}/g)){
      try{const row=JSON.parse(m[0]);chunks.push({id:row.session_id&&String(row.session_id),line:y.line,
        ms:y.ms,wallMs:Math.round(row.wall_time_seconds*1000),exit:row.exit_code})}catch{}
    }
    const poll=s.features.some(k=>['native-poll-site','loaded-poll-helper'].includes(k))
    const targets=poll?s.numbers.filter(id=>launches.has(id)):[]
    const waiting=chunks.filter(c=>c.id&&targets.includes(c.id))
    const exited=chunks.filter(c=>c.exit!=null)
    const missing=targets.filter(id=>!waiting.some(c=>c.id===id))
    if(targets.length>1&&s.features.includes('Promise.all')){
      const complete=chunks.length===targets.length&&waiting.length+exited.length===targets.length
      const sum=chunks.reduce((n,c)=>n+c.wallMs,0)
      // Sum of measured poll durations exceeding the entire exec window proves
      // overlap of observations. It says nothing about CPU or process concurrency.
      const duration=s.end-s.ms
      batches.push({step:s.step,targets,wallMs:chunks.map(c=>c.wallMs),execMs:duration,complete,
        concurrentPollEvidence:complete&&s.out[0].body.startsWith('Script completed')&&sum>duration+100,
        exited:exited.length,pending:waiting.length})
    }
    for(const id of targets){
      const observed=waiting.find(c=>c.id===id)
      const terminal=missing.length===1&&exited.length===1&&chunks.length===targets.length&&!s.features.includes('native-launch-site')?exited[0]:null
      links.push({session:id,from:launches.get(id).step,to:s.step,
        state:observed?'running':terminal?'exit-by-elimination':'requested',resultLine:(observed??terminal)?.line})
    }
    for(const c of chunks)if(c.id&&!launches.has(c.id))launches.set(c.id,{step:s.step,line:c.line})
  }
  return {launches:[...launches].map(([id,v])=>({id,...v})),links,batches}
}
function bgLinks(events,steps){
  const active=new Map(),records=[]
  for(const e of events.filter(e=>e[1]==='bg')){
    const [,,kind,key,cell]=e
    const s=steps.find(x=>x.exec&&x.cell===cell)
    const ref={eventLine:e.line,ms:e.ms,step:s?.step,cell}
    if(kind==='start'){
      const r={slot:records.length+1,start:ref,joins:[]}
      records.push(r);active.set(key,r)
    }else{
      const r=active.get(key)
      if(!r)continue
      if(kind==='settle')r.settle={...ref,listeners:e[5],error:e[6]}
      if(kind==='join')r.joins.push({...ref,ready:e[5]})
    }
  }
  return records
}

const jobType=e=>e[2]==='mcpToolCall'?e[4]:e[2]
function jobs(events,calls,steps){
  const relevant=events.filter(e=>['item/started','item/completed'].includes(e[1])&&['commandExecution','mcpToolCall'].includes(e[2]))
  const clock=calls.filter(c=>c.type==='clock')
  const open=new Map(),bound=new Set(),pairs=[],dispatched=new Set()
  const starts=steps.filter(x=>x.exec)
  for(const x of relevant){
    const tool=jobType(x),precise=String(x[0]).split('.')[1]?.length===3
    const tol=precise?5:55
    const c=clock.find(c=>!bound.has(c.line)&&c.event===x[1]&&c.tool===tool&&Math.abs(c.ms-x.ms)<=tol)
    if(c)bound.add(c.line)
    const key=c?'clock:'+c.id:tool+':'+hash(JSON.stringify(x[7]??null))
    const ms=c?.ms??x.ms,error=c||precise?1:50
    if(x[1]==='item/started'){
      const live=open.get(key)??[]
      // A submitted tool may spend seconds queued. Match one dispatch only
      // once. Submit order within the same owner is immaterial here.
      const queue=events.filter(e=>e.line<x.line&&e[1]==='dispatched'&&e[3]===tool&&!dispatched.has(e.line))
      const d=unique(queue.map(e=>e[2])).length===1?queue[0]:undefined
      if(d)dispatched.add(d.line)
      const near=steps.filter(s=>s.ms<=ms+error&&s.end>=ms-error)
      const command=String(x[7]?.command??(typeof x[7]==='string'?x[7]:''))
      const token=command.split('-Command ').at(-1).replace(/^["']|["']$/g,'').split(/\r?\n/)[0].trim().slice(0,80)
      const literal=token.length>=12?starts.filter(s=>s.ms<=ms+error&&s.code.includes(token)):[]
      const tagged=literal.length===1?literal[0]:undefined
      const owner=d?starts.find(s=>s.cell===d[2]):tagged??(near.length===1?starts.find(s=>s.cell===near[0].cell):null)
      const match=d?'dispatch':tagged?'unique-command':owner?near[0].exec?'exec-window':'wait-window':'unresolved'
      const kind=tool==='run'||tool==='commandExecution'?'command':'other'
      live.push({start:x.line,ms,error,tool,kind,owner:owner?.step,match,clockStart:c?.line,toolId:c?.id,command})
      if(live.length>1)for(const p of live)p.ambiguous=true
      open.set(key,live)
    }else{
      const s=open.get(key)?.shift()
      if(!s||s.ambiguous||ms<s.ms)continue
      pairs.push({...s,end:x.line,until:ms,endError:error,clockEnd:c?.line,status:x[5]})
    }
  }
  pairs.sort((x,y)=>x.ms-y.ms||x.start-y.start)
  const overlap=[],close=[]
  for(let i=0;i<pairs.length;i++)for(let j=i+1;j<pairs.length;j++){
    const x=pairs[i],y=pairs[j]
    if(y.ms>x.until+100)break
    const ms=Math.min(x.until,y.until)-y.ms
    if(ms<=0)continue
    const lower=Math.min(x.until-x.endError,y.until-y.endError)-Math.max(x.ms+x.error,y.ms+y.error)
    const scope=!x.owner||!y.owner?'unknown':x.owner===y.owner?'same-exec':'different-execs'
    const record={startLines:[x.start,y.start],ms,lowerBoundMs:lower,scope,commandPair:x.kind==='command'&&y.kind==='command'}
    if(lower>0)overlap.push(record);else close.push(record)
  }
  return {startCount:truth(relevant,x=>x[1]==='item/started'),pairs,overlap,close}
}
function identifierLinks(calls,steps){
  const seen=new Set(),tokens=new Map(),links=[]
  for(const c of calls){
    if(c.type==='output'){
      for(const k of c.body.match(uuid)??[])if(!seen.has(k)&&!tokens.has(k))tokens.set(k,c)
    }
    if(c.type==='call'){
      const to=steps.find(s=>s.id===c.id)
      for(const k of unique(c.code.match(uuid)??[])){
        const from=tokens.get(k)
        if(from&&from.ms<=c.ms&&!seen.has(k))links.push({outputLine:from.line,outputMs:from.ms,
          from:steps.find(s=>s.id===from.id)?.step,to:to.step,lagMs:c.ms-from.ms,
          operation:/channel\.mjs commit/.test(c.code)?'commit':/receipt\.txt/.test(c.code)?'save-receipt':'other'})
        seen.add(k)
      }
    }
  }
  return links
}
// Validate actual dependent use in the two-regional-fetch protocol. The checker
// independently compares the acknowledgement key with the first record and
// measures process timing. An API-level call can include several child jobs.
function acknowledge(events,steps,api,bg){
  const verify=events.find(e=>e[1]==='verification'&&typeof e.at(-1)?.exact==='boolean'&&e.at(-1)?.winner)
  const v=verify?.at(-1)
  if(!v||!v.exact||v.lag<0||v.lead<=0)return
  const fetch=api.pairs.filter(j=>/node fetch\.mjs (east|west)\b/.test(j.command))
  const ack=api.pairs.find(j=>/node fetch\.mjs ack\b/.test(j.command)&&j.command.match(uuid))
  const race=steps.find(s=>s.features.includes('Promise.race'))
  const controller=steps.find(s=>s.exec&&s.code.includes('fetch.mjs ack')&&s.code.includes('receipt'))
  const first=fetch.find(j=>j.command.includes('fetch.mjs '+v.winner))
  const other=fetch.find(j=>j!==first)
  const out={verificationLine:verify.line,lagMs:v.lag,leadMs:v.lead,processOverlapMs:v.overlap,exactKey:true}
  if(!ack||!first||!other||!controller||!race&&!controller.features.includes('async-function')){
    const commands=api.pairs.filter(j=>j.kind==='command')
    const packed=commands.length===1&&['fetch.mjs','east','west','ack'].every(k=>commands[0].command.includes(k))
    return {...out,where:packed?'one-command':'unresolved',commandJobs:commands.map(j=>j.start)}
  }
  if(first.end>=ack.start||ack.start>=other.end||controller.ms>first.until+first.endError||
    ack.owner!==controller.step||!controller.out.length||controller.end<ack.ms-ack.error)return {...out,where:'unresolved'}
  const attached=bg.filter(b=>b.joins.some(j=>j.step===controller.step&&j.ready===false)).length>=2
  const internal=first.owner===controller.step&&other.owner===controller.step
  return {...out,where:attached?'bg-race-consumer':internal?race?'same-exec-race':'same-exec-async-handler':'unresolved',
    controller:controller.step,first:first.start,second:other.start,ack:ack.start,ackMs:ack.ms,jsReturnMs:controller.end,
    interveningCalls:steps.filter(x=>x.ms>first.until&&x.ms<ack.ms).map(x=>x.step)}
}
function observations(calls,events,steps){
  const out=[],seen=new Set()
  for(const h of calls.filter(c=>c.type==='host'&&c.kind==='candidate')){
    const k=[h.session,h.source,h.kindOfResult==='notify'?'signal':'completion'].join(':')
    if(seen.has(k))continue
    seen.add(k)
    const wait=steps.findLast(s=>!s.exec&&s.cell===String(h.owner)&&s.line<h.line)
    const producer=steps.findLast(s=>s.exec&&s.cell===String(h.source)&&s.line<h.line)
    const match=event=>events.find(e=>e.ms>=h.ms-1&&e.ms<=(wait?.end??Infinity)+1&&e[1]===event&&e[2]===h.source&&e[3]===h.owner)
    const next=wait&&steps[wait.step]
    const distinct=h.owner!==h.source
    const printed=!!h.input?.event
    const policy=calls.find(x=>x.type==='policy'&&x.session===h.session&&x.owner===h.owner&&
      x.source===h.source&&x.line>h.line&&x.ms<=(wait?.end??Infinity))
    out.push({line:h.line,ms:h.ms,sourceStep:producer?.step,waitStep:wait?.step,
      kind:h.kindOfResult,distinct,printed,policyLine:policy?.line,
      ordinary:distinct&&h.kindOfResult==='done'&&!h.unsuccessful&&printed,
      wakeLine:match('wake')?.line,deliveryLine:match('delivery')?.line,waitEnd:wait?.end,nextStep:next?.step,
      followup:!next?'no-more-calls':next.exec?'execution':next.cell===wait.cell?'repeat-wait':'other-wait'})
  }
  return out
}
// One episode per earlier command completion regardless of peer count. A
// still-running command does not imply a separate yielded peer or host watch.
function episodes(steps,api,candidates){
  const cmd=api.pairs.filter(j=>j.kind==='command')
  const records=[]
  for(const j of cmd){
    const peers=cmd.filter(p=>p.ms+p.error<j.until-j.endError&&p.until-p.endError>j.until+j.endError)
    if(!peers.length)continue
    const during=steps.find(s=>s.ms<=j.until-j.endError&&s.end>=j.until+j.endError)
    const next=steps.find(s=>s.ms>j.until+j.endError)
    const owner=steps[j.owner-1]
    const same=j.owner&&peers.every(p=>p.owner===j.owner)
    const other=peers.filter(p=>p.owner&&j.owner&&p.owner!==j.owner)
    const competing=during&&!during.exec&&other.some(p=>steps[p.owner-1]?.cell===during.cell)
    const candidate=candidates.find(c=>c.distinct&&c.sourceStep===j.owner&&c.waitStep===during?.step&&
      c.ms>=j.until-j.endError&&c.ms<=j.until+500)
    records.push({firstStartLine:j.start,completedMs:j.until,peerStartLines:peers.map(p=>p.start),
      duringStep:during?.step,owningStep:j.owner,nextStep:next?.step,nextTool:next?.name,candidateLine:candidate?.line,
      boundary:same?'same-exec-only':!other.length?'unresolved':competing?'waiting-on-peer':
        during?.exec?'executing':during?'other-wait':'between-or-edge',
      ownCellYielded:owner?.out.some(x=>x.ms<=j.until-j.endError&&x.body.startsWith('Script running with cell ID'))??false})
  }
  return records
}
// Verified dependency windows come from the benchmark's artifact checker.
// The command shape establishes where the follow-on was programmed. Causal
// necessity, scheduling benefit and command internals are not inferred.
function verifiedEdges(events,steps,api){
  const verification=events.find(e=>e[1]==='verification'&&e.at(-1)?.windows)
  if(!verification)return []
  const v=verification.at(-1),w=v.windows,links=[]
  for(const key of Object.keys(v.lagMs??{})){
    const repair=key.startsWith('fix-'),snapshot=key.match(/^snapshot-(east|west)$/)
    if(!repair&&!snapshot)continue
    const parent=repair?'inventory':snapshot[1],child=repair?'approved-fix':key
    if(!w[parent]||!w[key]||w[key].start<w[parent].end)continue
    const relevant=api.pairs.filter(j=>j.kind==='command'&&(repair?
      j.command.includes('node vault.mjs inventory')||j.command.includes('node vault.mjs '+key):
      j.command.includes('node restore.mjs '+parent)||j.command.includes('node snapshot.mjs '+parent)||
        /execFile/.test(j.command)&&j.command.includes('snapshot')&&j.command.includes('restore')))
    const combined=relevant.find(j=>repair?(j.command.match(/node vault\.mjs/g)??[]).length>1&&j.command.includes('approved'):
      j.command.includes('restore')&&j.command.includes('snapshot'))
    const follow=repair&&relevant.find(j=>j.command.includes('node vault.mjs '+key))
    const use=follow&&steps[follow.owner-1]
    const shown=use&&steps.flatMap(s=>s.out).find(y=>y.ms<use.ms&&y.body.includes(key))
    const later=shown&&use.code.includes(key)
    const loc=combined&&relevant.length===1?'one-command':later?'new-request-with-returned-key':'unresolved'
    links.push({verificationLine:verification.line,parent,child,lagMs:v.lagMs[key],
      overlapsSibling:Object.values(w).some(s=>s!==w[key]&&s.start<w[key].start&&s.end>w[key].start),
      location:loc,startLines:relevant.map(j=>j.start),requestSteps:unique(relevant.map(j=>j.owner)),
      previousOutput:shown?.line,laterStep:later?use.step:undefined})
  }
  return links
}
const familyOf=s=>['inproc','join','relay'].includes(s)?'regional-fetch':
  ['dispatch','archive','verify','rendezvous','renewal','balance'].includes(s)?'two-channel':s
function trial(meta,calls,events){
  const steps=inspectSteps(calls),execs=steps.filter(x=>x.exec),cache=cacheLinks(steps)
  const api=jobs(events,calls,steps),bg=bgLinks(events,steps)
  const native=sessionLinks(steps),returned=identifierLinks(calls,steps),candidates=observations(calls,events,steps)
  const ack=acknowledge(events,steps,api,bg)
  const records=steps.map(s=>{
    const n=steps[s.step]
    const item={...refer(s),endMs:s.end,cellBasis:s.cellBasis,hostLine:s.hostLine,
      outputs:s.out.map(o=>({line:o.line,ms:o.ms,bytes:o.bytes})),nextStep:n?.step}
    if(!s.exec)return item
    const key=hash(s.code.replace(/\r\n/g,'\n').trim())
    const features=unique(s.features)
    const owned=api.pairs.filter(j=>j.owner===s.step)
    const command=owned.filter(j=>j.kind==='command')
    const commandPair=api.overlap.some(x=>x.commandPair&&x.startLines.every(l=>command.some(j=>j.start===l)))
    const branch=features.includes('Promise.all')||features.includes('Promise.allSettled')
    const polls=native.batches.some(x=>x.step===s.step)
    const joins=truth(bg,b=>b.joins.some(j=>j.step===s.step))
    const shape=features.includes('Promise.race')?'race':branch?polls?'session-polls':joins>1?'bg-join':commandPair?'parallel-commands':'other-join':
      features.includes('then')?'then':features.includes('async-function')?'async-other':undefined
    return {...item,key,features,shape,errorLine:s.errorLine,ownedStarts:owned.map(x=>x.start),
      nextKind:!n?'no-more-calls':n.exec?'execution':n.cell===s.cell?'collect-this-cell':'other-wait'}
  })
  return {...meta,steps:records,cache,native,bg,returned,candidates,ack,episodes:episodes(steps,api,candidates),
    verifiedEdges:verifiedEdges(events,steps,api),api:{...api,pairs:api.pairs.map(({command,...j})=>j)}}
}

const flags={
  ordinaryCandidate:r=>r.candidates.some(c=>c.ordinary),
  policyInvoked:r=>r.candidates.some(c=>c.policyLine),
  sameCellSignal:r=>r.candidates.some(c=>!c.distinct&&c.kind==='notify'),
  verifiedCommandChain:r=>r.verifiedEdges.some(x=>x.location==='one-command'),
  verifiedNewRequest:r=>r.verifiedEdges.some(x=>x.location==='new-request-with-returned-key'),
  waitedOnPeer:r=>r.episodes.some(x=>x.boundary==='waiting-on-peer'),
  hasHost:r=>r.steps.some(s=>s.hostLine),
  parallelPoll:r=>r.native.batches.some(b=>b.concurrentPollEvidence),
  apiOverlap:r=>r.api.overlap.length,
  commandOverlap:r=>r.api.overlap.some(x=>x.commandPair),
  sameExecCommands:r=>r.api.overlap.some(x=>x.commandPair&&x.scope==='same-exec'),
  differentExecCommands:r=>r.api.overlap.some(x=>x.commandPair&&x.scope==='different-execs'),
  jsFirstAction:r=>r.ack&&/^(?:bg-race|same-exec)/.test(r.ack.where),
  jsFirstActionWithOverlap:r=>r.ack&&/^(?:bg-race|same-exec)/.test(r.ack.where)&&r.ack.processOverlapMs>0,
  crossStepUuid:r=>r.returned.length,
  nativeSession:r=>r.native.launches.length,
  storedKeyReuse:r=>r.cache.length,
  staticResultReuse:r=>r.cache.some(x=>x.kind==='result-expression'&&x.producerReturned),
  bgStarted:r=>r.bg.length,
  bgAwaited:r=>r.bg.some(b=>b.joins.some(j=>j.ready===false)),
  bgRetrievedReady:r=>r.bg.some(b=>b.joins.some(j=>j.ready===true)),
  explicitWait:r=>r.steps.some(s=>s.tool==='wait'),
  candidate:r=>r.candidates.length,
  promiseJoin:r=>r.steps.some(s=>s.features?.some(k=>['Promise.all','Promise.allSettled'].includes(k))),
  race:r=>r.steps.some(s=>s.features?.includes('Promise.race')),
  nestedSource:r=>r.steps.some(s=>s.features?.includes('promise-in-string'))
}
function compact(rows){
  const steps=rows.flatMap(r=>r.steps)
  return {trials:rows.length,execs:truth(steps,x=>x.tool==='exec'),waits:truth(steps,x=>x.tool==='wait'),
    ...Object.fromEntries(Object.entries(flags).map(([k,fn])=>[k,truth(rows,fn)]))}
}
function stats(rows){
  const execs=rows.flatMap(r=>r.steps.filter(s=>s.tool==='exec')),jobs=rows.flatMap(r=>r.api.pairs)
  const pairs=rows.flatMap(r=>r.api.overlap),bg=rows.flatMap(r=>r.bg),joins=bg.flatMap(b=>b.joins)
  const cache=rows.flatMap(r=>r.cache),polls=rows.flatMap(r=>r.native.batches)
  const sessions=rows.flatMap(r=>r.native.links),candidates=rows.flatMap(r=>r.candidates)
  return {...compact(rows),families:unique(rows.map(r=>r.family)).length,
    episodes:count(rows.flatMap(r=>r.episodes),x=>x.boundary),
    verifiedDependencies:count(rows.flatMap(r=>r.verifiedEdges),x=>x.location),
    featureFamilies:group(Object.keys(flags),x=>x,([k])=>unique(rows.filter(flags[k]).map(r=>r.family)).length),
    distinctPrograms:unique(execs.map(x=>x.key)).length,featureCells:count(execs.flatMap(x=>x.features)),
    shapes:group(execs.filter(x=>x.shape),x=>x.shape,xs=>({cells:xs.length,distinct:unique(xs.map(x=>x.key)).length,next:count(xs,x=>x.nextKind)})),
    api:{starts:rows.reduce((n,r)=>n+r.api.startCount,0),matched:jobs.length,exactClockId:truth(jobs,j=>j.toolId),
      ownership:count(jobs,j=>j.match),allPairs:pairs.length,commandPairs:count(pairs.filter(p=>p.commandPair),p=>p.scope),
      belowResolution:rows.reduce((n,r)=>n+r.api.close.length,0)},
    links:{cache:count(cache,x=>x.kind),nativePolls:count(sessions,x=>x.state),parallelBatches:polls.length,
      measuredParallelBatches:truth(polls,x=>x.concurrentPollEvidence),backgroundJobs:bg.length,settled:truth(bg,b=>b.settle),
      joinedWhileRunning:truth(joins,j=>j.ready===false),joinedAfterSettle:truth(joins,j=>j.ready===true),
      returnedUuid:count(rows.flatMap(r=>r.returned),x=>x.operation),receiptProof:count(rows.filter(r=>r.ack),r=>r.ack.where),
      candidates:count(candidates,c=>c.followup),candidateKinds:count(candidates,c=>c.kind),
      ordinaryFollowup:count(candidates.filter(c=>c.ordinary),c=>c.followup)}}
}
const rows=[],audit=[],seen=new Set()
for(const log of readdirSync('.').sort()){
  const m=log.match(/^ptc(\d+)-([^-]+)-(.+)-([^-]+)\.log$/)
  if(!m||!selected.has(+m[1]))continue
  const [,id,batch,suite,variant]=m
  const key=read(log).match(new RegExp('\\btrial'+id+'-[a-zA-Z0-9]{6}\\b'))?.[0]
  const meta={log,study:+id,batch,suite,variant,trial:key,family:familyOf(suite)}
  const entry={...meta}
  audit.push(entry)
  if(!key){entry.status='no-trial';continue}
  if(seen.has(key)){entry.status='duplicate';continue}
  seen.add(key)
  const raw=read(key+'/events.jsonl')
  if(!raw||!existsSync(key+'/calls.jsonl')){entry.status='missing-trace';continue}
  if(!/^\["[\d.]+","exit",/m.test(raw)){entry.status='no-exit-record';continue}
  const events=parse(key+'/events.jsonl'),calls=parse(key+'/calls.jsonl')
  if(!calls.some(c=>c.type==='call')){entry.status='no-calls';continue}
  entry.status='included'
  rows.push(trial(meta,calls,events))
}
const history=rows.filter(r=>r.study<17),current=rows.filter(r=>r.study===17)
const summary={logs:audit.length,uniqueTrials:seen.size,status:count(audit,x=>x.status),
  all:stats(rows),history:stats(history),current:stats(current),
  natural:stats(current.filter(r=>['captions','switchyard'].includes(r.suite))),
  field:stats(current.filter(r=>['buildfarm','riverflow'].includes(r.suite))),
  free:stats(current.filter(r=>['captions','switchyard','buildfarm','riverflow','arc','chess'].includes(r.suite))),
  discovery:stats(current.filter(r=>['p1','p2','f1','f2'].includes(r.batch))),
  publisherStudy:stats(current.filter(r=>['p3','p4'].includes(r.batch))),
  upstream:stats(current.filter(r=>['arc','chess'].includes(r.suite))),
  controlled:stats(current.filter(r=>r.family==='two-channel')),
  study:group(rows,x=>x.study,compact),family:group(rows,x=>x.family,compact),currentBySuite:group(current,x=>x.suite,compact),
  currentByBatch:group(current,x=>x.batch,compact),
  evidence:Object.fromEntries(Object.entries(flags).map(([k,fn])=>[k,rows.filter(fn).map(x=>x.trial)])),
  notes:[
    'Boolean counts outside nested objects count distinct trials, except execs and waits. Properties may overlap.',
    'Rows require a matching log, call data and exit event, including failed grades. Rerun to capture later exits.',
    'Unique programs hash trimmed model-authored source with line endings normalized. This does not remove equivalent implementations.',
    'Features represent syntax in the outer JS. Functions may be untaken. Embedded scripts and eval strings are not treated as outer calls.',
    'A cache link matches a static key to the closest earlier store. A result expression is a possible data path, not runtime proof.',
    'API intervals cover host tool lifetimes, not child CPU times. Overlap requires positive duration after accounting for clock resolution.',
    'Clock IDs pair both endpoints where available. Older logs pair identical tool and arguments when unique. Cell ownership by window is inferred.',
    'A native observation batch can overlap even if underlying command jobs do not. Numeric session references are corroborated separately by returned session IDs.',
    'Host bg events distinguish live and already settled consumers. Fresh UUID reuse links output to a later model-authored request, without establishing necessity.',
    'Receipt proof requires the independent verifier, ordered API events and a controller submitted before the first result. Single-shell cases stay separate.',
    'Candidate counts require host telemetry. Zero in an uninstrumented run is not evidence of no scheduling opportunity.',
    'Episodes count an earlier command ending while one or more other commands remain live. Owner and peer links use dispatch, literals or call windows.',
    'Verified dependencies require artifact timing plus submitted command structure. One-command includes shell pipelines and child processes.',
    'Task family aliases put join, relay, inproc together and the six controlled channel workloads together.',
    'A host candidate can be a notification from its own cell. ordinaryCandidate requires a distinct cell, printed text and an ordinary completion. policyInvoked requires a policy record.'
  ],audit}
writeFileSync(prefix+'-trials.jsonl',rows.map(r=>JSON.stringify(r)+'\n').join(''))
writeFileSync(prefix+'-summary.json',JSON.stringify(summary,null,2)+'\n')
console.log(JSON.stringify({logs:audit.length,status:summary.status,all:summary.all,history:compact(history),current:compact(current)},null,2))
