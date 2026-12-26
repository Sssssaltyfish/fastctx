// Offline acceptance run. Uses real service times and no model credentials.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {join,dirname,basename} from 'node:path'
import {prepare} from './natural17.mjs'

const decoder=String.raw`function time(s){
  const [h,m,sec,ms]=s.split(/[.:]/).map(Number)
  return ((h*60+m)*60+sec)*1000+ms
}
export function decode(lang,{offsetMs,vtt}){
  return vtt.trim().replaceAll('\r','').split(/\n{2,}/).slice(1)
    .filter(block=>!block.startsWith('NOTE ')).map(block=>{
      const [id,t,...lines]=block.split('\n')
      const [a,,b]=t.split(' ')
      const text=lines.join(' ').replace(/<\/?[bi]>/g,'').replaceAll('&lt;','<')
        .replaceAll('&gt;','>').replaceAll('&amp;','&').replace(/\s+/g,' ').trim()
      return {lang,id,start:offsetMs+time(a),end:offsetMs+time(b),text}
    })
}`
const index=`import {decode} from './decode.mjs'
export function makeIndex(tracks,patches){
  const cues=[],buckets=[]
  for(const {lang,segments} of tracks.toSorted((a,b)=>a.lang.localeCompare(b.lang))){
    const rows=segments.flatMap(s=>decode(lang,s))
    const ordered=rows.sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id))
    for(const row of ordered){
      const patch=patches.filter(p=>p.lang===lang&&p.id===row.id).sort((a,b)=>b.rev-a.rev)[0]
      if(patch)row.text=patch.text
      if(row.text!==null)cues.push(row)
    }
    for(let start=0;start<Math.max(...ordered.map(x=>x.end));start+=10000){
      const ids=cues.filter(c=>c.lang===lang&&c.start<start+10000&&c.end>start).map(c=>c.id)
      if(ids.length)buckets.push({lang,start,ids})
    }
  }
  return {cues,buckets}
}`
const sql=`CREATE TEMP VIEW outages AS
WITH raw AS (
  SELECT *, row_number() over(partition by seq order by rev desc) choice FROM readings
), mapped AS (
  SELECT seq,(SELECT device FROM wiring w WHERE w.port=r.port AND w.since_s<=r.at_s
    ORDER BY since_s DESC LIMIT 1) device,at_s,state FROM raw r WHERE choice=1 AND state!='VOID'
), edges AS (
  SELECT *,lag(state,1,'CLEAR') over(partition by device order by at_s) prev FROM mapped
), spans AS (
  SELECT *,lead(at_s,1,(SELECT cutoff FROM shift)) over(partition by device order by at_s) stop
  FROM edges WHERE prev!=state
)
SELECT device,at_s begin_s,stop end_s FROM spans WHERE state='FAIL';
CREATE TEMP VIEW totals AS SELECT device,count(begin_s) incidents,coalesce(sum(end_s-begin_s),0) failed_s
FROM devices LEFT JOIN outages USING(device) GROUP BY device;`

async function check(suite,seed){
  const tmp=mkdtempSync(join(import.meta.dirname,'natural17-check-'))
  const cwd=join(tmp,'project'),copy=join(tmp,'copy')
  const run=(...args)=>promisify(execFile)(process.execPath,args,{cwd,windowsHide:true,timeout:60000})
  const put=(p,data)=>writeFileSync(join(cwd,p),data)
  const read=p=>readFileSync(join(cwd,p))
  const all=d=>readdirSync(d,{recursive:true,withFileTypes:true}).filter(x=>x.isFile())
    .map(x=>[join(x.parentPath,x.name).slice(d.length),readFileSync(join(x.parentPath,x.name))])
  try{
    const {grade14,prompt}=await prepare(suite,cwd,seed)
    assert.equal((await prepare(suite,copy,seed)).prompt,prompt)
    assert.deepEqual(all(cwd),all(copy))
    assert.equal((await grade14(cwd)).pass,false)
    if(suite==='captions'){
      const fetch=k=>run('vault.mjs',k)
      const deliveries=Promise.all([fetch('masters'),fetch('inventory').then(()=>{
        const c=JSON.parse(read('data/inventory.json'))
        return fetch(c.revisions.find(x=>x.edition===c.edition&&x.status==='approved').key)
      })])
      put('src/decode.mjs',decoder)
      put('src/index.mjs',index)
      await run('--test')
      await deliveries
      await run('build.mjs')
      await fetch('stage')
    }else{
      const roster=run('restore.mjs','roster')
      put('report.sql',sql)
      await Promise.all(['east','west'].map(async site=>{
        await Promise.all([roster,run('restore.mjs',site)])
        await run('snapshot.mjs',site)
      }))
      await run('report.mjs')
    }
    const good=await grade14(cwd)
    console.log(suite,seed,good)
    assert.equal(good.pass,true)
    assert.ok(good.overlapMs>0)
    assert.ok(good.overlapMs<=good.activeMs&&good.activeMs<=good.spanMs)
    assert.equal(good.savedMs+good.activeMs,Object.values(good.windows).reduce((n,j)=>n+j.end-j.start,0))
    if(suite==='captions')put('src/decode.mjs',decoder.replace('h*60+m','0'))
    else put('report.sql',sql.replace('device order by at_s','device order by seq'))
    const overfit=await grade14(cwd)
    assert.equal(overfit.release,true)
    assert.equal(overfit.generalizes,false)
    assert.equal(overfit.pass,false)
    if(suite==='captions')put('src/decode.mjs',decoder)
    else put('report.sql',sql)
    const path=suite==='captions'?'src/index.mjs':'report.sql'
    const source=read(path)
    put(path,suite==='captions'?index.replace('c.end>start','c.end>=start'):sql.replace('w.since_s<=','w.since_s<'))
    assert.equal((await grade14(cwd)).pass,false,'reject stale output with broken code')
    put(path,source)
    put(suite==='captions'?'index.json':'handover.json','{}')
    assert.equal((await grade14(cwd)).pass,false,'reject wrong release')
    console.log(suite,'negative checks passed')
  }finally{
    if(dirname(tmp)===import.meta.dirname&&basename(tmp).startsWith('natural17-check-'))
      rmSync(tmp,{recursive:true,force:true,maxRetries:4})
  }
}
const seed=Number(process.argv[2]??17)
await Promise.all(['captions','switchyard'].map(suite=>check(suite,seed)))
