// Private Code Mode callbacks. Each call is scoped to the host session.
// The ordinary tool dispatcher still executes every real command.
import {once} from 'node:events'
import {field as f,fields,frame,get,str,replace,message as m} from './grpc.mjs'

export async function unary(up,method,body){
  const req=up.request({':method':'POST',':path':'/codex.code_mode.v1.CodeModeHost/'+method,
    'content-type':'application/grpc','te':'trailers','grpc-accept-encoding':'identity'})
  const chunks=[]
  let status
  const observe=h=>{if(h['grpc-status']!=null)status=h['grpc-status']}
  req.on('response',observe);req.on('trailers',observe);req.on('data',b=>chunks.push(b))
  const done=once(req,'end')
  req.end(frame(body))
  await done
  if(status!=='0')throw Error(method+' gRPC '+status)
  const buf=Buffer.concat(chunks)
  if(buf.length<5||buf[0]||buf.readUInt32BE(1)!==buf.length-5)throw Error('unexpected '+method+' frame')
  return buf.subarray(5)
}

// This function is serialized into each V8 isolate. A suffix joins all
// publishers, since Code Mode discards unawaited promises at module exit.
function install(track){
  const send=tools.__ptc_bg_v1,local=new Map()
  delete tools.__ptc_bg_v1
  const i=ALL_TOOLS.findIndex(t=>t.name==='__ptc_bg_v1')
  if(i>=0)ALL_TOOLS.splice(i,1)
  const failure=e=>({error:String(e).slice(0,1024)||'bg rejected'})
  globalThis.bg=function(name,job){
    if(arguments.length===1&&local.has(name)){
      const task=local.get(name)
      if(track&&!task.claim){
        task.claim=task.started.then(()=>send({op:'claim',name}))
        task.claim.catch(()=>{})
      }
      return task.promise
    }
    if(arguments.length===1)return send({op:'join',name}).then(packet=>{
      if(packet.error)throw Error(packet.error)
      return packet.value
    })
    const promise=Promise.resolve(job)
    const result=promise.then(value=>{
      try{
        const data=JSON.stringify({value})
        if(value!==undefined&&data==='{}')throw Error('expected JSON')
        return data.length>1048576?failure('bg value exceeds 1 MiB'):JSON.parse(data)
      }catch(e){return failure(e)}
    },failure)
    if(local.has(name))throw Error('duplicate bg name')
    const started=send({op:'start',name})
    const task={promise,started,done:false}
    local.set(name,task)
    task.publish=Promise.all([started,result]).then(async([,packet])=>{
      const {signal,failed}=await send({op:'settle',name,packet})
      task.done=true
      if(signal)notify('[bg '+name+(failed?' failed':' ready')+']')
    })
    // Registration might fail while unrelated work in this cell is running.
    task.publish.catch(()=>{})
  }
  return async()=>{
    const jobs=[...local.values()]
    if(!jobs.length)return
    await Promise.all(jobs.map(v=>v.started))
    if(jobs.some(v=>!v.done))yield_control()
    await Promise.all(jobs.map(v=>v.publish))
    if(track)await Promise.all(jobs.map(v=>v.claim))
  }
}
const name='__ptc_bg_v1'
const def=f(5,m(f(1,name),f(2,f(1,name)),f(3,'Private cell rendezvous'),f(4,1)))
export function prepare(input,track=false){
  const args=fields(input.subarray(5))
  const js=';const __ptc_finish_v1=('+install.toString()+')('+!!track+');\n'+str(args,4)+'\n;await __ptc_finish_v1();\n'
  // An empty enabled_tools list with a revision references a prior catalog.
  const catalog=get(args,5)||!get(args,8)?def:Buffer.alloc(0)
  if(args.some(t=>t.tag===5&&str(fields(t.value),1)===name))throw Error('reserved PTC tool name')
  return frame(m(replace(args,4,js),catalog))
}

export function background(up,log,onReady,onConsume){
  function reply(s,id,value,err){
    const answer=err?f(4,f(1,err)):f(3,f(1,JSON.stringify(value)))
    unary(up,'CompleteToolCall',m(f(1,s.id),f(2,id),answer)).catch(e=>{
      // A losing Promise.race branch can disappear before the callback arrives.
      if(!e.message.endsWith('gRPC 5'))log('bgError',e.message)
    })
  }
  function finish(s,job,packet,cancelled=false){
    job.packet=packet
    const readers=job.readers.size
    log('bg',cancelled?'cancel':'settle',job.name,job.owner,readers,!!packet.error)
    for(const id of job.readers.keys())reply(s,id,packet)
    job.readers.clear()
    // A cancelled Promise.race reader is removed before settlement. An
    // outstanding reader gets its normal result instead of a second turn.
    if(readers||cancelled)onConsume?.({session:s.id,name:job.name})
    return !readers&&!cancelled&&!onReady?.({session:s.id,name:job.name,failed:!!packet.error})
  }
  function accept(s,ev,cell){
    if(str(fields(get(ev,6)),1)!==name)return false
    const id=str(ev,4)
    if(s.cancelled?.delete(id))return true
    try{
      const {op,name,packet}=JSON.parse(str(ev,8))
      if(typeof name!=='string'||!/^[\w.-]{1,64}$/.test(name))throw Error('bg name must match [a-zA-Z0-9_.-]{1,64}')
      const jobs=s.jobs??=new Map(),job=jobs.get(name)
      if(op==='start'){
        if(job)throw Error('duplicate bg name '+name)
        if(jobs.size>=64)throw Error('bg session limit (64)')
        cell.publisher=true
        jobs.set(name,{name,owner:cell.id,readers:new Map()})
        log('bg','start',name,cell.id)
        reply(s,id,true)
      }else if(!job)throw Error('unknown bg name '+name)
      else if(op==='claim'&&job.owner===cell.id){
        onConsume?.({session:s.id,name})
        reply(s,id,true)
      }
      else if(op==='join'){
        log('bg','join',name,cell.id,!!job.packet)
        if(job.packet){
          onConsume?.({session:s.id,name})
          reply(s,id,job.packet)
        }
        else job.readers.set(id,cell.id)
      }else if(op==='settle'&&job.owner===cell.id&&!job.packet){
        const size=Buffer.byteLength(JSON.stringify(packet))
        const value=size<=1048576&&(s.held??0)+size<=8388608?packet:{error:'bg storage limit exceeded'}
        s.held=(s.held??0)+Buffer.byteLength(JSON.stringify(value))
        reply(s,id,{signal:finish(s,job,value),failed:!!value.error})
      }else throw Error('invalid bg operation')
    }catch(e){reply(s,id,null,e.message)}
    return true
  }
  function cancel(s,id){
    for(const job of s.jobs?.values()??[])if(job.readers.delete(id))return true
    const pending=s.cancelled??=new Set()
    pending.add(id)
    if(pending.size>128)pending.delete(pending.values().next().value)
    return false
  }
  function closed(s,cell){
    for(const job of s.jobs?.values()??[]){
      for(const [id,reader] of job.readers)if(reader===cell)job.readers.delete(id)
      if(job.owner===cell&&!job.packet)finish(s,job,{error:'bg producer stopped'},true)
    }
  }
  return {prepare:input=>prepare(input,!!onConsume),accept,cancel,closed}
}
