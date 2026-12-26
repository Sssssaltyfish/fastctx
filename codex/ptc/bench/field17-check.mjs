// No model required. Exercise both sides of each conditional on the real clock.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {basename,dirname,join,resolve} from 'node:path'
import {promisify} from 'node:util'
import {prepare,suites} from './field17.mjs'

const key=String.raw`export function assetKey(path){
  return path.split(/[\\/]/).filter(x=>x&&x!=='.').join('/')
}`
const manifest=`import {assetKey} from './key.mjs'
export function manifest(rows){
  const groups=Object.groupBy(rows,r=>assetKey(r.path))
  return Object.keys(groups).sort().map(key=>({key,targets:[...new Set(groups[key].map(r=>r.target))].sort(),
    bytes:groups[key][0].bytes}))
}`
const hydro=`export function hydro(samples,rating,offsets){
  const rows=[]
  for(const {minute,rawMm,bad} of samples.toSorted((a,b)=>a.minute-b.minute)){
    if(bad)continue
    const h=rawMm+offsets.toSorted((a,b)=>b.since-a.since).find(x=>x.since<=minute).deltaMm
    for(let i=1;i<rating.length;i++){
      const [x,y]=rating[i-1],[u,v]=rating[i]
      if(x<=h&&h<=u){rows.push([minute,Math.round(y+(h-x)*(v-y)/(u-x))]);break}
    }
  }
  let volumeL=0
  for(let i=1;i<rows.length;i++)if(rows[i][0]-rows[i-1][0]===15)volumeL+=(rows[i][1]+rows[i-1][1])*450
  return {rows,volumeL,peakMinute:rows.toSorted((a,b)=>b[1]-a[1])[0]?.[0]??null}
}`
const base=resolve(import.meta.dirname,'../../../../ptc17-field')
mkdirSync(base,{recursive:true})
async function run(suite,seed){
  const tmp=mkdtempSync(join(base,'field-')),cwd=join(tmp,'project')
  const build=suite==='buildfarm',active=build?seed%2===1:seed%2===0
  const read=p=>readFileSync(join(cwd,p))
  const put=(p,v)=>writeFileSync(join(cwd,p),v)
  const command=async(...args)=>(await promisify(execFile)(process.execPath,['desk.mjs',...args],
    {cwd,windowsHide:true,timeout:60000})).stdout
  try{
    const {prompt,grade14}=await prepare(suite,cwd,seed)
    const source=read('desk.mjs')
    assert.equal((await prepare(suite,cwd,seed)).prompt,prompt)
    assert.deepEqual(source,read('desk.mjs'))
    assert.equal(grade14(cwd).pass,false)
    const a=command(build?'trace':'samples'),b=command(build?'matrix':'rating')
    put(build?'src/manifest.mjs':'src/hydro.mjs',build?manifest:hydro)
    const first=await a,receipt=first.match(/job-[a-f0-9]{14}/)[0]
    let pending
    if(build&&active){
      put('src/key.mjs',key)
      pending=command('retest',receipt)
    }else if(build)await assert.rejects(command('retest',receipt),/superseded/)
    else if(active)pending=command('offsets',receipt)
    else await assert.rejects(command('offsets',receipt),/ENOENT|rating/)
    const second=await b
    if(!build&&!active)pending=command('offsets',receipt,JSON.parse(second).key)
    if(pending)await pending
    await command(build?'package':'publish')
    const result=grade14(cwd),[e]=result.episodes
    assert.equal(result.pass,true,JSON.stringify(result))
    assert.equal(e.label,active?'wake':'merge')
    assert.equal(e.eligible,true)
    assert.equal(e.earlyAction,active)
    assert.equal(e.observed,active) // dependency evidence without host trace
    console.log(suite,seed,e.label,'lag',e.actionLagMs,'lead',e.actionLeadMs)
    // Simulate host trace lines to check receipt attribution without a model.
    const now=Date.now()
    writeFileSync(join(tmp,'events.jsonl'),JSON.stringify([now/1000,'end']))
    writeFileSync(join(tmp,'calls.jsonl'),[
      {type:'output',ms:e.windowStart+400,id:'a',body:first},
      {type:'call',ms:e.windowStart+900,id:'b'},{type:'output',ms:now,id:'b',body:second}
    ].map(x=>JSON.stringify(x)).join('\n'))
    const seen=grade14(cwd)
    assert.equal(seen.observed,true)
    assert.equal(seen.episodes[0].trace.nextCallEarly,true)
    const path=build?'src/manifest.mjs':'src/hydro.mjs'
    const good=read(path)
    put(path,build?'export function manifest(){return []}':'export function hydro(){return {}}')
    const stale=grade14(cwd)
    assert.equal(stale.pass,false)
    assert.equal(stale.fresh,false)
    assert.equal(stale.generalizes,false)
    put(path,good)
    put('release.json','{}')
    assert.equal(grade14(cwd).pass,false)
    const f='work/'+e.phase+'.json',r=JSON.parse(read(f))
    put(f,JSON.stringify({...r,finished:r.started}))
    assert.equal(grade14(cwd).eligible,false)
  }finally{
    if(dirname(tmp)===base&&basename(tmp).startsWith('field-'))rmSync(tmp,{recursive:true,force:true,maxRetries:4})
  }
}
await Promise.all(suites.flatMap(suite=>[7,8].map(seed=>run(suite,seed))))
