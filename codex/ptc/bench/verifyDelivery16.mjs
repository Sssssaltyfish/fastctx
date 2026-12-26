// Keep the live app-server reviewer optional. The primary wait and both cells
// always run through the actual Code Mode binary. Only tools are gated here.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {proxy} from '../proxy.mjs'
import {openHost} from './host14.mjs'
import {local} from './local16.mjs'
import {openReviewer} from './luna16.mjs'
import {pairs} from './pairs16.mjs'
import {createWakeHost} from '../wake.mjs'

const live=process.argv.includes('--luna')
const reviewer=live?await openReviewer({compact:true}):null
if(live)console.log(reviewer.root)
const events=[],jobs=new Map()
let decide,listen,decision
const log=(...e)=>{
  events.push(e)
  if(e[0]==='listen')listen?.resolve()
  if(e[0]==='review')decision?.resolve(e[3])
}
const review={timeoutMs:live?8000:150,mergeMs:live?11000:450,decide:info=>decide(info)}
const resumes=[],wake=createWakeHost({log,start:params=>resumes.push(params),graceMs:20})
const srv=await proxy(process.env.CODE_MODE_HOST,process.env,process.cwd(),log,'',{mode:'adaptive',review,
  onReady:({name,failed})=>wake.ready('T','bg',name,failed),
  onConsume:({name})=>wake.consume('T','bg',name)})
async function delegate(_,{cmd}){
  const g=jobs.get(cmd)
  g.ready.resolve()
  await g.promise
  return {exit_code:g.code,output:'private payload'}
}
const host=await openHost(srv.url,log,delegate)
async function launch(output,notify=false,exitCode=0){
  const key='job'+jobs.size,gate={...Promise.withResolvers(),ready:Promise.withResolvers(),code:exitCode}
  jobs.set(key,gate)
  const code='await tools.exec_command({cmd:"'+key+'"});'+(notify?'notify("urgent");':'')+'text('+JSON.stringify(output)+')'
  const r=await host.exec(code,20)
  assert.equal(r.status,'running',r.error)
  await gate.ready.promise
  return {cell:r.cell,release:gate.resolve}
}
const now=()=>performance.now()
async function scenario(row,mode){
  const startAt=events.length
  const first=await launch(row.event)
  const second=await launch('owner')
  const third=mode==='notify'?await launch('sender',true):null
  const seen=Promise.withResolvers()
  listen=Promise.withResolvers()
  decision=Promise.withResolvers()
  decide=async({event,source,owner,signal})=>{
    seen.resolve({event,source,owner,signal})
    if(mode==='invalid')return '?'
    if(mode==='error')throw Error('review failed')
    if(mode==='late'||mode==='notify'||mode==='timeout')return new Promise(r=>signal.addEventListener('abort',()=>r('merge'),{once:true}))
    if(mode==='cap')return 'merge'
    const input={id:row.id,event,goal:row.goal,pending:row.pending,etaMs:row.etaMs}
    if(!live)return local(input)
    const r=await reviewer.judge('review',[input],'bridge')
    return r.valid?(r.answer==='W'?'wake':'merge'):null
  }
  const waiting=host.wait(second.cell,live?16000:3500)
  await listen.promise
  const t=now()
  first.release()
  const info=await seen.promise
  assert.equal(info.event,row.event)
  assert.equal(info.owner,second.cell);assert.equal(info.source,first.cell)
  if(mode==='late')second.release()
  if(mode==='notify')third.release()
  const choice=['late','notify'].includes(mode)?null:await decision.promise
  if(mode==='decide'&&choice==='merge')second.release()
  const result=await waiting,ms=Math.round(now()-t)
  assert.equal(info.signal.aborted,true)
  const merged=mode==='late'||mode==='decide'&&choice==='merge'
  assert.equal(result.status,merged?'done':'running',result.error)
  assert.ok(result.text.includes(row.event)&&!result.text.includes('private payload'))
  if(merged)assert.ok(result.text.startsWith('owner'))
  else{
    second.release()
    assert.equal((await host.wait(second.cell)).text,'owner')
  }
  if(['error','timeout','invalid'].includes(mode))assert.equal(choice,'fallback')
  if(mode==='cap')assert.ok(ms>=review.mergeMs-10&&ms<1500)
  if(mode==='timeout')assert.ok(ms>=review.timeoutMs-10&&ms<1000)
  if(mode==='notify')assert.ok(events.slice(startAt).some(e=>e[0]==='wake'&&e[3]==='notify'))
  if(!live&&mode==='decide')assert.equal(choice,row.label)
  assert.ok(events.slice(startAt).filter(e=>e[0]==='wake').length===(merged?0:1))
  console.log(row.id,mode,choice,result.status,ms)
}
const guard=setTimeout(()=>{console.error(events.slice(-8));process.exit(1)},live?60000:14000)
try{
  if(!live){
    wake.notify('turn/started',{threadId:'T',turn:{id:'first'}})
    for(const name of ['local','later','a','b'])wake.watch('T','bg',name)
    const producer=await host.exec('bg("local",Promise.resolve(4));text(await bg("local"));bg("later",5);bg("a",6);bg("b",7)')
    assert.equal(producer.text,'4')
    if(producer.status==='running')await host.wait(producer.cell)
    assert.equal((await host.exec('text(await bg("later"))')).text,'5')
    assert.equal(resumes.length,0)
    wake.notify('turn/completed',{threadId:'T',turn:{id:'first',status:'completed'}})
    await delay(60)
    assert.equal(resumes.length,1)
    assert.equal(resumes[0].toolOutput.output,'bg("a") ready\nbg("b") ready')
    assert.equal((await host.exec('text(await Promise.all([bg("a"),bg("b")]))')).text,'[6,7]')
    // A nonzero nested exit with public text gets priority over the reviewer.
    const bad=await launch('failed',false,1),other=await launch('later')
    let reviewed=false
    decide=()=>{reviewed=true;return 'merge'}
    listen=Promise.withResolvers()
    const wait=host.wait(other.cell,2000)
    await listen.promise
    bad.release()
    assert.match((await wait).text,/failed$/)
    assert.equal(reviewed,false)
    other.release()
    assert.equal((await host.wait(other.cell)).text,'later')
  }
  for(const row of pairs.slice(0,2))await scenario(row,'decide')
  if(!live)for(const mode of ['error','invalid','late','timeout','cap','notify'])await scenario(pairs[0],mode)
}finally{
  clearTimeout(guard)
  for(const gate of jobs.values())gate.resolve()
  wake.close();await host.close();srv.close()
  await reviewer?.close()
}
