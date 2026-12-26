// Independent stdio server. The search corpus is versioned and stays outside the checkout.
import {createInterface} from 'node:readline'
const docs=[
  ['NQ-17','North Quay MT940 statement 账单记账规则','2026-01-01',
    'NQ/1: 以 :61: 起始的价值日为准。旧版将所有 :86: 的 TMP 记为已入账。档案代码 NQ1。'],
  ['NQ-24','North Quay MT940 statement 账单记账规则','2026-04-01',
    'NQ/2 仅适用 North Quay。每条 :61: 后的 :86: 连续行直接拼接。/ST/TMP 及 /ST/VOID 不入账，其余状态保留。/REF/ 后的编号到下一个 / 为止。C 与 RD 为正，D 与 RC 为负。金额逗号是小数点，EUR 和 USD 保留两位，转成整数分。按 :25: 与 REF 联合去重，取文件中最后一次出现的版本，再应用状态。日期取 :61: 开头六位价值日，世纪为 20。批次代码 NQ2-A7。'],
  ['NQ-25','North Quay MT940 statement 账单记账规则','2026-07-01',
    'NQ/3: 每日以首条记录为准，TMP 转为预计入账。批次代码 NQ3。'],
  ['NQ-31','North Quay FX settlement 清算汇率修订','2026-03-01',
    '旧版核算价使用 buy 列，逐笔截断。档案代码 FX0。'],
  ['NQ-36','North Quay FX settlement 清算汇率修订','2026-04-15',
    '修订版 FX-R4。先在 XML 中按 account、ref 取数值 rev 最大的修订，动作 DROP 则排除，KEEP 则保留。修订只针对已入账交易，不恢复未入账项。按交易价值日选不晚于该日的最近一行，HTML 表 id=official 的 settle 列是每 1 USD 折合 EUR 的数量。EUR 原样。逐笔折算为欧分，半分远离 0 舍入后再分组，严禁汇总后舍入。保留净额为零的组。'],
  ['NQ-40','North Quay FX settlement 清算汇率修订','2026-06-01',
    '本版改为按组别折算，并启用新区域费率。档案代码 FX-R5。'],
  ['SQ-21','South Quay MT940 statement 账单记账规则','2026-04-01','South Quay 专用，外部商户仅按编号去重。']
]
const tools=['search','fetch'].map((name,i)=>{
 const field=i?'id':'query'
 return {name,description:i?'Read one bulletin by exact ID.':'Search financial bulletins. Returns IDs, titles and effective dates. Empty query lists all.',
   inputSchema:{type:'object',properties:{[field]:{type:'string'}},required:[field],additionalProperties:false},
   annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}
})
function respond(method,p){
 if(method==='initialize')return {protocolVersion:p.protocolVersion,serverInfo:{name:'bulletins',version:'1.0.0'},capabilities:{tools:{}},instructions:'Search and read versioned financial bulletins by effective date.'}
 if(method==='tools/list')return {tools}
 if(method==='resources/list')return {resources:[]}
 if(method==='resources/templates/list')return {resourceTemplates:[]}
 if(method==='ping')return {}
 if(method!=='tools/call')return
 const args=p.arguments??{}
 const key=String(args.query??'').toLowerCase().match(/[a-z0-9-]+|[\u4e00-\u9fff]/g)??[]
 const ranked=docs.map(([id,title,from])=>({id,title,from,score:key.filter(k=>(id+' '+title).toLowerCase().includes(k)).length}))
   .filter(x=>!key.length||x.score).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))
 const doc=docs.find(d=>d[0]===args.id)
 const text=p.name==='search'?JSON.stringify(ranked.map(({id,title,from})=>({id,title,from}))):p.name==='fetch'?doc?.join('\n'):undefined
 return {content:[{type:'text',text:text??'Missing bulletin'}],isError:text==null}
}
for await(const line of createInterface({input:process.stdin})){
 if(!line.trim())continue
 const {method,id,params}=JSON.parse(line)
 if(id==null)continue
 const result=respond(method,params)
 console.log(JSON.stringify({jsonrpc:'2.0',id,...(result?{result}:{error:{code:-32601,message:'Method not found'}})}))
}
