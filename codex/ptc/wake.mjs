// One registry per app-server connection. Forward notifications from the first
// turn/started on each loaded thread. Only watch() opts a job into a new turn.
// Job names (including numeric command session IDs) are single-use per thread.
export function createWakeHost({start,log=()=>{},onError=()=>{},graceMs=80}){
  if(typeof start!=='function')throw TypeError('expected turn/start callback')
  if(!Number.isInteger(graceMs)||graceMs<0||graceMs>2147483647)throw RangeError('invalid graceMs')
  const threads=new Map()
  let closed=false
  function state(threadId){
    if(!threads.has(threadId))threads.set(threadId,{
      threadId,phase:'unknown',turns:new Set(),jobs:new Map(),done:new Set(),early:new Set()
    })
    return threads.get(threadId)
  }
  function stopTimer(s){
    clearTimeout(s.timer)
    s.timer=null
  }
  function disarm(s){
    s.phase='stopped'
    s.jobs.clear()
    s.early.clear()
  }
  const hasReady=s=>[...s.jobs.values()].some(job=>job.output)
  function schedule(s){
    if(s.phase==='idle'&&!s.timer&&!s.pending&&hasReady(s))s.timer=setTimeout(()=>dispatch(s),graceMs)
  }
  async function dispatch(s){
    s.timer=null
    if(threads.get(s.threadId)!==s||s.phase!=='idle'||s.pending)return
    const lines=[]
    for(const [key,job] of s.jobs)if(job.output){
      lines.push(job.output)
      s.done.add(key)
      s.jobs.delete(key)
    }
    if(!lines.length)return
    // Reserve the thread before invoking the transport. Its notifications may
    // arrive before the RPC resolves, including the entire next turn.
    s.pending=true
    s.phase='starting'
    const {threadId}=s
    log('wakeStart',threadId,lines.length)
    try{
      await start({threadId,input:[],toolOutput:{name:'job_complete',kind:'toolResult',output:lines.join('\n')}})
    }catch(error){
      if(threads.get(threadId)!==s)return
      // An ambiguous transport failure must never replay an accepted turn.
      if(s.phase==='starting')disarm(s)
      log('wakeError',threadId,String(error?.message??error))
      onError(error,threadId)
    }finally{
      s.pending=false
      if(threads.get(threadId)===s)schedule(s)
    }
  }
  function watch(threadId,source,name){
    if(closed)return false
    if(!threadId||typeof threadId!=='string')throw TypeError('expected threadId')
    if(!(source==='bg'&&typeof name==='string'&&/^[\w.-]{1,64}$/.test(name)||
      source==='command'&&validId(name)))throw TypeError('invalid job')
    const s=state(threadId),key=source+':'+name
    if(s.jobs.has(key)||s.done.has(key))return false
    s.jobs.set(key,{source,name:String(name)})
    log('wakeWatch',threadId,source,name)
    if(source==='command'&&s.early.delete(String(name)))ready(threadId,source,name)
    return true
  }
  // Synchronous acknowledgement lets the bridge suppress its in-turn notify.
  function ready(threadId,source,name,failed=false){
    const s=threads.get(threadId),key=source+':'+name,job=s?.jobs.get(key)
    if(!job)return s?.done.has(key)??false
    if(!job.output){
      job.output=job.source==='bg'?'bg("'+job.name+'") '+(failed?'failed':'ready'):'command session '+job.name+' exited'
      log('wakeReady',threadId,source,name,s.phase==='idle')
      schedule(s)
    }
    return true
  }
  function consume(threadId,source,name){
    const s=threads.get(threadId),key=source+':'+name
    if(!s?.jobs.delete(key))return false
    s.done.add(key)
    if(s.timer&&!hasReady(s))stopTimer(s)
    log('wakeConsume',threadId,source,name)
    return true
  }
  function notify(method,params){
    if(closed||!params?.threadId)return
    const {threadId,turn,item}=params
    if(method==='thread/closed')return close(threadId)
    if(method==='turn/started'&&turn?.id){
      const s=state(threadId)
      if(s.turns.has(turn.id))return
      s.turns.add(turn.id)
      stopTimer(s)
      s.turn=turn.id
      s.phase='active'
      s.early.clear()
      return
    }
    const s=threads.get(threadId)
    if(!s)return
    if(method==='turn/completed'&&s.phase==='active'&&turn?.id===s.turn){
      if(turn.status==='completed'){
        s.phase='idle'
        schedule(s)
      }else disarm(s)
    }
    if(method==='item/completed'&&item?.type==='commandExecution'&&item.exitCode!=null&&
      validId(item.processId)){
      const id=String(item.processId)
      // A fast process may exit before the caller receives its session_id.
      // Remember IDs only, for at most the current turn. Never retain stdout.
      if(!ready(threadId,'command',id)&&s.phase!=='stopped'){
        s.early.add(id)
        if(s.early.size>128)s.early.delete(s.early.values().next().value)
      }
    }
  }
  function close(threadId){
    if(threadId===undefined){
      closed=true
      for(const s of threads.values())stopTimer(s)
      threads.clear()
    }else{
      const s=threads.get(threadId)
      if(s)stopTimer(s)
      threads.delete(threadId)
    }
  }
  return {watch,ready,consume,notify,close}
}

function validId(id){
  return typeof id==='string'?/^\d{1,32}$/.test(id):Number.isSafeInteger(id)&&id>=0
}
