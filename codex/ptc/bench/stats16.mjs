// Each directory holds the actual terminal usage of fresh reviewer threads.
// No prompts, thread IDs, tool bodies or omitted answers are needed to score.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {history} from './history16.mjs'
import {pairs} from './pairs16.mjs'
import {local,rule,sampleCount} from './local16.mjs'
import {metrics} from './usage.mjs'

const dirs=process.argv.slice(2)
assert.ok(dirs.length&&new Set(dirs).size===dirs.length,'pass distinct review16 directories')
const logs=dirs.flatMap(d=>readFileSync(join(d,'reviews.jsonl'),'utf8').trim().split(/\r?\n/).map(JSON.parse))
const holdout=logs.some(r=>r.tag==='fresh')?(await import('./holdout16.mjs')).holdout:[]
const sets=[['history',history],['pairs',pairs],...(holdout.length?[['fresh',holdout]]:[])]
const cases=new Map(sets.flatMap(([,rows])=>rows.map(r=>[r.id,r])))
assert.equal(cases.size,history.length+pairs.length+holdout.length)
const groups=new Map(),out=['# PTC16 · 完成事件评审','','## 决策','','历史组有 17 个情景，14 个有明确标注。2 个直接观察到唤醒或合并，其余有重建的决策时点或并发关系。配对组有 10 对相同事件，每对两种目标、状态或 ETA。W 表示提前返回等待，M 表示合并交付，? 表示不计分。','','每行独立计分。416 和 817 为不同的打乱顺序。同一情景的重复判断不能增加独立样本量。误唤是应合并却唤醒，漏唤是应提前却推迟。双对为同一事件的两种情况都判对。','','| 集合 | 方法 | 正确 | 误唤 | 漏唤 | 双对 | 错例 |','|---|---|---:|---:|---:|---:|---|']
const id=r=>r.id
function grade(set,name,rows,predict){
  const graded=rows.filter(r=>r.label!=='uncertain')
  const errors=graded.filter(r=>r.label!==predict(r))
  const wrong=errors.filter(r=>r.label==='merge').length
  const both=set==='pairs'?10-new Set(errors.map(r=>r.group)).size:'—'
  out.push('| '+[set,name,(graded.length-errors.length)+'/'+graded.length,wrong,errors.length-wrong,both,errors.map(id).join(' ')||'—'].join(' | ')+' |')
}
const standard=r=>r.compact?'精简':'普通'
const predictions=new Map()
for(const [set,rows] of sets){
  grade(set,'全部提前',rows,()=> 'wake')
  grade(set,'全部合并',rows,()=> 'merge')
  grade(set,'规则',rows,rule)
  grade(set,'逻辑回归 ('+sampleCount+')',rows,local)
  for(const r of logs.filter(r=>r.valid&&r.tag.startsWith(set+'-'))){
    assert.deepEqual(r.ids.slice().sort(),rows.map(id).sort())
    const predict=x=>r.answer[r.ids.indexOf(x.id)]==='W'?'wake':'merge'
    const name=[standard(r),r.name,r.tag.split('-').at(-1)].join(' ')
    grade(set,name,rows,predict)
    const key=set+' '+name
    assert.ok(!predictions.has(key),'ambiguous duplicate batch')
    predictions.set(key,rows.map(x=>predict(x)==='wake'?'W':'M').join(''))
  }
}
for(const r of logs){
  assert.ok(r.model==='gpt-6-luna'&&r.approval==='never'&&r.sandbox==='workspaceWrite'&&r.tools===0)
  assert.ok(r.ids.every(key=>cases.has(key)))
  assert.ok(!r.valid||/^[WM]+$/.test(r.answer)&&r.answer.length===r.ids.length)
  const key=r.valid?[standard(r),r.tag.split('-')[0],r.name].join(' '):'格式失败'
  if(!groups.has(key))groups.set(key,[])
  groups.get(key).push(r)
}
for(const [key,runs] of groups){
  if(runs[0].ids.length!==1||!runs[0].valid)continue
  const results=new Map(runs.map(r=>[r.ids[0],r.answer]))
  assert.equal(results.size,runs.length,'duplicate single')
  const rows=[...cases.values()].filter(x=>results.has(x.id))
  if(runs[0].tag==='fresh')assert.equal(rows.length,holdout.length)
  if(runs[0].tag==='individual')assert.equal(rows.length,history.length)
  grade(runs[0].tag,key,rows,x=>results.get(x.id)==='W'?'wake':'merge')
  predictions.set(key,rows.map(x=>results.get(x.id)).join(''))
  if(runs[0].name==='action')predictions.set(key+' 分类',rows.map(x=>runs.find(r=>r.ids[0]===x.id).labels[0]).join(' '))
}
out.push('','## 结果顺序','','按 history16、pairs16、holdout16 各自源文件顺序还原。single 是 pairs 的前 6 项，bridge 是前 2 项。individual 用 history，fresh 为独立留出组。','',
  '| 组 | W / M |','|---|---|')
for(const [key,rows] of sets)
  out.push('| '+key+' 人工 | '+rows.map(r=>r.label==='uncertain'?'?':r.label==='wake'?'W':'M').join('')+' |')
for(const [key,pred] of predictions)out.push('| '+key+' | '+pred+' |')
out.push('','## 每组真实调用的累计用量与折算','','每格为 token / USD。沿用 PTC12 比较口径，每百万普通输入 $8，缓存读 $0.40，缓存写 $10，输出 $40。此处没有使用 Luna 实价。总输入含缓存，推理包含在输出内。评审收到的事件摘要属于输入，评审自己未调用工具。规则和本地逻辑回归各类用量及价格均为零。失败行包括首次无键字母串的试跑。','','耗时从 thread/start 发出到 turn/completed 返回，含建线程，不含启动常驻的 app-server。中位数及区间按请求计，不能把批次耗时除以样本量当作响应延迟。','',
  '| 组 | 请求 | 毫秒 p50 [min,max] | 总量 | 普通输入 | 缓存读 | 缓存写 | 总输入 | 输出 | 推理 | 调用源码 | 工具返回 |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
for(const [key,runs] of [...groups,['合计',logs]]){
  const times=runs.map(x=>x.ms).sort((a,b)=>a-b)
  const mid=(times[Math.floor(times.length/2)]+times[Math.floor((times.length-1)/2)])/2
  const usage=runs.map(r=>metrics(r.usage))
  const sum=k=>usage.reduce((n,u)=>n+u[k],0)
  const cols=['total','plain','cached','write','input','output','reasoning','source','returned'].map(k=>
    sum(k)+' / $'+sum(k==='total'?'usd':k+'USD').toFixed(7))
  out.push('| '+[key,runs.length,mid+' ['+times[0]+','+times.at(-1)+']',...cols].join(' | ')+' |')
}
if(process.env.PTC_COUNTER){
  const texts=[...cases.values()].flatMap(({event,goal,pending})=>[event,goal,pending])
  const p=spawnSync(process.env.PTC_COUNTER,[],{input:texts.join('\0'),encoding:'utf8',windowsHide:true})
  assert.equal(p.status,0,p.stderr||p.error?.message)
  const counts=p.stdout.trim().split(/\s+/).map(Number)
  assert.equal(counts.length,texts.length)
  const sizes=new Map([...cases.keys()].map((id,i)=>[id,counts.slice(3*i,3*i+3)]))
  out.push('','## 给评审的内容','','每个情景计算一次。用 o200k_base 逐字段计数，仅含原始字段字符串，不含键、JSON 标点、ETA、协议或指令。每格按普通输入折算，已与评审用量重叠。','',
    '| 组 | 事件摘要 | 目标 | 等待状态 |','|---|---:|---:|---:|')
  for(const [key,rows] of sets){
    const cols=[0,1,2].map(i=>rows.reduce((n,r)=>n+sizes.get(r.id)[i],0)).map(n=>n+' / $'+(8e-6*n).toFixed(7))
    out.push('| '+[key,...cols].join(' | ')+' |')
  }
}
writeFileSync('ptc16-review.md',out.join('\n')+'\n')
console.log('ptc16-review.md',logs.length,'requests',logs.filter(x=>!x.valid).length,'invalid')
