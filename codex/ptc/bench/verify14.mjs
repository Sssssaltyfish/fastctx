import {strict as assert} from 'node:assert'
import {setTimeout as delay} from 'node:timers/promises'
import {proxy,prelude} from '../proxy.mjs'
import {runInNewContext} from 'node:vm'
import {openHost} from './host14.mjs'
import {commandKey} from '../eta.mjs'

const key=commandKey('validate',JSON.stringify(['exec_command','']))
const samples=[6100,6230,6050,6340,6500].map(ms=>({key,ms}))
const events=[],log=(...e)=>events.push(e)
// Reproduce a 600000 ms mistake from live runs. It must not launch a tool,
// consume an ETA sample or start a process. The supported maximum must run.
const used=[]
const globals={ALL_TOOLS:[],tools:Object.fromEntries(['inspect_local_file','glob','replace','grep','run'].map(
  k=>['mcp__fastctx__'+k,async args=>{used.push(args);return {structuredContent:{exitCode:0}}}]))}
runInNewContext(prelude('C:/project','lean',{bounded:true}),globals)
await assert.rejects(globals.run('sample',{timeoutMs:600000}),/1\.\.240000/)
await globals.run('sample',{timeoutMs:240000})
assert.deepEqual(used.map(x=>x.timeout_ms),[240000])
const srv=await proxy(process.env.CODE_MODE_HOST,process.env,process.cwd(),log,'',{mode:'eta',samples})
const hold=new Map()
async function delegate(name,{cmd}){
  const gate=hold.get(cmd)
  if(gate){gate.seen();await gate.promise}
  return {output:'private-'+cmd,exit_code:0}
}
const time=()=>performance.now()
try{
  const h=await openHost(srv.url,log,delegate)
  const other=await openHost(srv.url,log,delegate)
  async function launch(cmd,source,cap){
    const latch=Promise.withResolvers(),ack=Promise.withResolvers()
    hold.set(cmd,{...latch,seen:ack.resolve})
    const {cell,status,text}=await h.exec('const x=await tools.exec_command({cmd:'+JSON.stringify(cmd)+'});'+source,15,cap)
    assert.equal(status,'running')
    await ack.promise
    return {cell,text,finish:async()=>{latch.resolve();await delay(70)}}
  }
  try{
    srv.command(204,false)
    assert.equal((await h.exec('text([tools.ready(204),tools.ready(404)])')).text,'[false,null]')
    srv.command(204,true)
    assert.equal((await h.exec('text(tools.ready(204))')).text,'true')
    const a=await launch('validate','store("answer",x.output);text("public answer")')
    assert.match(a.text,/~5–10s left/)
    const t=time()
    const pending=await h.wait(a.cell,1)
    const short=time()-t
    assert.equal(pending.status,'running')
    assert.ok(short<1000)
    assert.equal((await h.exec('text(7)')).text,'7')
    await a.finish()
    assert.equal((await other.exec('text(21)')).text,'21')
    const first=await h.exec('text(42)')
    assert.equal(first.text,'42\n[cell '+a.cell+' done]\npublic answer')
    assert.equal((await h.exec('text(load("answer"))')).text,'private-validate')
    assert.equal((await h.exec('text(8)')).text,'8')
    const receipt=await h.wait(a.cell,1)
    assert.equal(receipt.missing,false)
    assert.match(receipt.text,/already delivered with cell/)
    assert.ok(!receipt.text.includes('public answer'))
    const b=await launch('final','text("B")')
    const start=time()
    const terminal=h.wait(b.cell,30000).then(value=>({value,elapsed:time()-start}))
    await delay(100)
    await b.finish()
    const {value,elapsed:long}=await terminal
    assert.equal(value.text,'B')
    assert.ok(long<3000)
    assert.equal((await h.exec('text(9)')).text,'9')
    const c=await launch('big','text("Y".repeat(4500))')
    await c.finish()
    assert.match((await h.exec('text(0)')).text,/output ready/)
    assert.equal((await h.exec('text(1)')).text,'1')
    const recovered=await h.wait(c.cell,5,4000)
    assert.equal(recovered.text,'Y'.repeat(4500))
    assert.equal(recovered.missing,false)
    const d=await launch('thrown','throw Error("delayed-exception")')
    await d.finish()
    const err=await h.exec('text(88)')
    assert.match(err.text,/delayed-exception/)
    assert.equal(err.error,'')
    const e=await launch('limited','text("cap")')
    await e.finish()
    assert.equal((await h.exec('text(17)',2000,16)).text,'17')
    assert.match((await h.exec('text(18)')).text,/done\]\ncap$/)
    const f=await launch('race','text("race result")')
    await f.finish()
    const r=await Promise.all([h.wait(f.cell),h.exec('text(5)')])
    assert.equal(r.filter(x=>x.text.includes('race result')).length,1)
    const stop=await launch('terminate','text("should not run")')
    assert.equal((await h.stop(stop.cell)).status,'terminated')
    await stop.finish()
    assert.equal((await h.exec('text(19)')).text,'19')
    assert.equal(events.filter(x=>x[0]==='probeError'||x[0]==='proxyError').length,0)
    console.log('native readiness, ETA, PTC isolation, bounded delivery, large results, errors, wait race and termination passed',
      {shortMs:Math.round(short),longMs:Math.round(long),probes:events.filter(x=>x[0]==='probe').map(x=>x[2])})
  }finally{await other.close();await h.close()}
}finally{srv.close()}
