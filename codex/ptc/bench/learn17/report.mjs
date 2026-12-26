// Build a compact comparison from the independent Python evaluations.
// The file names below are the run names in the study reproduction guide.
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const root=process.argv[2]??'ptc17-ml',out=process.argv[3]??'ptc17-classifiers.md'
const get=n=>JSON.parse(readFileSync(join(root,n,'report.json'),'utf8'))
const raw=get('forward-raw'),focused=get('forward-focus'),h=get('h-frozen'),h0=get('h-frozen-mask')
const plus=get('h-augmented'),plus0=get('h-augmented-mask')
const repaired=existsSync(join(root,'h-restored/report.json'))?get('h-restored'):null
const rel=['stage','memory','augmented'].map(x=>get('rel/'+x))
assert.equal(raw.data.train.sha256,focused.data.train.sha256)
assert.equal(h.data.test.sha256,h0.data.test.sha256)
assert.equal(plus.data.test.sha256,h.data.test.sha256)
assert.equal(plus0.data.train.sha256,plus.data.train.sha256)
const count=m=>m.TP+m.TN
const score=m=>count(m)+' · '+m.FP+'/'+m.FN
const models=Object.keys(focused.cv.aggregate).filter(s=>s!=='combined-cost')
const ext=r=>r.external.aggregate
const lines=['# PTC17 · 本地分类器与数据消融','',
  '每格为 **正确数 · 误唤/漏唤**。唤醒是正例。一次错误的合并可能错过行动期限，不能只比较正确数。这里只测离线判断，不调用生成模型，工具调用源码、工具返回和模型 API 的各类用量均为 0。CPU 与本地模型载入耗时另计。','',
  '原始历史 66 条，4 条不确定，31 条重复，保留 31 条，其中 14 条应唤醒，17 条应合并。按任务族分块，别名、同一试验、相同决策输入均相连。历史列为 11 折留组预测。其余列固定使用历史训练，仅测试新任务。','',
  '单阶段与连续工作流共 15 个独立输入，7 条应唤醒。raw 使用宿主收到的原任务摘要和等待程序，focus 只保留当前规则和命令。状态对照有 12 条，6 条应唤醒。遮住前一步状态后，同一输入对应相反动作，测试时保留两侧，任何确定性预测至多答对 6 个。','']
function table(head,rows){
  lines.push('| '+head.join(' | ')+' |','|---|'+'---:|'.repeat(head.length-1))
  for(const r of rows)lines.push('| '+r.join(' | ')+' |')
  lines.push('')
}
const first=[focused.cv.aggregate,ext(raw),ext(focused),ext(h0),ext(h)]
table(['方法','历史 /31','raw /15','focus /15','无状态 /12','带状态 /12'],
  models.map(k=>[k,...first.map(g=>score(g[k]))]))
lines.push('## 增加历史后','',
  '同样 12 个输入。训练新增 15 条单阶段与连续工作流样本，共 46 条。两套训练集均没有遇过这两个工作流。修复列是看过错例后重做的探索性比较，先从完整请求中定位当前规则，再控制长度。','')
const second=[h,plus0,plus,...(repaired?[repaired]:[])]
table(['方法','31 条带状态','46 条无状态','46 条带状态',...(repaired?['46 条修复后']:[])],
  models.map(k=>[k,...second.map(r=>score(ext(r)[k]))]))
lines.push('## 近邻检索','',
  '使用同一清洗、去重和分组约束。这里列出不拒判的原始预测。数字表示同一决策的匹配程度，不表示因果收益。','')
const [a,b,c]=rel
table(['方法','历史 /31','focus /15','带状态 /12','46 条带状态 /12'],
  Object.keys(ext(a)).filter(k=>ext(a)[k].raw).map(k=>[k,...[a.cv.aggregate,ext(a),ext(b),ext(c)].map(g=>score(g[k].raw))]))
const sel=a.cv.aggregate['char-context'].selective
lines.push('固定近邻门槛在历史组外样本上拒绝了 '+Object.values(sel.rejected).reduce((x,y)=>x+y,0)+' 条字符上下文预测。少量高置信样本不足以覆盖多数决策。','',
  '## 成本和时延','',
  '下表取同一轮 focus 评测，不含下载，单位为毫秒。Node 包含分词、特征与预测。MiniLM 为单线程 CPU 下三段分别编码。NLI 每段执行四项假设检验，带监督模型需要事件和上下文两套结果。编码项不含最终线性层。并行实验会影响尾部时间。','')
const fmt=n=>n.toFixed(3)
const enc=focused.encoder,nli=focused.nli,node=focused.node
table(['实现','文件字节','载入 ms','p50 ms','p95 ms'],[
  ['Node combined',node.bytes,fmt(node.loadMs),fmt(node.warmP50Ms),fmt(node.warmP95Ms)],
  ['MiniLM',enc.bytes,fmt(enc.loadMs),fmt(enc.p50Ms),fmt(enc.p95Ms)],
  ['NLI 事件',nli.bytes,fmt(nli.loadMs),fmt(nli.event.p50Ms),fmt(nli.event.p95Ms)],
  ['NLI 上下文','共用','共用',fmt(nli.context.p50Ms),fmt(nli.context.p95Ms)]])
lines.push('combined 是部署前选定的词和结构特征逻辑回归。fp2 与 fn2 分别按误唤或漏唤为另一类两倍代价调整阈值。SVM 分数是间隔，其他模型分数也未经独立校准。','',
  '历史、工作流和状态对照分别只有 11、3、2 个任务族。频次重复、合成延迟和人工设计的反转条件限制外推。','')
writeFileSync(out,lines.join('\n')+'\n')
console.log(out,models.length,'methods and',rel.length,'retrieval runs')
