// Evidence of extra waits on silently retired publishers. Identify the
// attempted wait by call ID, independently of aggregate scheduling counters.
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const read=file=>readFileSync(file,'utf8').trim()
const lines=file=>read(file).split(/\r?\n/)
const log=file=>lines(file).map(JSON.parse)
const [follow,...prior]=process.argv.slice(2)
assert.ok(follow&&prior.length)
const totals=rows=>Object.fromEntries(['requests','plain','cached','write','input','output','reasoning','source','returned','total',
  'plainUSD','cachedUSD','writeUSD','inputUSD','outputUSD','reasoningUSD','sourceUSD','returnedUSD','usd']
  .map(k=>[k,+rows.reduce((n,r)=>n+r[k],0).toFixed(7)]))
const trials=[],old=[],extra=[]
for(const prefix of [...prior,follow]){
  const discovery=prefix!==follow
  const cases=JSON.parse(read(prefix+'decisions.json')).cases.filter(c=>c.paired)
  const [header,...data]=lines(prefix+'steps.csv')
  const keys=header.split(',')
  const costs=data.map(s=>{
    const x=s.split(',').map(k=>k?JSON.parse(k):null)
    assert.equal(x.length,keys.length)
    return Object.fromEntries(keys.map((k,i)=>[k,x[i]]))
  })
  for(const c of cases){
    const events=log(c.trial+'/events.jsonl'),trace=log(c.trial+'/calls.jsonl')
    const calls=trace.filter(x=>x.type==='call'),outs=trace.filter(x=>x.type==='output')
    const starts=events.filter(e=>e[1]==='bg'&&e[2]==='start')
    const ids=new Set(starts.map(e=>e[4]))
    const closed=trace.filter(x=>x.type==='host'&&x.kind==='publisherClose')
    const receipts=[]
    for(const item of closed){
      assert.ok(ids.has(item.cell))
      assert.equal(closed.filter(x=>x.cell===item.cell).length,1)
      const visible=outs.filter(x=>x.ms>=item.ms-1&&x.body.includes('[cell '+item.cell+' done]'))
      assert.ok(!item.shown||c.variant==='ack')
      assert.ok(visible.length<=1)
      receipts.push({cell:item.cell,visible:visible[0]?.ms,shown:item.shown})
    }
    const duplicates=[]
    for(const x of outs){
      const match=x.body.match(/\[cell (\S+) already delivered with cell (\S+)\]/)
      if(!match)continue
      const [,cell,peer]=match
      const req=calls.find(y=>y.id===x.id)
      if(req?.name!=='wait')continue
      assert.equal(String(JSON.parse(req.code).cell_id),cell)
      const visible=outs.some(y=>y.ms<req.ms&&y.body.includes('[cell '+cell+' done]'))
      const retired=trace.find(y=>y.type==='host'&&y.kind==='finish'&&y.cell===cell&&y.ms<=req.ms)
      const fresh=closed.find(y=>y.cell===cell&&y.owner===peer&&y.ms<=req.ms)
      const bill=costs.filter(y=>y.dir===c.trial&&y.callId===req.id)
      assert.equal(bill.length,1)
      const publisher=ids.has(cell)
      if(publisher&&retired&&!visible&&discovery)old.push(bill[0])
      if(fresh)extra.push(bill[0])
      duplicates.push({cell,peer,publisher,visible,retired:!!retired,confirmed:!!fresh,
        lag:retired?req.ms-retired.ms:null,step:bill[0].step})
    }
    trials.push({discovery,suite:c.suite,batch:c.batch,variant:c.variant,pass:c.pass,main:c.main,
      publishers:ids.size,receipts,duplicates,wallSec:c.wallSec,waits:c.waits})
  }
}
const before=trials.filter(t=>t.discovery),after=trials.filter(t=>!t.discovery)
const summaries=[]
for(const arm of ['none','pre','bg','ack']){
  const g=after.filter(t=>t.variant===arm),all=g.flatMap(t=>t.receipts)
  const repeat=g.flatMap(t=>t.duplicates)
  summaries.push({arm,n:g.length,pass:g.filter(t=>t.pass).length,main:totals(g.map(t=>t.main)),
    seconds:+g.reduce((s,r)=>s+r.wallSec,0).toFixed(2),waits:g.reduce((s,r)=>s+r.waits,0),
    bg:g.filter(t=>t.publishers>0).length,publishers:g.reduce((s,r)=>s+r.publishers,0),
    exposed:g.filter(t=>t.receipts.length).length,closed:all.length,shown:all.filter(t=>t.shown).length,
    seen:all.filter(t=>t.visible!=null).length,duplicate:repeat.length,confirmed:repeat.filter(r=>r.confirmed).length,
    afterMarker:repeat.filter(t=>t.visible&&t.confirmed).length})
}
const discovery=before.flatMap(t=>t.duplicates)
const rows=['# PTC17 · 后台发布者结束后要不要给出 cell 编号','',
  '发现集共 '+before.length+' 次自由任务，出现 '+discovery.length+' 次等待已经交付的 cell。其中 '+old.length+' 次可确认这个 cell 发布了后台任务、宿主记录了结束、此前没有可见的编号完成标记。旧记录缺少直接的静默回收事件，因此只据可见证据计数。','',
  '后续在原来出现过这种等待的三题上做四组对照。captions 和 switchyard 换种子，chess 沿用固定题。ack 与 bg 的唯一调度差别是用其他结果交付之后剩余的预算，给原本静默回收的空输出发布者附加 [cell N done]。不额外唤醒，不公开后台数据。','',
  '| 组 | 通过 | 主请求 | 模型秒 | 等待调用 | 使用 bg 的会话 | 发布 cell | 有静默回收的会话 | 可标记 cell | 附加 / 实见 | 再等已交付 | 其中静默回收 | 其中见标记后 |',
  '|---|'+'---:|'.repeat(12)]
for(const t of summaries){
  const measured=['bg','ack'].includes(t.arm)
  rows.push('| '+[t.arm,t.pass+'/'+t.n,t.main.requests,t.seconds,t.waits,...(measured?[t.bg,t.publishers,t.exposed,t.closed,
    t.shown+'/'+t.seen,t.duplicate,t.confirmed,t.afterMarker]:Array(8).fill('—'))].join(' | ')+' |')
}
rows.push('','“实见”只表示标记出现在模型收到的工具消息中。对照组没有发布 cell 观测时记为缺失。不同组可能选择不同操作，按是否触发筛选的结果有选择偏差。整组按分配比较，另列每次运行的曝光。','',
  '| 批次 | 任务 | 组 | 发布 cell | 可标记 | 实见 | 再等 | 通过 |','|---|---|---|---:|---:|---:|---:|---:|')
for(const x of after.filter(t=>['bg','ack'].includes(t.variant))){
  rows.push('| '+[x.batch,x.suite,x.variant,x.publishers,x.receipts.length,x.receipts.filter(t=>t.visible!=null).length,
    x.duplicates.length,x.pass].join(' | ')+' |')
}
rows.push('','每格为 token / USD，按 PTC12 统一权重折算。后续组已包含在总账。两行重复等待请求是各组的子集，推理额和工具列有重叠。','',
  '| 范围 | 请求 | 普通输入 | 缓存读 | 缓存写 | 输入 | 输出 | 其中推理 | 工具源码 | 工具返回 | 总计 |','|---|'+'---:|'.repeat(10))
for(const [name,u] of [...summaries.map(s=>[s.arm,s.main]),['发现集重复等待',totals(old)],['后续回收后重复等待',totals(extra)]]){
  rows.push('| '+[name,u.requests,...['plain','cached','write','input','output','reasoning','source','returned','total']
    .map(k=>u[k]+' / $'+u[k==='total'?'usd':k+'USD'].toFixed(7))].join(' | ')+' |')
}
writeFileSync('ptc17-ack.md',rows.join('\n')+'\n')
writeFileSync('ptc17-ack.json',JSON.stringify({summaries,trials},null,2)+'\n')
console.log('earlier',before.length,'repeated',discovery.length,'publishers without visible marker',old.length)
for(const t of summaries)console.log(t.arm,t.n,t.pass,t.exposed,t.closed,t.shown,t.seen,t.duplicate,t.confirmed,t.afterMarker,t.main.requests,t.main.usd)
