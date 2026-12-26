// Estimate a cost scale for one avoidable inference. The following wait
// may still run for seconds. Its duration is not a wall time saving.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
const read=f=>readFileSync(f,'utf8').trim(),json=f=>JSON.parse(read(f)),lines=f=>read(f).split(/\r?\n/)
const keys=['plain','cached','write','input','output','reasoning','source','returned','total']
function ledger(name){
  // The fixed step ledger contains numbers and simple quoted identifiers.
  // No arbitrary tool call contents are interpolated here.
  const [header,...data]=lines('ptc17-'+name+'-steps.csv')
  const fields=header.split(',')
  const steps=data.map(l=>{
    const x=l.split(',').map(token=>token?JSON.parse(token):null)
    assert.equal(x.length,fields.length)
    return Object.fromEntries(fields.map((k,i)=>[k,x[i]]))
  })
  return {...json('ptc17-'+name+'-decisions.json'),steps}
}
const jobs=[ledger('campaign'),ledger('memory')]
const pairs=json('ptc17-random.json').pairs.filter(p=>p.label==='merge')
const selected=[]
for(const p of pairs){
  assert.ok(p.early.again&&p.early.direction==='wake'&&p.defer.direction==='merge'&&!p.defer.again)
  const dir=p.early.trial
  const source=jobs.find(t=>t.cases.some(c=>c.trial===dir))
  const trial=source.cases.find(c=>c.trial===dir)
  const i=trial.episodes.findIndex(e=>e.phase===p.early.phase)
  const candidates=source.candidates.filter(e=>e.trial===dir)
  assert.equal(candidates.length,trial.episodes.length)
  const h=candidates[i]
  assert.ok(h.again&&h.delay===p.early.deliveryMs)
  const trace=lines(dir+'/calls.jsonl').map(JSON.parse)
  const receipt=trace.find(x=>x.type==='output'&&x.ms===h.returned&&x.body.startsWith('Script running with cell ID'))
  assert.ok(receipt)
  const calls=trace.filter(x=>x.type==='call')
  const j=calls.findIndex(x=>x.id===receipt.id)
  assert.ok(j>=0)
  const next=calls[j+1]
  for(const c of [calls[j],next]){
    assert.equal(c.name,'wait')
    assert.equal(String(JSON.parse(c.code).cell_id),h.owner)
    assert.ok(!JSON.parse(c.code).terminate)
  }
  const charges=source.steps.filter(s=>s.dir===dir&&s.callId===next.id)
  assert.equal(charges.length,1)
  assert.equal(charges[0].requests,1)
  selected.push(charges[0])
}
assert.equal(new Set(selected.map(r=>r.dir+'/'+r.callId)).size,selected.length)
const add=(rs,k)=>+rs.reduce((a,r)=>a+r[k],0).toFixed(7)
const charge=rows=>Object.fromEntries(['requests',...keys,...keys.map(k=>k==='total'?'usd':k+'USD')].map(k=>[k,add(rows,k)]))
const repeats=charge(selected)
const schema=json('ptc17-schema-replay.json').summary.find(x=>x.suite==='all'&&x.focus).usage
const avg=repeats.usd/repeats.requests,price=schema.usd/schema.requests
const rows=[['无独立动作，下一次请求',repeats],['离线精简规则生成',schema]]
const unit=(label,x)=>'| '+[label,x.requests,...keys.map(k=>x[k]+' / $'+x[k==='total'?'usd':k+'USD'].toFixed(7))].join(' | ')+' |'
const text=['# PTC17 · 省一次推理值多少','',
  '只看随机配对中没有提前动作、实际早返后又等同一个 cell 的阶段。从该次返回的调用 ID 找到下一次 wait，联到逐请求用量。每项只计一次。第二行是同一批四个模板使用精简说明生成规则的全部离线请求。两行均为总账中的子集。','',
  '| 范围 | 请求 | 普通输入 | 缓存读 | 缓存写 | 输入 | 输出 | 其中推理 | 工具源码 | 工具返回 | 合计 |',
  '|---|'+'---:|'.repeat(10),...rows.map(x=>unit(...x)),'',
  '按每百万普通输入 $8、缓存读 $0.40、缓存写 $10、输出 $40 统一折算，每格为 token / USD。推理含在输出中，工具两列与用量有重叠。','',
  '发出重复等待请求的平均折算为 $'+avg.toFixed(6)+'，精简规则的平均折算为 $'+price.toFixed(6)+'。两者之比为 '+(price/avg).toFixed(2)+'。按这个量级，一次规则生成需要减少约 '+Math.ceil(price/avg)+' 次这样的请求才抵得过自身开销。若只有一半事件可合并且预测全对，需要约 '+Math.ceil(2*price/avg)+' 次后续事件。','',
  '这是按毛成本做的估算。等待完成后看到的结果仍要交付，缓存命中、后续思考与主模型响应长度也会变化。整题净变化请看分项总账。等待期间的墙钟时间不能直接视为省下的时间。真实价格比例、模板复用次数和漏唤损失都能改变判断。']
writeFileSync('ptc17-tradeoff.md',text.join('\n')+'\n')
console.log('requests',selected.length,'mean',avg,'rule mean',price,'ratio',price/avg)
