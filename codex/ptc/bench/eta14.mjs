// node repo/codex/ptc/bench/eta14.mjs [--archive] [--go]
// Run from the study root. Neither mode executes commands taken from traces.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {commandKey,Estimates} from '../eta.mjs'

const key=commandKey('go test ./pkg')
const history=[10500,12100,11800,11400,13000].map(ms=>({key,ms}))
const model=new Estimates(history)
assert.equal(model.estimate(key,5000),'~0–10s left')
assert.equal(model.estimate(key,12000),null) // only two survivors
assert.equal(model.estimate(key,30000),null)
const longer=new Estimates(history.map(()=>({key,ms:50000})))
assert.equal(longer.estimate(key,10000),'~35–45s left')
assert.equal(longer.estimate(key,30000),'~15–25s left')
assert.equal(new Estimates().estimate(key,5000),null)
assert.equal(new Estimates(history.slice(1)).estimate(key,5000),null)
assert.equal(model.estimate(commandKey('go test -race ./pkg'),5000),null)
assert.equal(model.estimate(commandKey('go test ./pkg','other'),5000),null)
assert.notEqual(commandKey('echo "a  b"'),commandKey('echo "a b"'))
assert.equal(commandKey(' '),null)
model.observe(key,36000)
assert.equal(model.estimate(key,5000),null)
for(const sample of history.concat(history))model.observe(key,sample.ms)
assert.ok(model.estimate(key,5000))
model.observe(key,null)
assert.equal(model.estimate(key,5000),null)
console.log('ETA checks passed')

// Each command gets one decision at 5 s if still active. Count forecasts
// followed by failures separately, never remove these rows in advance.
function evaluate(runs,estimates) {
  const result={runs:runs.length,active:0,issued:0,failedAfterHint:0,covered:0}
  for(const {key,ms,ok} of runs){
    if(ms<=5000)continue
    result.active++
    const hint=estimates.estimate(key,5000)
    if(!hint)continue
    result.issued++
    if(!ok){result.failedAfterHint++;continue}
    const [,lo,hi]=hint.match(/^~(\d+)–(\d+)s left$/)
    if(lo*1000<=ms-5000&&ms-5000<=hi*1000)result.covered++
  }
  return result
}

if(process.argv.includes('--archive')){
  // PTC13's numeric and quoted string fields are JSON scalars. Reconstruct
  // the event indices exactly as stats13 does, including non-shell spans.
  const lines=path=>readFileSync(path,'utf8').trim().split(/\r?\n/)
  const starts=new Map(),groups=new Map()
  const runs=lines('ptc13-commands.csv').slice(1).map(row=>{
    const [study,suite,,dir,event,start,end,seconds,status]=JSON.parse('['+row+']')
    assert.match(dir,/^trial1[12]-\w{6}$/)
    if(!starts.has(dir))starts.set(dir,lines(dir+'/events.jsonl').map(JSON.parse).filter(e=>
      e[1]==='item/started'&&(e[2]==='commandExecution'||
        (e[2]==='mcpToolCall'&&e[3]==='fastctx'&&['run','replace'].includes(e[4])))))
    const e=starts.get(dir)[event]
    assert.equal(e[2],'commandExecution')
    assert.equal(+e[0],start)
    assert.match(e[7],/\bgo\s+test\b/)
    const ms=Math.round(seconds*1000)
    assert.equal(ms,Math.round((end-start)*1000))
    const run={study,key:commandKey(e[7],suite),ms,ok:status==='completed'}
    if(!groups.has(dir))groups.set(dir,[])
    groups.get(dir).push(run)
    return run
  })
  // Upper bound before applying failure resets or accounting for overlaps.
  const most=Math.max(...[...groups.values()].map(rows=>rows.filter(r=>r.ok).length))
  console.log('Independent sessions',{sessions:groups.size,runs:runs.length,
    active:runs.filter(x=>x.ms>5000).length,maxSuccessesPerSession:most})
  // Optimistic transfer across workspaces: import successful durations from
  // study 11 only, keyed by suite and full command. Freeze before study 12.
  const fit=runs.filter(x=>x.study===11&&x.ok),test=runs.filter(x=>x.study===12)
  const support=test.filter(x=>x.ms>5000).map(x=>fit.filter(y=>x.key===y.key).map(y=>y.ms).slice(-8))
  const enough=support.filter(a=>a.length>=5)
  console.log('11 → 12',{trainSuccesses:fit.length,activeSeen:support.filter(a=>a.length).length,
    activeWithFive:enough.length,unstable:enough.filter(a=>Math.max(...a)>1.75*Math.min(...a)).length,
    ...evaluate(test,new Estimates(fit))})
}

if(process.argv.includes('--go')){
  // Standard library only. Warm compilation once, then time whole processes
  // (including startup), not the test runner's own reported duration.
  const cwd=resolve('ptc14-eta')
  mkdirSync(cwd,{recursive:true})
  const env={...process.env,GOTMPDIR:cwd,GOCACHE:resolve(cwd,'gocache'),GOPROXY:'off',GOTOOLCHAIN:'local'}
  const args=['test','-count=2','encoding/json']
  const key=commandKey(['go',...args].join(' '),cwd)
  const run=()=>{
    const t=performance.now()
    const p=spawnSync('go',args,{cwd,env,windowsHide:true,encoding:'utf8',timeout:180000})
    const ms=Math.round(performance.now()-t)
    if(p.error)throw p.error
    if(p.status!==0)console.error(p.stderr,p.stdout)
    return {key,ms,ok:p.status===0}
  }
  assert.ok(run().ok,'Go warmup failed')
  const fit=Array.from({length:5},run)
  const estimates=new Estimates(fit.map(({key,ms,ok})=>({key,ms:ok?ms:null})))
  console.log('Go fit',fit.map(x=>x.ms),'at 5s',estimates.estimate(key,5000))
  const test=Array.from({length:5},run)
  console.log('Go held out',test.map(x=>x.ms),evaluate(test,estimates))
  assert.ok([...fit,...test].every(x=>x.ok),'Go calibration has failed runs')
}
