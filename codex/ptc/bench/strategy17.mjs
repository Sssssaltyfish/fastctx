import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'

const bound=(text,n=512)=>text.length>n?text.slice(0,n/2)+' … '+text.slice(-(n/2)):text
// Only model-authored requests are visible here. Dispatchers never supply a
// nested return, hidden verifier, a solution, a suite key or the actual gap.
export const clean=text=>String(text??'').replace(/\b(?:sk-|ghp_|github_pat_|Bearer\s+)[\w./+-]{12,}/gi,'[redacted]')
  .replace(/[a-z]:[\\/]+Users[\\/]+[^\\/]+[\\/].*?trial17-[\da-z]+[\\/]project\b/gi,'.')
  .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi,'[uuid]').replace(/\b\d{13}\b/g,'[time]')
export const summarize=program=>bound(clean(program).replace(/^\s*\/\/ @exec:[^\n]*\n/,'').replace(/\s+/g,' ').trim())
export const taskText=goal=>bound(clean(goal),2400)
// The latest nonempty tool response already sent to the main model.
// Never read a nested tool return or a private JS value for this purpose.
export function publicResult(body){
  const s=String(body??'').replace(/^Script (?:completed|running with cell ID \S+)\r?\nWall time [^\r\n]*\r?\nOutput:\r?\n/,'').trim()
  return s?bound(clean(s),1024):''
}
// A pre-drawn salt fixes a fair coin at each stage. Repeat the identical
// project with its complementary assignment. The ordinal counts only
// eligible reviews. Check the actual pair alignment before scoring.
export function draw(task,seed,ordinal){
  return createHash('sha256').update(JSON.stringify(['cnevrlnhdbdscwocf7w3u',task,seed,ordinal])).digest()[0]<128
}
export async function strategy({root,variant,goal,log,trace,seed}){
  const sessions=new Map()
  const task=taskText(goal)
  const options={mode:['bg','ack'].includes(variant)?'bg':'adaptive',telemetry,ackPublisher:variant==='ack'}
  let predict,planner,lastResult='',ordinal=0
  if(variant==='coin'||variant==='flip')predict=()=>{
    const immediate=draw(task,seed,++ordinal)!==(variant==='flip')
    return {label:immediate?'wake':'merge',ordinal,propensity:0.5}
  }
  if(variant==='local'){
    const file=process.env.PTC17_MODEL
    if(!file)throw Error('Set PTC17_MODEL')
    predict=(await import('./learn17/infer.mjs')).loadModel(file)
    log('frozen',createHash('sha256').update(readFileSync(file)).digest('hex'))
  }
  if(variant==='link'){
    const file=process.env.PTC17_LINK
    if(!file)throw Error('Set PTC17_LINK')
    predict=(await import('./link17.mjs')).loadLink(file)
    log('frozen',createHash('sha256').update(readFileSync(file)).digest('hex'))
  }
  if(variant==='pair'){
    const file=process.env.PTC17_LINK
    if(!file)throw Error('Set PTC17_LINK')
    predict=(await import('./linkPair17.mjs')).loadPair(file)
    log('frozen',createHash('sha256').update(readFileSync(file)).digest('hex'))
  }
  if(variant==='plan'||variant==='state'){
    const {openPlanner}=await import('./planner17.mjs')
    planner=await openPlanner({root,task,log,trace})
  }
  if(variant==='once'){
    const {oncePlanner}=await import('./rules17.mjs')
    planner=await oncePlanner({task,log,trace})
  }
  if(variant==='post')planner=(await import('./post17.mjs')).postReviewer({log,trace})
  if(variant==='schema')planner=(await import('./schema17.mjs')).schemaPlanner({goal:clean(goal),log,trace})
  if(planner||predict||variant==='merge')options.review={timeoutMs:variant==='post'?4500:100,mergeMs:14000,decide}
  function snapshot(session,source,owner,event){
    const active=sessions.get(session)?.active
    const a=active?.get(source),b=active?.get(owner)
    if(!a||!b)return null
    return {goal:task,pending:b.code,event:clean(event),etaMs:null,previous:a.code,
      ...(a.prior?{prior:a.prior}:{}),
      others:[...active].filter(([id])=>id!==source&&id!==owner).map(([,v])=>v.code).slice(-6)}
  }
  function telemetry({session,kind,cell,program,...rest}){
    const s=sessions.get(session)??{active:new Map()}
    sessions.set(session,s)
    if(kind==='launch'){
      const code=summarize(program)
      s.active.set(cell,{code,yielded:false,prior:lastResult})
    }
    if(kind==='yield'&&s.active.has(cell)){
      s.active.get(cell).yielded=true
      planner?.launch(session,cell,s.active)
    }
    if(kind==='finish'){
      s.active.delete(cell)
      planner?.finish(session,cell)
    }
    const {event,...fields}=rest
    trace('host',{session,kind,cell,...fields,
      ...(kind==='candidate'?{input:snapshot(session,rest.source,rest.owner,event)}:{}),
      ...(kind==='launch'?{code:s.active.get(cell).code}:{})})
  }
  function decide(info){
    const {session,owner,source,event}=info
    const input=snapshot(session,source,owner,event)
    if(!input)return 'wake'
    if(planner?.decide)return planner.decide(info,input)
    const when=performance.now()
    const result=predict?predict(input):planner?planner.lookup(session,source,owner,input,event):{label:'merge'}
    trace('policy',{session,source,owner,variant,...result,costUs:Math.round((performance.now()-when)*1000)})
    return result.label
  }
  const receive=['state','post','link','pair','schema'].includes(variant)?body=>{lastResult=publicResult(body)||lastResult}:null
  return {options,receive,close:async()=>{await planner?.close()}}
}
