// Real host with deterministic tool completion gates. No live model needed.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {proxy} from '../proxy.mjs'
import {openHost} from './host14.mjs'
import {commandKey,Estimates} from '../eta.mjs'

const events=[],log=(...e)=>events.push(e)
const key=commandKey('stable',JSON.stringify(['exec_command','']))
const samples=[5600,5610,5620,5630,5640].map(ms=>({key,ms}))
const est=new Estimates(samples)
assert.equal(est.grace(key,100),0)
assert.equal(est.grace(key,4800),1090)
assert.equal(est.grace(key,5650),0)
est.observe(key,7000)
assert.equal(est.grace(key,4700,true),0)
assert.equal(est.grace(key,4700),2000)
est.observe(key,7100)
assert.equal(est.grace(key,4700),0)
est.observe(key,null)
assert.equal(est.grace(key,4800),0)
const srv=await proxy(process.env.CODE_MODE_HOST,process.env,process.cwd(),log,'',{mode:'adaptive',samples})
const gates=new Map()
async function delegate(_,{cmd}){
  const gate=gates.get(cmd)
  if(gate){gate.seen();await gate.promise}
  return {exit_code:0,output:'private-'+cmd}
}
const now=()=>performance.now()
const gate=cmd=>{
  const latch=Promise.withResolvers(),ack=Promise.withResolvers()
  gates.set(cmd,{...latch,seen:ack.resolve})
  return {release:latch.resolve,started:ack.promise}
}
const command=cmd=>'tools.exec_command({cmd:'+JSON.stringify(cmd)+'})'
try{
  const h=await openHost(srv.url,log,delegate),other=await openHost(srv.url,log,delegate)
  const launch=async(cmd,tail='text("'+cmd+'")')=>{
    const g=gate(cmd)
    const res=await h.exec('await '+command(cmd)+';'+tail,15)
    assert.equal(res.status,'running',res.error)
    await g.started
    return {...g,...res}
  }
  try{
    const surface=await h.exec('text([typeof bg,typeof globalThis.__ptc_finish_v1,Object.keys(tools),ALL_TOOLS.map(t=>t.name)])')
    assert.deepEqual(JSON.parse(surface.text),['function','undefined',['exec_command','ready'],['exec_command']])
    const a=gate('a'),b=gate('b')
    const origin=await h.exec('bg("a",'+command('a')+');bg("b",'+command('b')+')')
    assert.equal(origin.status,'running',origin.error)
    await Promise.all([a.started,b.started])
    assert.match((await other.exec('await bg("a")')).error,/unknown bg/)
    const race=h.exec('text((await Promise.race([bg("a"),bg("b")])).output.slice(-1))')
    await delay(100);b.release()
    assert.equal((await race).text,'b')
    const again=h.exec('text((await Promise.all([bg("a"),bg("b")])).map(x=>x.output.slice(-1)))')
    await delay(100);a.release()
    assert.equal((await again).text,'["a","b"]')
    assert.equal((await h.exec('text((await bg("b")).exit_code)')).text,'0')
    assert.match((await h.exec('bg("a",Promise.resolve(11))')).error,/duplicate/)
    await h.exec('bg("bad",Promise.reject(Error("broken")))')
    assert.equal((await h.exec('try{await bg("bad")}catch(e){text(e.message.includes("broken"))}')).text,'true')
    await h.exec('bg("big",Promise.resolve("界".repeat(380000)))')
    assert.match((await h.exec('try{await bg("big")}catch(e){text(e.message)}')).text,/storage limit/)
    await h.exec('bg("abort",new Promise(r=>setTimeout(r,200)));exit()')
    assert.match((await h.exec('await bg("abort")',500)).error,/producer stopped|unknown bg/)
    const stale=gate('kill')
    const stopped=await h.exec('bg("kill",'+command('kill')+')')
    await stale.started
    const reader=h.exec('try{await bg("kill")}catch(e){text(e.message)}')
    await delay(60)
    assert.equal((await h.stop(stopped.cell)).status,'terminated')
    stale.release()
    assert.match((await reader).text,/producer stopped/)
    // No explicit notify: the independent final output ends the long wait.
    const x=await launch('early'),y=await launch('late')
    const t=now(),wait=h.wait(y.cell,30000)
    await delay(100);x.release()
    const first=await wait,latency=now()-t
    assert.equal(first.status,'running')
    assert.match(first.text,/done\]\nearly$/)
    assert.ok(latency<2000)
    y.release()
    assert.equal((await h.wait(y.cell)).text,'late')
    assert.match((await h.wait(x.cell)).text,/already delivered/)
    // A native notification also works when the sender is still blocked.
    const hold=gate('hold')
    const n=await launch('notify','notify("signal");await '+command('hold')+';text("second")')
    const z=await launch('target')
    const waiting=h.wait(z.cell,30000)
    await delay(100);n.release()
    const signal=await waiting
    assert.equal(signal.status,'running')
    assert.ok(events.some(x=>x[0]==='wake'&&x[3]==='notify'))
    await hold.started
    // Stopping observation must allow an immediate explicit wait on the peer.
    const consume=h.wait(n.cell,2000)
    await delay(80);hold.release()
    assert.equal((await consume).text,'second')
    z.release()
    assert.equal((await h.wait(z.cell)).text,'target')
    const late=gate('after')
    const mid=await launch('sender','notify("mid");await '+command('after')+';text("last")')
    const observing=h.wait(mid.cell,3000)
    await delay(60);mid.release()
    const interrupt=await observing
    assert.equal(interrupt.status,'running')
    assert.ok(events.some(e=>e[0]==='wake'&&e[1]===mid.cell&&e[2]===mid.cell))
    late.release()
    assert.equal((await h.wait(mid.cell)).text,'last')
    // A long tail cannot consume the owner's explicit timeout.
    const slow=await launch('unknown'),owner=await launch('unseen')
    assert.equal((await h.wait(owner.cell,80)).status,'running')
    owner.release()
    assert.equal((await h.wait(owner.cell)).text,'unseen')
    slow.release()
    assert.equal((await h.wait(slow.cell)).text,'unknown')
    // Precise stable history. The first completion gives the nearly finished
    // owner a bounded chance to share a single result. Actual timings logged.
    const peer=await launch('peer'),stable=await launch('stable')
    const start=now()
    const both=h.wait(stable.cell,10000)
    await delay(4700);peer.release()
    await delay(900);stable.release()
    const merged=await both
    assert.equal(merged.status,'done')
    assert.equal(merged.text,'stable\n[cell '+peer.cell+' done]\npeer')
    assert.ok(events.some(e=>e[0]==='schedule'&&e[3]>0))
    const mergedMs=Math.round(now()-start)
    // A late owner cannot hold the early output beyond the grace period.
    const early=await launch('short'),stuck=await launch('stable')
    const fallback=h.wait(stuck.cell,30000)
    await delay(4650)
    const stalled=now()
    early.release()
    const bounded=await fallback
    const fallbackMs=Math.round(now()-stalled)
    assert.equal(bounded.status,'running')
    assert.match(bounded.text,/done\]\nshort$/)
    assert.ok(fallbackMs>500&&fallbackMs<2400)
    stuck.release()
    assert.equal((await h.wait(stuck.cell)).text,'stable')
    assert.deepEqual(events.filter(e=>e[0].endsWith('Error')),[])
    console.log('bg race/replay, isolation, errors, cancellation, peer wake, notify, explicit timeout and ETA merge passed',
      {wakeMs:Math.round(latency),mergedMs,fallbackMs,schedules:events.filter(e=>e[0]==='schedule')})
  }finally{await other.close();await h.close()}
}catch(e){console.error(events.slice(-32));throw e}
finally{srv.close()}
