// Experimental late classification. Warm the CLI while both jobs run. No
// request until an ordinary, non-imminent, reviewable event is actually seen.
import {basename} from 'node:path'
import {openReviewer} from './luna16.mjs'
import {views} from './evidence17.mjs'

export function postReviewer({log,trace,open=()=>openReviewer({compact:true})}){
  let ready,busy,closed=false,count=0
  const fail=e=>log('forecastError',count,String(e.message).slice(0,180))
  function launch(session,cell,active){
    if(closed||ready||[...active.values()].filter(x=>x.yielded).length<2)return
    ready=open().then(r=>{log('forecastDir',basename(r.root));return r},e=>{fail(e);return null})
  }
  async function decide(info,input){
    const {session,source,owner,signal}=info
    if(closed||!ready||busy||count>=4)return 'wake'
    const started=performance.now()
    const reviewer=await ready
    if(!reviewer||signal.aborted||closed||busy)return 'wake'
    const number=++count,ids=[source,owner],stage='post'
    trace('forecastStart',{session,number,ids,stage})
    const {stateful}=views(input)
    const pending=reviewer.judge('review',[{...stateful,id:'item'}],'post17')
    busy=pending
    try{
      const r=await pending
      const elapsed=Math.round(performance.now()-started)
      trace('forecast',{session,number,ids,stage,elapsed,late:signal.aborted,answer:r.answer,valid:r.valid,
        usage:r.usage,model:r.model,tools:r.tools,approval:r.approval,sandbox:r.sandbox})
      const label=r.valid&&r.answer==='M'?'merge':'wake'
      if(!signal.aborted&&r.valid)trace('policy',{session,source,owner,variant:'post',stage,number,label,elapsed})
      return label
    }catch(e){fail(e);return 'wake'}finally{busy=null}
  }
  async function close(){
    closed=true
    if(busy)await Promise.allSettled([busy])
    const r=await ready
    await r?.close()
  }
  return {launch,decide,finish(){},close}
}
