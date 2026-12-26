// Exercise an actual Code Mode host over its public grpc+stdio protocol.
import {connect} from 'node:http2'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {field as f,fields,frame,frames,get,str,message as m} from '../grpc.mjs'

export async function openHost(url,log=()=>{},delegate){
  const client=connect(url)
  const calls=new Set()
  function send(method,body,onData){
    const stream=client.request({':path':'/codex.code_mode.v1.CodeModeHost/'+method,':method':'POST',
      'te':'trailers','content-type':'application/grpc'})
    calls.add(stream)
    const events=[]
    let error
    const check=h=>{if(h['grpc-status']&&h['grpc-status']!=='0')error=Error(method+' '+h['grpc-status']+' '+h['grpc-message'])}
    stream.on('trailers',check);stream.on('response',check)
    const parser=frames(data=>{const obj=fields(data);events.push(obj);onData?.(obj)})
    stream.pipe(parser)
    const result=once(parser,'finish').then(()=>{
      if(error)throw error
      return events
    }).finally(()=>calls.delete(stream))
    stream.end(frame(body))
    return result
  }
  let accept,reject
  const opened=new Promise((r,j)=>{accept=r;reject=j})
  send('OpenSession',f(2,2),ev=>{
    log('session',ev[0].tag)
    if(get(ev,1))accept(str(fields(get(ev,1)),1))
  }).catch(reject)
  const id=await opened
  const session=f(1,id)
  if(delegate)send('SubscribeToToolCalls',session,async ev=>{
    const invocation=str(ev,4)
    const json=await delegate(str(fields(get(ev,6)),1),JSON.parse(str(ev,8)||'{}'))
    if(!client.destroyed)await send('CompleteToolCall',m(session,f(2,invocation),f(3,f(1,JSON.stringify(json)))))
  }).catch(e=>log('toolError',e.message))
  function parse(value){
    const out=fields(value)
    const error=get(out,5)&&str(fields(get(out,5)),1)
    const parts=out.filter(x=>x.tag===2).map(x=>str(fields(get(fields(x.value),1)),1))
    return {cell:str(out,1),status:get(out,3)?'running':get(out,4)?'terminated':'done',text:parts.join(''),error}
  }
  return {
    async exec(src,ms=2000,max=4000){
      const definition=m(f(1,'exec_command'),f(2,f(1,'exec_command')),f(4,1))
      const events=await send('Execute',m(session,f(2,randomUUID()),f(3,randomUUID()),f(4,src),
        ...(delegate?[f(5,definition)]:[]),f(6,ms),f(7,max)))
      return parse(get(events.at(-1),2))
    },
    async wait(cell,ms=1000,max=4000){
      const [ev]=await send('Wait',m(session,f(2,cell),f(3,randomUUID()),f(4,ms),f(5,max)))
      return {...parse(ev[0].value),missing:ev[0].tag===2}
    },
    async stop(cell){
      const [ev]=await send('Terminate',m(session,f(2,cell)))
      return parse(ev[0].value)
    },
    async close(){
      await send('CloseSession',session)
      for(const c of calls)c.close()
      client.destroy()
    }
  }
}
