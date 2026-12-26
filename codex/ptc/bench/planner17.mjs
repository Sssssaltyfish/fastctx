// One forecast for each newly overlapping pair. There is no result, test
// oracle, future time, or on-demand LLM call in lookup().
import {basename} from 'node:path'
import {openReviewer} from './luna16.mjs'

export async function openPlanner({task,trace,log,open=()=>openReviewer({compact:true})}){
  const entries=new Map(),outstanding=new Set()
  const key=(s,a,b)=>JSON.stringify([s,a,b].map(String))
  let requests=0,closed=false
  function launch(session,cell,active){
    if(closed)return
    const live=[...active].filter(([,v])=>v.yielded)
    if(live.length!==2||!live.some(([id])=>id===cell))return
    const ids=live.map(([id])=>id),pair=ids.map((id,i)=>key(session,id,ids[1-i]))
    if(entries.has(pair[0]))return
    // Restrict speculative spending to long operations. Explicit bg publishers
    // signal readiness themselves. A planner decision could never affect them.
    const programs=live.map(([,v])=>v.code)
    if(programs.some(p=>/(?:^|[^\w.])bg\s*\(/.test(p)||/\bnotify\s*\(/.test(p)))return
    if(requests>=4||outstanding.size)return
    const number=++requests,started=performance.now()
    const state={session,ids,number,status:'pending',started}
    for(const k of pair)entries.set(k,state)
    const prior=live[0][1].prior
    const rows=programs.map((candidate,i)=>({id:ids[i],goal:task,candidate,pending:programs[1-i],
      ...(prior?{prior}:{})}))
    trace('forecastStart',{number,session,ids,...(prior?{prior}:{})})
    async function run(){
      const reviewer=await open()
      try{
        log('forecastDir',basename(reviewer.root))
        const r=await reviewer.judge('forecast',rows,'future')
        const ms=Math.round(performance.now()-started)
        state.status=r.valid?'ready':'invalid'
        state.ready=performance.now()
        state.labels=r.labels
        trace('forecast',{session,number,ids,elapsed:ms,labels:r.labels,valid:r.valid,usage:r.usage,
          model:r.model,tools:r.tools,approval:r.approval,sandbox:r.sandbox})
      }finally{await reviewer.close()}
    }
    const p=run().catch(e=>{
      state.status='failed'
      log('forecastError',number,String(e.message).slice(0,180))
    }).finally(()=>outstanding.delete(p))
    outstanding.add(p)
  }
  function lookup(session,source,owner){
    const state=entries.get(key(session,source,owner))
    if(!state||state.status!=='ready')return {label:'wake',forecast:state?.status??'absent'}
    const kind=state.labels[state.ids.indexOf(source)]
    return {label:kind==='JOIN'?'merge':'wake',forecast:kind,number:state.number,leadMs:Math.round(performance.now()-state.ready)}
  }
  function finish(session,cell){
    for(const [k,v] of entries)if(v.session===session&&v.ids.includes(cell))entries.delete(k)
  }
  async function close(){
    closed=true
    await Promise.allSettled([...outstanding])
    entries.clear()
  }
  return {launch,lookup,finish,close}
}
