import {spawn} from 'node:child_process'
import {openSync,closeSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

const [label,...jobs]=process.argv.slice(2)
assert.match(label,/^[a-z0-9-]+$/)
const pro=process.env.PTC_STUDY==='11'
const allowed=pro?/^(cache|singleton|criteria)-(none|pre|lean|tree|search|deferred|complete)$/:/^(ledger|routes|trace|audit|large|search|parcel|clearing|cohort)-(none|pre|old|core|text|full|rules|write|edit|jq|rg|upstream|neutral|short|bash|named|compact|fastshell|batchread|overview|run|shell|io|complete)$/
const twelve=process.env.PTC_STUDY==='12'
const fourteen=process.env.PTC_STUDY==='14'
const arms14=/^(scheme|sqlglot|flows|wake|overlap)-(none|pre|lean|collect|progress|eta|parallel)$/
const arms15=/^(signal|relay|inproc|join|idle|near|scheme|sqlglot)-(none|pre|lean|collect|bg|adaptive)$/
const study17=process.env.PTC_STUDY==='17'
if(study17){
  const {suites,arms}=await import('./study17.mjs')
  assert.match(label,/^[a-z0-9]+$/)
  assert.ok(jobs.length&&new Set(jobs).size===jobs.length&&jobs.every(j=>{
    const [suite,arm,...rest]=j.split('-')
    return !rest.length&&suites.includes(suite)&&arms.includes(arm)
  }))
}else assert.ok(jobs.length && jobs.every(j=>(process.env.PTC_STUDY==='15'?arms15:fourteen?arms14:twelve?/^(cache|singleton|criteria|parcel|cohort|clearing)-(none|pre|io|lean|hits|deferred)$/:allowed).test(j)))
const path=fileURLToPath(new URL('session.mjs',import.meta.url))
const file=job=>'ptc'+(['4','5','6','7','8','9','10','11','12','14','15','17'].includes(process.env.PTC_STUDY)?process.env.PTC_STUDY:'3')+'-'+label+'-'+job+'.log'
async function run(job){
  const [suite,variant]=job.split('-')
  const fd=openSync(file(job),'wx')
  try {
    const p=spawn(process.execPath,[path,'--suite='+suite,'--case='+variant,'--live'],{windowsHide:true,stdio:['ignore',fd,fd]})
    const code=await new Promise((resolve,reject)=>{p.once('error',reject);p.once('exit',resolve)})
    console.log(job,code)
    if(code!==0)process.exitCode=1
  }finally{closeSync(fd)}
}
const width=study17?Number(process.env.PTC_JOBS??2):process.env.PTC_JOBS==='3'?3:2
assert.ok(Number.isSafeInteger(width)&&width>=1&&width<=4)
await Promise.all(Array.from({length:Math.min(jobs.length,width)},async()=>{
  while(jobs.length && !process.exitCode)await run(jobs.shift())
}))
