// Real Code Mode binary, gated tool, with and without publisher receipt.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {proxy} from '../proxy.mjs'
import {openHost} from './host14.mjs'

for(const ackPublisher of [false,true]){
  const logs=[],telemetry=[]
  const log=(...e)=>logs.push(e)
  const srv=await proxy(process.env.CODE_MODE_HOST,process.env,process.cwd(),log,'',{
    mode:'bg',ackPublisher,telemetry:event=>telemetry.push(event)})
  const gate=Promise.withResolvers(),started=Promise.withResolvers()
  const host=await openHost(srv.url,log,async()=>{
    started.resolve()
    await gate.promise
    return {exit_code:0,output:'private-payload'}
  })
  try{
    const producer=await host.exec('bg("asset",tools.exec_command({cmd:"task"}))',20)
    assert.equal(producer.status,'running',producer.error)
    await started.promise
    const before=await host.exec('text("before")')
    assert.equal(before.text,'before')
    gate.resolve()
    const visible=[]
    for(let i=0;i<8;i++){
      await delay(40)
      const peer=await host.exec('text("other")')
      visible.push(peer.text)
      if(telemetry.some(q=>q.kind==='publisherClose'))break
    }
    const retired=telemetry.filter(q=>q.kind==='publisherClose')
    assert.equal(retired.length,1)
    assert.equal(retired[0].cell,producer.cell)
    assert.equal(retired[0].shown,ackPublisher)
    const marker='[cell '+producer.cell+' done]'
    assert.equal(visible.filter(t=>t.includes(marker)).length,Number(ackPublisher))
    assert.ok(visible.every(t=>t.startsWith('other')&&!t.includes('private-payload')))
    assert.equal((await host.exec('text((await bg("asset")).output)')).text,'private-payload')
    assert.match((await host.wait(producer.cell)).text,/already delivered/)
    assert.equal((await host.exec('text("after")')).text,'after')
    assert.ok(!logs.some(e=>e[0]==='wake'||e[0].endsWith('Error')))
    console.log('ack',ackPublisher,'real peer delivery, no duplicate or private payload, bg retrieval OK')
  }catch(error){console.error(logs.slice(-16));throw error}
  finally{gate.resolve();await host.close();srv.close()}
}
