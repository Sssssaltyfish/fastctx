// Deliver app-server notifications and RPC responses in either order.
import assert from 'node:assert/strict'
import {mock} from 'node:test'
import {createWakeHost} from '../wake.mjs'

const calls=[],errors=[],events=[]
const host=createWakeHost({
  graceMs:20,log:(...event)=>events.push(event),onError:(error,id)=>errors.push([error.message,id]),
  start(params){
    const rpc=Promise.withResolvers()
    calls.push({params,...rpc})
    return rpc.promise
  }
})
const {watch,ready,consume,notify,close}=host
const begin=(threadId,id)=>notify('turn/started',{threadId,turn:{id}})
const end=(threadId,id,status='completed')=>notify('turn/completed',{threadId,turn:{id,status}})
const exit=(threadId,processId,exitCode=0)=>notify('item/completed',{threadId,item:{
  type:'commandExecution',processId,exitCode,aggregatedOutput:'private stdout',command:'private command'
}})
const tick=(ms=1000)=>mock.timers.tick(ms)
mock.timers.enable({apis:['setTimeout']})
try{
  // Unknown, active and unregistered threads cannot be woken. The first
  // completion may be consumed within the turn that launched the job.
  assert.throws(()=>watch('A','bg','bad\nname'))
  assert.equal(watch('A','bg','join'),true)
  assert.equal(ready('A','bg','join'),true)
  end('A','missing')
  tick()
  begin('A','a1')
  begin('B','b1')
  assert.equal(ready('B','bg','join'),false)
  assert.equal(watch('A','bg','join'),false)
  assert.equal(consume('A','bg','join'),true)
  watch('A','bg','receipt')
  assert.equal(ready('A','bg','receipt'),true)
  ready('A','bg','receipt',true)
  end('A','stale')
  exit('B',17,2)
  watch('B','command','17')
  tick()
  assert.equal(calls.length,0)

  // A user turn arrives during grace. Another thread proceeds independently.
  end('A','a1')
  end('B','b1')
  tick(19)
  begin('A','a2')
  end('A','a1')
  tick()
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].params,{threadId:'B',input:[],toolOutput:{
    name:'job_complete',kind:'toolResult',output:'command session 17 exited'
  }})
  calls[0].resolve({turn:{id:'b2'}})
  await calls[0].promise
  begin('B','b2')
  end('B','b2')
  exit('B',17)
  assert.equal(watch('B','command',17),false)

  // Mixed success and failure in one wake, without raw results. A command
  // without an exit code does not signal a completed session.
  watch('A','command',17)
  watch('A','command',18)
  watch('A','bg','error')
  end('A','a2')
  tick(10)
  exit('A','17')
  exit('A',18,null)
  ready('A','bg','error',true)
  tick(10)
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1].params,{threadId:'A',input:[],toolOutput:{
    name:'job_complete',kind:'toolResult',output:'bg("receipt") ready\ncommand session 17 exited\nbg("error") failed'
  }})
  exit('A',18)
  tick()
  begin('A','a3')
  end('A','a3')
  begin('A','a1')
  end('A','a1')
  tick()
  assert.equal(calls.length,2)
  calls[1].resolve({turn:{id:'a3'}})
  await calls[1].promise
  tick()
  assert.equal(calls.length,3)
  assert.equal(calls[2].params.toolOutput.output,'command session 18 exited')
  calls[2].reject(Error('disconnected'))
  await calls[2].promise.catch(()=>{})
  assert.deepEqual(errors,[['disconnected','A']])
  assert.doesNotMatch(JSON.stringify(events),/private/)

  // A cancellation disarms even jobs that have yet to complete. A later
  // successful user turn must not resurrect a cancelled subscription.
  for(const status of ['interrupted','failed']){
    begin(status,'1')
    watch(status,'bg','x')
    watch(status,'bg','y')
    ready(status,'bg','x')
    end(status,'1',status)
    assert.equal(ready(status,'bg','y'),false)
    begin(status,'2')
    end(status,'2')
    tick()
    assert.equal(calls.length,3)
    assert.equal(watch(status,'bg','y'),true)
    ready(status,'bg','y')
    if(status==='interrupted')consume(status,'bg','y')
    else notify('thread/closed',{threadId:status})
  }
  tick()
  watch('B','bg','cleanup')
  ready('B','bg','cleanup')
  close()
  tick()
  assert.equal(calls.length,3)
  assert.equal(watch('B','bg','later'),false)
  console.log('wake host passed: explicit watches, early exits, merge, consumption, isolation, RPC races, cancellation and cleanup')
}finally{close();mock.timers.reset()}
