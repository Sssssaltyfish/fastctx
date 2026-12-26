// Optional Code Mode observer. A yielded program owns its nested results.
// Collect public cell results at output boundaries or while waiting for a peer.
import {randomUUID} from 'node:crypto'
import {field as f,fields,frames,get,str,replace,message as m} from './grpc.mjs'
import {background,unary} from './background.mjs'
import {Estimates,commandKey} from './eta.mjs'

const text=value=>f(2,f(1,f(1,value)))
const ms=()=>performance.now()
const bodyText=out=>{
  const parts=[]
  for(const x of out)if(x.tag===2){
    const body=get(fields(x.value),1)
    if(!body)return null // Audio and images remain with their owner's Wait.
    parts.push(str(fields(body),1))
  }
  return parts.join('')
}
const number=(fields,tag,fallback)=>Number(get(fields,tag)??fallback)
function preview(data,cap){
  const outcome=fields(data)
  const parts=bodyText(outcome)
  if(parts===null||Buffer.byteLength(parts)<=cap)return data
  // A later explicit wait may have a lower budget than the host observation.
  // UTF-8 bytes bound text tokens even for unusual scripts.
  const note='[shortened]\n'
  const prefix=Buffer.from(parts).subarray(0,Math.max(0,cap-note.length)).toString().replace(/\uFFFD$/,'')
  return m(...outcome.filter(x=>x.tag!==2).map(x=>x.raw),text((note+prefix).slice(0,cap)))
}
async function inspect(up,state,cell,id=randomUUID(),limit=1){
  const packet=m(f(1,state.id),f(2,cell.id),f(3,id),f(4,limit),f(5,cell.cap))
  return get(fields(await unary(up,'Wait',packet)),1)
}
function callInfo(ev){
  const name=str(fields(get(ev,6)),1)
  const label=name.includes('fastctx')?name.split('__').at(-1):name
  const start=ms()
  if(!['exec_command','run'].includes(label))return {start,label}
  try{
    const args=JSON.parse(str(ev,8))
    if(label==='run'&&args.timeout_ms!=null&&
      (!Number.isSafeInteger(args.timeout_ms)||args.timeout_ms<1||args.timeout_ms>240000))return {start,label}
    const key=commandKey(args.command??args.cmd,JSON.stringify([label,args.cwd??args.workdir??'']))
    return {start,label,key}
  }catch{return {start,label}}
}
function success(ev){
  try{
    const value=JSON.parse(str(fields(get(ev,3)),1))
    const result=value?.structuredContent??value
    if(value.isError||result.timedOut||result.session_id!=null)return false
    return (result.exitCode??result.exit_code)===0
  }catch{return false}
}
export function observationBridge(up,log,{mode,samples=[],onReady,onConsume,review,telemetry,ackPublisher=false,strictGrace=false}){
  const bg=['bg','adaptive'].includes(mode)?background(up,log,onReady,onConsume):null
  const progress=['progress','eta'].includes(mode)
  if(!bg&&!progress&&mode!=='collect')throw Error('invalid observation mode')
  const timeoutMs=review?.timeoutMs??100,mergeMs=review?.mergeMs??2000
  if(review&&(!bg||typeof review.decide!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||
    !Number.isSafeInteger(mergeMs)||mergeMs<=timeoutMs||mergeMs>30000))throw Error('invalid completion review options')
  const states=new Map(),native=new Map()
  // Export only the outer program and public printed results to an opt-in
  // scheduler. A listener cannot block on an asynchronous decision here.
  function trace(s,kind,detail){
    if(!telemetry)return
    try{telemetry({session:s.id,kind,...detail})}
    catch(e){log('telemetryError',String(e.message).slice(0,100))}
  }
  function state(id){
    if(!states.has(id))states.set(id,{id,cells:new Map(),invocations:new Map(),delivered:new Map(),estimates:new Estimates(samples)})
    return states.get(id)
  }
  function lookup(s,id){
    if(!s.cells.has(id))s.cells.set(id,{id,start:ms(),pending:new Set(),completed:0,cap:10000})
    return s.cells.get(id)
  }
  function tool(ev){
    if(!get(ev,6))return
    const s=state(str(ev,1)),cell=lookup(s,str(ev,3)),key=str(ev,4)
    if(bg?.accept(s,ev,cell))return true
    const info=callInfo(ev)
    log('dispatched',cell.id,info.label)
    cell.pending.add(info)
    s.invocations.set(key,{cell,info})
  }
  function complete(ev){
    const s=states.get(str(ev,1)),key=str(ev,2)
    const match=s?.invocations.get(key)
    if(!match)return
    s.invocations.delete(key)
    const {cell,info}=match
    cell.pending.delete(info)
    cell.completed++
    if((mode==='eta'||mode==='adaptive'||review)&&info.key){
      const ok=success(ev)
      if(!ok)cell.unsuccessful=true
      if(mode!=='bg')s.estimates.observe(info.key,ok?ms()-info.start:null)
    }
  }
  function stage(s,cell){
    const calls=[...cell.pending]
    if(!calls.length)return 'computing'
    const one=calls.length===1&&calls[0]
    const label=one?one.label:calls.length+' active'
    const range=mode==='eta'&&one?.key&&s.estimates.estimate(one.key,ms()-one.start)
    return [label,cell.completed?cell.completed+' returned':'',range].filter(Boolean).join(', ')
  }
  // Only the observation is interrupted. Neither the peer nor the requested
  // cell is cancelled. The native client keeps its original wait deadline.
  function release(s,id){
    unary(up,'YieldObservation',m(f(1,s.id),f(3,id))).catch(e=>log('yieldError',e.message))
  }
  function wake(s,watch,source,kind,printed){
    if(!watch||watch.sent)return
    const owner=watch.cell
    if(telemetry)trace(s,'candidate',{source,owner:owner.id,kindOfResult:kind,
      waitMs:Math.max(0,Math.round(watch.deadline-ms())),event:printed?.slice(-1024),
      unsuccessful:!!s.cells.get(source)?.unsuccessful})
    const fire=()=>{
      if(owner.watch!==watch||watch.sent)return
      watch.sent=true
      watch.review?.abort()
      clearTimeout(watch.timer)
      log('wake',source,owner.id,kind)
      release(s,watch.id)
    }
    // Never ask twice during a wait. A second event can share this return.
    if(watch.review)return setImmediate(fire)
    const ordinary=kind==='done'&&!s.cells.get(source)?.unsuccessful
    if(ordinary&&mode==='adaptive'&&owner.pending.size===1){
      const [job]=owner.pending
      const delay=s.estimates.grace(job.key,ms()-job.start,strictGrace)
      log('schedule',source,owner.id,delay)
      if(delay){
        watch.timer??=setTimeout(fire,delay)
        return
      }
    }
    // The wait limit is a deadline, not a prediction of the time remaining.
    // Only inspect text already printed for the primary model. Never expose
    // nested command output, bg packets, private state or partial results.
    if(review&&ordinary&&!watch.timer&&printed&&watch.deadline-ms()>timeoutMs){
      const controller=watch.review=new AbortController()
      const {signal}=controller,start=ms()
      const info={session:s.id,source,owner:owner.id,event:printed.slice(-1024),signal}
      const fallback=()=>{
        if(signal.aborted)return
        log('review',source,owner.id,'fallback',Math.round(ms()-start))
        fire()
      }
      watch.timer=setTimeout(fallback,timeoutMs)
      Promise.resolve().then(()=>signal.aborted?null:review.decide(info)).then(choice=>{
        if(signal.aborted)return
        const elapsed=ms()-start
        if(elapsed>=timeoutMs||!['wake','merge'].includes(choice))return fallback()
        clearTimeout(watch.timer)
        log('review',source,owner.id,choice,Math.round(elapsed))
        if(choice==='wake')fire()
        else watch.timer=setTimeout(fire,Math.max(0,mergeMs-elapsed))
      },fallback)
      return
    }
    // Flush the request and any native notification before yielding.
    setImmediate(fire)
  }
  const failed=out=>get(out,4)||get(out,5)&&str(fields(get(out,5)),1)
  function listen(s,owner,id,limit){
    const watch=owner.watch={cell:owner,id,peers:[],deadline:ms()+limit}
    for(const peer of s.cells.values()){
      if(peer===owner||!peer.yielded||peer.busy||peer.probing)continue
      if(watch.peers.length===8)break
      if(peer.cache){
        if(!peer.notified)wake(s,watch,peer.id,'cached')
        continue
      }
      watch.peers.push(peer)
      const key=peer.listening=randomUUID()
      log('listen',peer.id,owner.id,limit)
      peer.probing=inspect(up,s,peer,key,limit).then(raw=>{
        if(!raw)return
        const out=fields(raw)
        if(get(out,3)&&!get(out,2))return
        peer.cache=raw
        peer.notified=false
        if(peer.busy||peer.publisher&&!get(out,2)&&!failed(out))return
        wake(s,watch,peer.id,failed(out)?'error':'done',(review||telemetry)&&!get(out,3)?bodyText(out):null)
      }).catch(e=>log('listenError',peer.id,e.message))
        .finally(()=>{peer.listening=null;peer.probing=null})
    }
    return watch
  }
  function retire(s,watch){
    if(!watch||watch.cell.watch!==watch)return
    clearTimeout(watch.timer)
    watch.review?.abort()
    watch.cell.watch=null
    for(const peer of watch.peers)if(peer.listening)release(s,peer.listening)
  }
  // Only one owner per session/cell. An explicit wait that races a probe
  // waits for its result before asking the host, and receives any cached data.
  async function probe(s,cell){
    if(cell.busy||cell.cache||cell.pending.size||cell.probing||!cell.yielded)return
    const start=ms()
    try{
      cell.probing=inspect(up,s,cell).then(raw=>{
        if(!raw)return
        const out=fields(raw)
        if(get(out,3)&&!get(out,2))return
        cell.cache=raw
        cell.notified=false
      })
      await cell.probing
      log('probe',cell.id,+(ms()-start).toFixed(2))
    }catch(e){log('probeError',cell.id,e.message)}
    finally{cell.probing=null}
  }
  async function deliver(s,owner,raw,cap){
    const out=fields(raw),extra=[]
    if(telemetry)trace(s,get(out,3)?'yield':'finish',{cell:owner.id})
    // Side output has its own small ceiling and may not displace owner output.
    const original=bodyText(out)
    let room=original===null?0:Math.min(2048,Math.max(0,cap-Buffer.byteLength(original)-64))
    function append(id,kind,line){
      const bytes=Buffer.byteLength(line)
      if(bytes>room)return false
      room-=bytes;extra.push(text(line))
      log('delivery',id,owner.id,kind,bytes)
      const range=kind==='progress'&&line.match(/~\d+–\d+s left/)
      if(range)log('eta',id,range[0])
      return true
    }
    if(get(out,3)){
      owner.yielded=true
      if(progress){
        const note=stage(s,owner)
        if(owner.last!==note&&append(owner.id,'progress','\n[cell '+owner.id+' '+note+']'))owner.last=note
      }
    }else s.cells.delete(owner.id)
    if(room<32)return m(raw,...extra)
    // No polling loop, timers or observer when the model is idle. A cell still
    // inside a delegated operation cannot have produced its final result.
    const others=[...s.cells.values()].filter(c=>c!==owner&&c.yielded&&!c.busy&&!c.probing)
    const probes=others.filter(c=>!c.pending.size&&!c.cache).slice(0,8).map(c=>probe(s,c))
    if(probes.length){
      // Bound added latency even if a host stream stalls. Keep observing the
      // outstanding read, so the next boundary/explicit wait can use it.
      let timer
      try{
        await Promise.race([Promise.all(probes),new Promise(r=>{timer=setTimeout(r,25)})])
      }finally{clearTimeout(timer)}
    }
    const retired=[]
    for(const c of others){
      if(c.busy||!s.cells.has(c.id))continue
      if(!c.cache){
        if(progress&&c.pending.size){
          const note=stage(s,c)
          if(note!==c.last&&append(c.id,'progress','\n[cell '+c.id+' '+note+']'))c.last=note
        }
        continue
      }
      const result=fields(c.cache),printed=bodyText(result),partial=!!get(result,3)
      const error=get(result,5)&&str(fields(get(result,5)),1)
      const kind=partial?'progress':error||get(result,4)?'error':'done'
      const line='\n[cell '+c.id+' '+kind+']\n'+(printed??'')+(error?'\n'+error:'')
      const silent=c.publisher&&kind==='done'&&printed===''
      if(silent||printed!==null&&append(c.id,kind,line)){
        if(silent&&(ackPublisher||telemetry))retired.push(c.id)
        c.cache=null
        if(!partial&&telemetry)trace(s,'finish',{cell:c.id})
        if(!partial){
          s.cells.delete(c.id)
          s.delivered.set(c.id,owner.id)
          if(s.delivered.size>64)s.delivered.delete(s.delivered.keys().next().value)
        }
      }else if(!c.notified){
        c.notified=append(c.id,'ready','\n[cell '+c.id+' output ready; use wait]')
      }
    }
    // A publisher can finish without printing anything. Acknowledge it
    // only in spare space after real outputs, without creating a new wake.
    for(const id of retired){
      const shown=ackPublisher&&append(id,'done','\n[cell '+id+' done]')
      if(telemetry)trace(s,'publisherClose',{cell:id,owner:owner.id,shown})
    }
    return m(raw,...extra)
  }
  function rpc(method){
    if(bg&&method==='OpenSession'){
      let session
      return {response:frames(raw=>{
        const ev=fields(raw)
        if(get(ev,1))session=state(str(fields(get(ev,1)),1))
        if(!session)return raw
        if(get(ev,2)&&bg.cancel(session,str(fields(get(ev,2)),1)))return
        if(get(ev,3)){
          const source=str(fields(get(ev,3)),3)
          log('notification',source)
          for(const c of session.cells.values())if(c.watch)wake(session,c.watch,source,'notify')
        }
        if(get(ev,5))bg.closed(session,str(fields(get(ev,5)),2))
        return raw
      })}
    }
    if(method==='SubscribeToToolCalls')return {response:frames(raw=>tool(fields(raw))?undefined:raw)}
    if(method==='CompleteToolCall')return {request:frames(raw=>{complete(fields(raw));return raw})}
    if(method==='CloseSession')return {request:frames(raw=>{
      const id=str(fields(raw),1),s=states.get(id)
      if(s)for(const cell of s.cells.values())retire(s,cell.watch)
      states.delete(id)
      return raw
    })}
    if(!['Execute','Wait','Terminate'].includes(method))return
    let s,cell,cap,target,watch
    let program
    const request=Symbol()
    const enter=raw=>{
      const args=fields(raw)
      s=state(str(args,1))
      cap=number(args,method==='Execute'?7:method==='Wait'?5:3,10000)
      return args
    }
    if(method==='Execute')return {execute:raw=>{
      const args=enter(raw)
      if(telemetry)program=str(args,4)
    },response:frames(async raw=>{
      const ev=fields(raw),start=get(ev,1)
      if(start){
        cell=lookup(s,str(fields(start),2));cell.cap=cap
        if(telemetry)trace(s,'launch',{cell:cell.id,program})
        return raw
      }
      if(!cell||!get(ev,2))return raw
      return replace(ev,2,await deliver(s,cell,get(ev,2),cap))
    })}
    return {
      close(){
        if(cell?.busy!==request)return
        retire(s,watch)
        cell.busy=false
      },
      request:frames(async raw=>{
        const args=enter(raw)
        target=str(args,2)
        cell=s.cells.get(target)
        if(cell){
          cell.busy=request
          if(cell.listening)release(s,cell.listening)
          await cell.probing?.catch(()=>{})
          if(bg&&cell.busy===request&&method==='Wait'&&cap>=96){
            if(telemetry)trace(s,'wait',{cell:cell.id,limit:number(args,4,10000)})
            watch=listen(s,cell,str(args,3),number(args,4,10000))
          }
        }
        return raw
      }),
      response:frames(async raw=>{
        retire(s,watch)
        const ev=fields(raw)
        if(!cell){
          const previous=s.delivered.get(target)
          if(previous&&get(ev,2)&&method==='Wait'){
            const note='[cell '+target+' already delivered with cell '+previous+']'
            return f(1,m(f(1,target),text(note.slice(0,cap)),f(5,Buffer.alloc(0))))
          }
          return raw
        }
        // A completed cell has been retired by the real host. Only substitute
        // a terminal cache on missing_cell. An in-progress partial has to be
        // joined to the real wait result so its next chunk is not lost.
        let result=get(ev,1)
        if(cell.cache){
          const cached=fields(cell.cache)
          if(!result)result=cap<cell.cap?preview(cell.cache,cap):cell.cache
          else if(get(cached,3)){
            const current=fields(result)
            result=m(...cached.filter(x=>x.tag===2).map(x=>x.raw),...current.map(x=>x.raw))
          }
          cell.cache=null
        }
        if(cell.busy===request)cell.busy=false
        if(!result){s.cells.delete(cell.id);return raw}
        return f(1,await deliver(s,cell,result,cap))
      })
    }
  }
  return {rpc,background:bg,
    command(id,done){
      if(!/^\d+$/.test(String(id)))return
      native.set(String(id),!!done)
      if(native.size>128)native.delete(native.keys().next().value)
    },
    prelude(){
      const snapshot=JSON.stringify(Object.fromEntries(native))
      return '\n;(()=>{const s='+snapshot+';tools.ready=id=>Object.hasOwn(s,id)?s[id]:null})();\n'
    }
  }
}
