// Optional Code Mode observer. A yielded program owns its nested results.
// Probe the complete *cell* only at another result boundary, never re-run it.
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {field as f,fields,frame,frames,get,str,replace,message as m} from './grpc.mjs'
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
async function inspect(up,state,cell){
  const req=up.request({':method':'POST',':path':'/codex.code_mode.v1.CodeModeHost/Wait',
    'content-type':'application/grpc','te':'trailers','grpc-accept-encoding':'identity'})
  const id=randomUUID()
  const packet=m(f(1,state.id),f(2,cell.id),f(3,id),f(4,1),f(5,cell.cap))
  const chunks=[]
  let status
  const observe=h=>{if(h['grpc-status']!=null)status=h['grpc-status']}
  req.on('response',observe);req.on('trailers',observe);req.on('data',b=>chunks.push(b))
  const done=once(req,'end')
  req.end(frame(packet))
  await done
  if(status!=='0')throw Error('host probe failed, gRPC '+status)
  const buf=Buffer.concat(chunks)
  if(buf.length<5||buf[0]||buf.readUInt32BE(1)!==buf.length-5)throw Error('unexpected host probe frame')
  return get(fields(buf.subarray(5)),1)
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
export function observationBridge(up,log,{mode,samples=[]}){
  if(!['collect','progress','eta'].includes(mode))throw Error('invalid observation mode')
  const states=new Map(),native=new Map()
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
    if(mode==='eta'&&info.key)s.estimates.observe(info.key,success(ev)?ms()-info.start:null)
  }
  function stage(s,cell){
    const calls=[...cell.pending]
    if(!calls.length)return 'computing'
    const one=calls.length===1&&calls[0]
    const label=one?one.label:calls.length+' active'
    const range=mode==='eta'&&one?.key&&s.estimates.estimate(one.key,ms()-one.start)
    return [label,cell.completed?cell.completed+' returned':'',range].filter(Boolean).join(', ')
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
      if(mode!=='collect'){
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
    for(const c of others){
      if(c.busy||!s.cells.has(c.id))continue
      if(!c.cache){
        if(mode!=='collect'&&c.pending.size){
          const note=stage(s,c)
          if(note!==c.last&&append(c.id,'progress','\n[cell '+c.id+' '+note+']'))c.last=note
        }
        continue
      }
      const result=fields(c.cache),printed=bodyText(result),partial=!!get(result,3)
      const error=get(result,5)&&str(fields(get(result,5)),1)
      const kind=partial?'progress':error||get(result,4)?'error':'done'
      const line='\n[cell '+c.id+' '+kind+']\n'+(printed??'')+(error?'\n'+error:'')
      if(printed!==null&&append(c.id,kind,line)){
        c.cache=null
        if(!partial){
          s.cells.delete(c.id)
          s.delivered.set(c.id,owner.id)
          if(s.delivered.size>64)s.delivered.delete(s.delivered.keys().next().value)
        }
      }else if(!c.notified){
        c.notified=append(c.id,'ready','\n[cell '+c.id+' output ready; use wait]')
      }
    }
    return m(raw,...extra)
  }
  function rpc(method){
    if(method==='SubscribeToToolCalls')return {response:frames(raw=>{tool(fields(raw));return raw})}
    if(method==='CompleteToolCall')return {request:frames(raw=>{complete(fields(raw));return raw})}
    if(method==='CloseSession')return {request:frames(raw=>{states.delete(str(fields(raw),1));return raw})}
    if(!['Execute','Wait','Terminate'].includes(method))return
    let s,cell,cap,target
    const enter=raw=>{
      const args=fields(raw)
      s=state(str(args,1))
      cap=number(args,method==='Execute'?7:method==='Wait'?5:3,10000)
      return args
    }
    if(method==='Execute')return {execute:enter,response:frames(async raw=>{
      const ev=fields(raw),start=get(ev,1)
      if(start){
        cell=lookup(s,str(fields(start),2));cell.cap=cap
        return raw
      }
      if(!cell||!get(ev,2))return raw
      return replace(ev,2,await deliver(s,cell,get(ev,2),cap))
    })}
    return {
      request:frames(async raw=>{
        const args=enter(raw)
        target=str(args,2)
        cell=s.cells.get(target)
        if(cell){
          cell.busy=true
          await cell.probing?.catch(()=>{})
        }
        return raw
      }),
      response:frames(async raw=>{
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
        cell.busy=false
        if(!result){s.cells.delete(cell.id);return raw}
        return f(1,await deliver(s,cell,result,cap))
      })
    }
  }
  return {rpc,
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
