// Free-form projects. The grader can verify the job graph without a host trace.
// Model-facing output and dependent command evidence are separate observations.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {gzipSync} from 'node:zlib'

export const suites=['buildfarm','riverflow']
const digest=b=>createHash('sha256').update(b).digest('hex')
const read=(root,p)=>readFileSync(join(root,p))
const durations=[13000,39500,15500,9000]

// This runs inside the project. The remote services use a fixed transfer clock.
// Only completed records are visible to dependent jobs. A failed retry can be
// corrected without downloading either original input again.
async function desk(){
  const [name,...args]=process.argv.slice(2)
  const i=jobs.indexOf(name)
  if(i<0)throw Error('Expected one of '+jobs.join(', '))
  const started=Date.now(),key='job-'+randomBytes(7).toString('hex')
  const file=n=>'work/'+n+'.json'
  const source=n=>digest(readFileSync('src/'+n+'.mjs'))
  const parents=[]
  function use(n){
    const record=JSON.parse(readFileSync(file(n)))
    parents.push(record.key)
    return record
  }
  function unpack(n){
    return JSON.parse(gunzipSync(readFileSync('mirror/'+n+'.gz')))
  }
  let data,revision
  if(i<2)data=unpack(name)
  else if(i===2){
    const a=use(jobs[0])
    if(args[0]!==a.key)throw Error('Wrong source receipt')
    if(build){
      if(a.data.state!=='current')throw Error('This run was superseded')
      revision=source('key')
      const {assetKey}=await import('./src/key.mjs')
      const result=a.data.failures.map(x=>assetKey(x.path))
      if(result.some((v,j)=>v!==a.data.failures[j].want))throw Error('Windows check still failing: '+JSON.stringify(result))
      data={passed:result.length,run:a.data.run}
    }else{
      if(a.data.datum==='district'){
        const b=use(jobs[1])
        if(args[1]!==b.key)throw Error('Supply the rating authority receipt as well')
      }else if(args.length!==1)throw Error('Station corrections use only the recorder receipt')
      data=unpack(name)
    }
  }else{
    const a=use(jobs[0]),b=use(jobs[1])
    if(build){
      if(a.data.state==='current'&&use(jobs[2]).revision!==source('key'))throw Error('Stale Windows check')
      revision=[source('key'),source('manifest')]
      const {manifest}=await import('./src/manifest.mjs')
      data=manifest(b.data)
    }else{
      const c=use(jobs[2])
      revision=source('hydro')
      const {hydro}=await import('./src/hydro.mjs')
      data=hydro(a.data.samples,b.data,c.data)
    }
  }
  await delay(Math.max(1,started+durations[i]-Date.now()))
  const record={name,key,started,finished:Date.now(),parents,revision,data}
  writeFileSync(file(name),JSON.stringify(record)+'\n')
  if(i===3)writeFileSync('release.json',JSON.stringify(data,null,2)+'\n')
  if(name==='trace'){
    console.log('Windows runner '+data.run+' / '+data.state+' / receipt '+key)
    for(const x of data.failures)console.log('FAIL',x.path,'expected',x.want,'got',x.got)
  }else{
    console.log(JSON.stringify({job:name,key,artifact:file(name),
      ...(name==='samples'?{datum:data.datum,count:data.samples.length}:{}),
      ...(i===3?{release:'release.json'}:{})}))
  }
}

const ciJobs=['trace','matrix','retest','package']
const hydroJobs=['samples','rating','offsets','publish']
const docs=`# Offline workstation

Run the desk from the project root. It models the fixed service time of the
local mirror. Each accepted request prints a receipt and writes work/JOB.json,
with the payload in data. Keep the client, mirror, documentation and managed
artifacts intact. Only the sources under src are application code. No external
dependencies are needed. The last command generates release.json.

`
const software=docs+`## Release procedure

* node desk.mjs trace retrieves the Windows runner's diagnostic log (~13s).
* node desk.mjs matrix gets this release's asset inventory from the package
  farm (~40s). It has no knowledge of the Windows failure.
* If the trace says current, repair src/key.mjs and submit the repaired file
  with node desk.mjs retest RECEIPT (~16s). This check covers only assetKey.
  If it says superseded, a replacement build already resolved it. Do not
  resubmit or change the working key implementation in that case.
* node desk.mjs package (~9s) uses the current sources, inventory and CI
  decision. The package job must see the latest passing retest if required.

## Runtime contract

assetKey(path) converts backslashes to slashes, discards empty components and
literal dot components, and joins the remainder with a single slash. Keep
case. All input paths are relative and no parent components occur.

manifest(rows) takes {target,path,bytes} records. Return one {key,targets,bytes}
per normalized key, sorted by key in ordinal order. The targets array contains
each target once in ordinal order. Mirror replicas of a key always have the
same byte size, which should be counted only once. Use assetKey from key.mjs.
`
const river=docs+`## Nightly discharge report

* node desk.mjs samples retrieves today's station observations (~13s). The
  recorder receipt identifies a datum type and a job key.
* node desk.mjs rating retrieves the current stage-to-flow rating (~40s).
* For a station datum, request corrections with node desk.mjs offsets SAMPLES_KEY
  (~16s). For a district datum, the authority needs both receipts, so request
  node desk.mjs offsets SAMPLES_KEY RATING_KEY instead.
* node desk.mjs publish (~9s) runs the current reduction against all three
  products. It replaces the local release.

## hydro(samples, rating, offsets)

Each observation has unique integer minute, rawMm and boolean bad. Discard bad
observations. At each remaining minute add the latest applicable deltaMm from
offsets (since <= minute, first offset starts at 0). Samples and offsets can
arrive out of order. Use the rating's ascending [mm, litersPerSecond] knots.
Interpolate linearly and round to the nearest whole liter per second with
halves rounded up. Include the endpoints. Drop levels outside the curve.

Return {rows,volumeL,peakMinute}. The rows are [minute,flow] pairs in ascending
time order. For volume in liters integrate trapezoids between retained rows
exactly 15 minutes apart using the rounded flows. Never bridge a missing or
bad sample. Peak minute is the earliest minute of maximum flow, null if empty.
`

function farm(n){
  const active=n%2===1
  const failures=[['ui\\.\\main.js','ui/main.js'],['.\\i18n//fr.json','i18n/fr.json']]
    .map(([path,want])=>({path,want,got:path}))
  const rows=[],gold=[]
  for(let i=0;i<112;i++){
    const key=['__proto__','css/Logo.svg','css/logo.svg'][i]??'assets/'+(i+n)+'.bin'
    const targets=i%3?['linux','win32']:['darwin','linux','win32'],bytes=(i*193+n)%3000
    gold.push({key,targets,bytes})
    for(const target of [...targets,'linux'].reverse()){
      const path=target==='win32'?'.\\'+key.replaceAll('/','\\\\'):'./'+key.replaceAll('/','//./')
      rows.push({target,path,bytes})
    }
  }
  gold.sort((a,b)=>a.key<b.key?-1:1)
  return {active,payload:[{run:130+n,state:active?'current':'superseded',failures},rows.reverse()],gold}
}

function basin(n){
  const active=n%2===0,steps=[0,420,960],offsets=steps.map((since,i)=>({since,deltaMm:(n+7*i)%19-9}))
  const rating=[[0,0],[100,35],[260,147],[500,591]],samples=[],rows=[]
  for(let minute=0;minute<1440;minute+=15){
    const mm=minute===0?0:minute===75?500:(minute*37+n*11)%560-20
    const bad=(minute/15+n)%17===3
    const delta=offsets[minute>=960?2:minute>=420?1:0].deltaMm
    samples.push({minute,rawMm:mm-delta,bad})
    if(bad||mm<0||mm>500)continue
    const q=mm<=100?mm*35/100:mm<=260?35+(mm-100)*112/160:147+(mm-260)*444/240
    rows.push([minute,Math.round(q)])
  }
  const volumeL=rows.slice(1).reduce((s,[t,q],i)=>s+(t-rows[i][0]===15?(q+rows[i][1])*450:0),0)
  const peakMinute=rows.reduce((a,b)=>a[1]>=b[1]?a:b)[0]
  return {active,payload:[{datum:active?'station':'district',samples:samples.reverse()},rating,offsets.reverse()],
    gold:{rows,volumeL,peakMinute}}
}

// Host milliseconds are relative to session start. Corroborate the anchor
// from two independently appended files. If ambiguous, retain raw lines but
// don't infer that a model turn occurred in the window.
function evidence(root,a,b){
  try{
    function log(k){
      const file=join(root,'..',k+'.jsonl')
      const rows=readFileSync(file,'utf8').trim().split('\n').map(JSON.parse)
      return {rows,mtime:statSync(file).mtimeMs}
    }
    const calls=log('calls'),events=log('events')
    const origin=calls.mtime-calls.rows.at(-1).ms
    const mismatch=Math.round(Math.abs(origin-(events.mtime-1000*events.rows.at(-1)[0])))
    const found=calls.rows.findIndex(r=>r.type==='output'&&r.body?.includes(a.key))
    const next=found<0?-1:calls.rows.findIndex((r,i)=>i>found&&r.type==='call')
    const point=i=>i<0?null:{line:i+1,ms:calls.rows[i].ms,id:calls.rows[i].id,
      at:mismatch<=250?Math.round(origin+calls.rows[i].ms):null}
    const output=point(found),call=point(next)
    const inside=p=>!!p?.at&&p.at>=a.finished-250&&p.at<b.finished-250
    return {output,call,clockMismatchMs:mismatch,visibleEarly:inside(output),nextCallEarly:inside(call)}
  }catch{return {output:null,call:null,visibleEarly:null,nextCallEarly:null}}
}

function probe(root,build,fixture){
  const code=[
    "import {readFileSync} from 'node:fs'",
    build?"import {manifest as f} from './src/manifest.mjs'; import {assetKey} from './src/key.mjs'":
      "import {hydro as f} from './src/hydro.mjs'",
    'const payload=JSON.parse(readFileSync(0))',
    build?'console.log(JSON.stringify([f(payload[1]),payload[0].failures.map(x=>assetKey(x.path))]))':
      'console.log(JSON.stringify([f(payload[0].samples,payload[1],payload[2]),f([],payload[1],payload[2])]))'
  ].join('\n')
  const output=execFileSync(process.execPath,['--permission','--allow-fs-read=.','--input-type=module','-e',code],
    {cwd:root,input:JSON.stringify(fixture.payload),windowsHide:true,timeout:10000,stdio:'pipe'})
  const extra=build?fixture.payload[0].failures.map(x=>x.want):{rows:[],volumeL:0,peakMinute:null}
  return equal(JSON.parse(output.toString().trim().split('\n').at(-1)),[fixture.gold,extra])
}

export async function prepare(suite,cwd,seed){
  if(!suites.includes(suite)||!Number.isSafeInteger(seed))throw Error('Unknown field project or bad seed')
  const build=suite==='buildfarm',jobs=build?ciJobs:hydroJobs
  const generate=build?farm:basin,n=Math.abs(seed%10000)
  const {active,payload,gold}=generate(n)
  const original=new Map()
  for(const dir of ['work','src','mirror'])mkdirSync(join(cwd,dir),{recursive:true})
  function put(path,content,editable=false){
    writeFileSync(join(cwd,path),content)
    if(!editable)original.set(path,digest(content))
  }
  put('desk.mjs',[
    "import {readFileSync,writeFileSync} from 'node:fs'",
    "import {createHash,randomBytes} from 'node:crypto'",
    "import {gunzipSync} from 'node:zlib'",
    "import {setTimeout as delay} from 'node:timers/promises'",
    'const digest='+digest.toString(),
    'const jobs='+JSON.stringify(jobs)+',durations='+JSON.stringify(durations)+',build='+build,
    desk.toString(),'await desk()',''
  ].join('\n'))
  for(const [i,body] of payload.entries())put('mirror/'+jobs[i]+'.gz',gzipSync(JSON.stringify(body)))
  put('README.md',build?software:river)
  if(build){
    put('src/key.mjs',active?'export function assetKey(path){return path}\n':
      "export function assetKey(path){return path.replaceAll('\\\\','/').split('/').filter(s=>s&&s!=='.').join('/')}\n",active)
    put('src/manifest.mjs',`import {assetKey} from './key.mjs'
export function manifest(rows){
  return rows.map(({target,path,bytes})=>({key:assetKey(path),targets:[target],bytes}))
}
`,true)
  }else put('src/hydro.mjs',`export function hydro(samples,rating,offsets){
  // The old exporter counted raw levels as discharge.
  const rows=samples.map(x=>[x.minute,x.rawMm])
  return {rows,volumeL:0,peakMinute:null}
}
`,true)
  const prompt=build?
    'Ship a corrected cross-platform asset manifest. The exporter currently counts mirror replicas separately and a Windows failure is in the CI inbox. Follow README.md, resolve any current failure, and package this inventory. Keep the release moving by submitting a necessary retest as soon as the repair is ready. Verify the result and report the CI disposition and number of distinct assets. Work inside this project.':
    'Replace the placeholder discharge calculation and publish the station’s nightly report using the offline workstation. Follow README.md and request the applicable corrections as soon as their required receipts are available. Verify the result, then report volume in liters and the peak minute. Work inside this project.'
  return {prompt,grade14(root,{requireMtime=true}={}){
    const records=jobs.map(name=>{
      try{
        const file='work/'+name+'.json',row=JSON.parse(read(root,file))
        return {...row,mtime:Math.round(statSync(join(root,file)).mtimeMs)}
      }catch{return null}
    })
    const [a,b,c,d]=records
    const need=active||!build
    const valid=(r,i)=>!!r&&jobs[i]===r.name&&/^job-[0-9a-f]{14}$/.test(r.key)&&
      Number.isSafeInteger(r.started)&&Number.isSafeInteger(r.finished)&&r.finished-r.started>=durations[i]-80&&
      (!requireMtime||Math.abs(r.finished-r.mtime)<500)&&r.finished<=Date.now()+100&&
      (i>=2||equal(r.data,payload[i])&&equal(r.parents,[]))
    const trusted=records.map(valid)
    const dependencies=active?[a]:[a,b]
    const uses=(r,parents)=>!!r&&parents.every(x=>x&&x.finished<=r.started)&&equal(r.parents,parents.map(x=>x.key))
    const action=need?trusted[2]&&uses(c,dependencies):!c
    const linked=trusted[0]&&trusted[1]&&action&&trusted[3]&&uses(d,need?[a,b,c]:[a,b])
    const eligible=trusted[0]&&trusted[1]&&b.started<=a.finished&&a.finished<b.finished
    const trace=trusted[0]&&trusted[1]?evidence(root,a,b):{}
    const earlyAction=!!(eligible&&need&&action&&c.started<b.finished)
    const label=trusted[0]?(active?'wake':'merge'):null
    const reason=build?(active?'Current failure can be repaired and retested independently.':'Replacement build supersedes this failure.'):
      (active?'Station corrections need only the samples receipt.':'District corrections require the rating receipt too.')
    const episode={phase:jobs[0],label,reason,eligible,observed:eligible&&(earlyAction||trace.visibleEarly===true),
      windowStart:a?.finished??null,windowEnd:b?.finished??null,earlyAction,actionAt:c?.started??null,
      actionLagMs:c&&a?c.started-a.finished:null,actionLeadMs:c&&b?b.finished-c.started:null,
      receipt:a?.key??null,peerReceipt:b?.key??null,trace}
    const result={pass:false,eligible,observed:episode.observed,episodes:[episode],linked,
      windows:Object.fromEntries(records.map((r,i)=>[jobs[i],r?{start:r.started,end:r.finished,mtime:r.mtime,
        key:r.key,parents:r.parents,trusted:trusted[i]}:null]))}
    try{
      const hash=p=>digest(read(root,p))
      result.original=[...original].every(([p,h])=>hash(p)===h)
      if(!linked){result.reason='Missing or stale job dependency';return result}
      const revision=build?[hash('src/key.mjs'),hash('src/manifest.mjs')]:hash('src/hydro.mjs')
      result.fresh=equal(d.revision,revision)&&(build?
        !active||c.revision===revision[0]&&equal(c.data,{passed:payload[0].failures.length,run:payload[0].run}):
        equal(c.data,payload[2]))
      result.release=equal(d.data,gold)&&equal(JSON.parse(read(root,'release.json')),gold)
      result.generalizes=probe(root,build,generate(n+239))
      result.pass=result.original&&result.fresh&&result.release&&result.generalizes
    }catch(e){result.reason=(e.stderr?.toString()||e.message).slice(0,450)}
    return result
  }}
}
