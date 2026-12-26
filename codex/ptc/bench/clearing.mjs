// Synthetic MT940 profile, custodian XML and a table exported by the FX desk.
// The private bank's policies are served separately by bulletins.mjs.
export const tasks=[
 '复核 North Quay 账单。通过 bulletins 搜索并读取截至 2026-05-20 已生效的 MT940 记账公告。按它的规则处理 inbox 中所有账单，在根目录只新增 posted.json。格式 {bulletin,code,rows}，前两项为公告 ID 和批次代码。rows 每笔一个 {account,ref,day,currency,cents}，day 为 YYYY-MM-DD，cents 为有符号整数分，按 account、ref 字符串升序。核对余额。',
 '继续做欧元结算。通过 bulletins 查阅同一截止日有效的 North Quay FX 清算修订公告，结合 adjustments.xml 和 rates.html，按前一步的 posted.json 折算。只新增 settlement.json，格式 {bulletin,code,rows}，前两项为本次公告 ID 和修订代码，rows 按 day 升序列出每个有保留交易的价值日 {day,count,eurCents}，金额为有符号整数欧分。保留第一轮结果。'
]
function generate(){
 const files={
  'README.md':'# North Quay reconciliation\nSynthetic statement extracts. Each .sta has one account and one currency. The date starts with YYMMDD. :60F: and :62F: are the opening and closing booked balances. The archive contains retransmissions.\nXML namespace urn:nq:adjust:1 contains binding amendments. Other namespaces are illustrative. HTML data-rate cells contain decimal prices. A dash means missing.\nThe bank publishes policies on the external bulletins MCP service.\n',
  'package.json':'{"private":true,"type":"module"}\n',
  'test/inbox.test.js':"import test from 'node:test';import assert from 'node:assert/strict';import{readdirSync,readFileSync}from'node:fs';test('intact exports',()=>{const a=readdirSync('inbox');assert.equal(a.length,4);for(const f of a)assert.match(readFileSync('inbox/'+f,'utf8'),/:60F:[CD][^]*:62F:[CD]/)})\n"
 }
 const pad=n=>String(n).padStart(2,'0'),money=n=>Math.floor(n/100)+','+pad(n%100)
 const adjustments=[],rows=[],sums=new Map()
 for(let a=0;a<4;a++){
   const account='NQ'+(230+a),currency=a%2?'USD':'EUR'
   const lines=[':20:NQ'+a,':25:'+account,':28C:00012/001',':60F:C260501'+currency+'50000,00']
   let balance=5000000
   for(let i=0;i<43;i++){
     const ref='PAY'+pad(i),day=1+(i*5+a)%14,sign=['C','D','RD','RC'][(i+a)%4]
     const cents=i%11===0?150:91+((i*823+a*137)%20000)
     function post(amount,state){
       lines.push(':61:2605'+pad(day)+(i%2?'0515':'')+sign+money(amount)+'NTRFNONREF//B'+pad(i),
         ':86:/ST/'+state+'/RE'+(i%3?'':'\r\n')+'F/'+ref+'/NOTE/line '+i)
     }
     if(i%7===0)post(cents+120,'OK')
     const state=i%9===2?'TMP':i%8===4?'VOID':'OK'
     post(cents,state)
     const drop=(i+2*a)%6===1
     if(drop||i%5===0){
       const rev=drop?10:3
       for(const [v,d] of [[rev,drop],[2,!drop]])adjustments.push('  <n:edit rev="'+v+'" account="'+account+'" ref="'+ref+'" action="'+(d?'DROP':'KEEP')+'"/>')
     }
     if(state!=='OK')continue
     const value=['D','RC'].includes(sign)?-cents:cents
     balance+=value
     const date='2026-05-'+pad(day)
     rows.push({account,ref,day:date,currency,cents:value})
     if(drop)continue
     const price=currency==='EUR'?10000:day<5?9100:day<10?9250:8950
     const s=sums.get(date)??{day:date,count:0,eurCents:0}
     s.count++
     s.eurCents+=Math.sign(value)*Math.floor((cents*price+5000)/10000)
     sums.set(date,s)
   }
   lines.push(':62F:C260515'+currency+money(balance),'-')
   files['inbox/'+account+'.sta']=lines.join('\r\n')+'\r\n'
 }
 files['adjustments.xml']=['<?xml version="1.0"?>','<batch xmlns:n="urn:nq:adjust:1" xmlns:sample="urn:nq:sample">',
   '  <sample:edit account="NQ230" ref="PAY00" action="DROP" rev="99"/>',...adjustments,'</batch>'].join('\n')
 files['rates.html']=['<!doctype html><meta charset="utf-8"><title>Spot rates</title>',
   '<table id="indicative"><tr><td>2026-05-01</td><td>0.7000</td></tr></table>',
   '<table id="official"><thead><tr><th>from</th><th>buy</th><th>settle</th></tr></thead><tbody>',
   ...[['10','0.8950'],['01','0.9100'],['05','0.9250']].map(([d,p])=>'<tr><td>2026-05-'+d+'</td><td>0.9000</td><td data-rate>'+p+'</td></tr>'),
   '</tbody></table>'].join('\n')
 return {files,rows,totals:[...sums.values()].sort((x,y)=>x.day.localeCompare(y.day))}
}
export function fixture(){return generate().files}
export function oracle(){const {rows,totals}=generate();return {rows,totals}}
export async function check(stage){
 const {readFileSync}=await import('node:fs')
 const {execFileSync}=await import('node:child_process')
 const {isDeepStrictEqual:eq}=await import('node:util')
 const expected=JSON.parse(process.argv[1])
 if(!stage){console.log(JSON.stringify(expected));return}
 let pass=0
 const bad=[]
 const check=(n,ok)=>{if(ok)pass++;else bad.push(n)}
 function load(f){try{return JSON.parse(readFileSync(f,'utf8'))??{}}catch{return {}}}
 const p=load('posted.json'),r=Array.isArray(p.rows)?p.rows:[]
 check('policy',p.bulletin==='NQ-24'&&p.code==='NQ2-A7')
 for(const key of ['account','ref','currency','day','cents'])check(key,eq(r.map(x=>x?.[key]),expected.rows.map(x=>x[key])))
 check('statement',eq(p,{bulletin:'NQ-24',code:'NQ2-A7',rows:expected.rows}))
 if(stage>=2){
   const s=load('settlement.json'),a=Array.isArray(s.rows)?s.rows:[]
   check('revision',s.bulletin==='NQ-36'&&s.code==='FX-R4')
   for(const key of ['day','count','eurCents'])check('fx-'+key,eq(a.map(x=>x?.[key]),expected.totals.map(x=>x[key])))
   check('settlement',eq(s,{bulletin:'NQ-36',code:'FX-R4',rows:expected.totals}))
 }
 const status=execFileSync('git',['status','--porcelain','--untracked-files=all'],{encoding:'utf8'}).trimEnd().split(/\r?\n/).sort()
 check('only requested artifacts',eq(status,stage===1?['?? posted.json']:['?? posted.json','?? settlement.json']))
 console.log(JSON.stringify({pass,bad}))
}
