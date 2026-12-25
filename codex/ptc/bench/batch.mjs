import {spawn} from 'node:child_process'
import {openSync,closeSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

const [label,...jobs]=process.argv.slice(2)
assert.match(label,/^[a-z0-9-]+$/)
assert.ok(jobs.length && jobs.every(j=>/^(ledger|routes|trace)-(none|old|core|text|full)$/.test(j)))
const path=fileURLToPath(new URL('session.mjs',import.meta.url))
const file=job=>'ptc3-'+label+'-'+job+'.log'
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
await Promise.all(Array.from({length:Math.min(jobs.length,2)},async()=>{
  while(jobs.length && !process.exitCode)await run(jobs.shift())
}))
