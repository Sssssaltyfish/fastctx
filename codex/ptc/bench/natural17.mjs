// Two offline projects. Model-facing code ends up in the workspace, while
// reference rows, alternate inputs and grading stay in the harness.
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual as equal} from 'node:util'
import {gzipSync} from 'node:zlib'

const digest=data=>createHash('sha256').update(data).digest('hex')
const get=(dir,path)=>readFileSync(join(dir,path))
const json=(dir,path)=>JSON.parse(get(dir,path))
const encode=value=>Buffer.from(JSON.stringify(value)+'\n')
const compare=(a,b)=>a<b?-1:a>b?1:0

// Use a replay clock for the latency of a single offline service request.
// Each job actually reads its parents, transforms data and commits an artifact.
const offline=String.raw`import {createHash,randomUUID} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {dirname} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {gunzipSync} from 'node:zlib'
const hash=b=>createHash('sha256').update(b).digest('hex')
export async function job(name,ms,inputs,path,transform){
  const start=Date.now(), buffers=inputs.map(file=>readFileSync(file))
  console.log(name,'accepted, estimated service time',ms/1000,'seconds')
  const bytes=transform(...buffers)
  const request=randomUUID(),tmp=path+'.'+request
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(tmp,bytes)
  await delay(Math.max(1,ms-(Date.now()-start)))
  renameSync(tmp,path)
  const log={name,start,end:Date.now(),inputs:buffers.map(hash),output:hash(bytes)}
  mkdirSync('logs',{recursive:true})
  writeFileSync('logs/'+request+'.json',JSON.stringify(log))
  console.log(name,'ready:',path,bytes.length,'bytes')
}
export function restore(name,ms,path,parents=[]){
  return job(name,ms,['tapes/'+name+'.gz',...parents],path,b=>gunzipSync(b))
}
`

function timings(root,jobs,result){
  const logs=readdirSync(join(root,'logs')).filter(x=>x.endsWith('.json')).map(x=>json(root,'logs/'+x))
  const windows={},lagMs={},missing=[]
  Object.assign(result,{windows,lagMs,jobCount:logs.length})
  for(const [name,{inputs,path,ms,parents=[]}] of Object.entries(jobs)){
    if(!logs.some(x=>x.name===name)||parents.some(p=>!windows[p])){
      missing.push(name)
      continue
    }
    const expected=inputs.map(file=>digest(get(root,file))),output=digest(get(root,path))
    const ready=Math.max(0,...parents.map(p=>windows[p].end))
    const matches=logs.filter(x=>x.name===name&&x.output===output&&equal(x.inputs,expected)&&
      Number.isSafeInteger(x.start)&&Number.isSafeInteger(x.end)&&x.start>=ready-50&&
      x.end<=Date.now()+50&&x.end-x.start>=ms-100).sort((a,b)=>a.end-b.end)
    if(!matches.length){
      missing.push(name)
      continue
    }
    const {start,end}=matches[0]
    windows[name]={start,end}
    if(ready)lagMs[name]=start-ready
  }
  const edges=Object.values(windows).flatMap(s=>[[s.start,1],[s.end,-1]]).sort((a,b)=>a[0]-b[0])
  let last=0,running=0,overlapMs=0,activeMs=0,savedMs=0
  for(const [time,change] of edges){
    if(running>0)activeMs+=time-last
    if(running>1){
      overlapMs+=time-last
      savedMs+=(time-last)*(running-1)
    }
    running+=change
    last=time
  }
  Object.assign(result,{spanMs:edges.length?last-edges[0][0]:0,activeMs,overlapMs,savedMs})
  if(missing.length)throw Error('Missing or stale jobs: '+missing.join(', '))
}

// No temporary answer files in the workspace. Exercise submitted code again on
// unseen input in a bounded child, comparing its output in the parent.
function evaluate(root,script,value){
  const stdout=execFileSync(process.execPath,['--permission','--allow-fs-read=.',
    '--input-type=module','-e',script],{cwd:root,input:encode(value),timeout:12000,
      maxBuffer:16*1024*1024,windowsHide:true,stdio:'pipe'})
  return JSON.parse(stdout.toString().trim().split('\n').at(-1))
}

function captionInput(seed,count){
  const tracks=[],cues=[],patches=[]
  const timestamp=ms=>new Date(ms).toISOString().slice(11,23)
  for(const [k,lang] of ['fr','en','es'].entries()){
    const segments=[]
    for(let s=0;s<count;s++){
      const nl=(s+k)%2?'\n':'\r\n'
      const offsetMs=3600000+s*37000+k*300+(seed%20)*50
      const lines=['WEBVTT','','NOTE transfer '+s,'operator memo','','']
      const rows=[]
      for(let i=0;i<8;i++){
        const n=s*8+i,id='q'+(n+1)
        const local=i===6?25000:i===7?25000:i*4550+(n*37+seed)%300
        const start=offsetMs+local
        const end=i===2?Math.ceil((start+1000)/10000)*10000:start+(i===7?22500:3400+n%5*350)
        const phrase=['Météo','café','Sábado','cello','Québec'][(seed+n+k)%5]
        const plain=phrase+' & '+lang+' <i> '+n+' &lt;'
        lines.push(id,timestamp(local)+' --> '+timestamp(end-offsetMs)+' align:start',
          '  <i>'+phrase+'</i>   &amp;\t'+lang,'&lt;i&gt;  <b>'+n+'</b>  &amp;lt; ','')
        const row={lang,id,start,end,text:plain}
        rows.push(row)
        if((n+k)%11===2){
          patches.push({lang,id,rev:4,text:null},{lang,id,rev:1,text:'obsolete'})
        }else if((n+k)%7===1){
          const text='Edited '+phrase+' '+n+' <final>'
          patches.push({lang,id,rev:2,text:null},{lang,id,rev:7,text},{lang,id,rev:3,text:'draft'})
          cues.push({...row,text})
        }else cues.push(row)
      }
      segments.unshift({offsetMs,vtt:(s%2?'':'\uFEFF')+lines.join(nl),rows})
    }
    tracks.push({lang,segments})
  }
  const {rows:sample,...segment}=tracks[1].segments.at(-1)
  for(const track of tracks)for(const part of track.segments)delete part.rows
  cues.sort((a,b)=>compare(a.lang,b.lang)||a.start-b.start||compare(a.id,b.id))
  const buckets=[]
  for(const lang of ['en','es','fr']){
    const byTime=new Map()
    for(const row of cues.filter(x=>x.lang===lang)){
      for(let t=row.start-row.start%10000;t<row.end;t+=10000){
        if(!byTime.has(t))byTime.set(t,[])
        byTime.get(t).push(row.id)
      }
    }
    for(const [start,ids] of byTime)buckets.push({lang,start,ids})
  }
  return {tracks,patches,sample,segment,result:{cues,buckets}}
}

const captionGuide=`# Rerunning a search release

Our tape emulator has a fixed transfer time per request. From the project root:

* node vault.mjs masters restores data/tracks.json (~35s).
* node vault.mjs inventory restores data/inventory.json (~12s). The release
  manager wants the **approved** revision for the edition in this inventory.
  Give that tape key to node vault.mjs KEY to recover data/patches.json (~17s).
* node --test runs the legacy smoke test. node build.mjs runs locally with
  restored tracks and patches. It replaces index.json.
* node vault.mjs stage uploads index.json to the local review queue (~14s)
  and produces review/index.json.gz. Re-stage after changing the index.

The tapes, replay clients, build entry point, logs and generated files are managed
by these commands. Implement the synchronous exports in src. No external packages.

## decode(lang, segment) => cue array, in file order

A segment has offsetMs and vtt. The house WebVTT subset is UTF-8 with optional
BOM, LF or CRLF, a WEBVTT header and blank-line separated blocks. Ignore NOTE
blocks including continuation lines. Every other block is a unique track-local
id on a line, HH:MM:SS.mmm --> HH:MM:SS.mmm with optional trailing settings,
then one or more lines of text. Add offsetMs to both local times. Strip literal
opening/closing b and i tags, decode &amp; &lt; &gt; once, collapse whitespace
including line breaks into single ASCII spaces and trim. Return each cue as
{lang,id,start,end,text} using integer milliseconds.

## makeIndex(tracks, patches) => {cues,buckets}

Each track is {lang,segments}. Segments may be out of order and cues may overlap.
For each (lang,id) the greatest numeric rev in patches wins, regardless of list
order. It replaces the text verbatim, or deletes the cue if text is null.
Revision numbers for a given cue are unique. Unpatched cues stay unchanged.
Sort surviving cues by lang, start, id (strings in ascending ordinal order).
Bucket starts are multiples of 10000 ms on the absolute clock. A cue appears in
every bucket it intersects for positive time. Intervals are half-open [start,end).
Return only nonempty {lang,start,ids} buckets sorted by lang then numeric start,
with ids in the same order as cues. All output objects use exactly these keys.
`

function captions(seed,put,tape,jobs){
  const data=captionInput(seed,27),edition='autumn-'+seed
  const key='fix-'+(seed*37+2017)
  const catalog={edition,revisions:[
    {edition,status:'superseded',key:'fix-'+(seed*37+1860)},
    {edition,status:'approved',key},
    {edition:edition+'-preview',status:'approved',key:'preview'},
    {edition,status:'draft',key:'fix-'+(seed*37+2118)}]}
  put('README.md',captionGuide)
  put('src/decode.mjs',String.raw`// Old sidecar reader, written for single-line subtitles starting at zero.
const clock=s=>Number(s.split(':').at(-1))*1000
export function decode(lang,{vtt}){
  return vtt.trim().split('\n\n').slice(1).map(block=>{
    const [id,line,text]=block.split('\n')
    const [start,end]=line.split(' --> ').map(clock)
    return {lang,id,start,end,text}
  })
}
`,false)
  put('src/index.mjs',`import {decode} from './decode.mjs'
export function makeIndex(tracks,patches){
  const cues=tracks.flatMap(t=>t.segments.flatMap(s=>decode(t.lang,s)))
  const buckets=cues.map(c=>({lang:c.lang,start:Math.floor(c.start/10000)*10000,ids:[c.id]}))
  return {cues,buckets}
}
`,false)
  put('test/legacy.test.mjs',String.raw`import assert from 'node:assert/strict'
import {makeIndex} from '../src/index.mjs'
const segment={offsetMs:0,vtt:'WEBVTT\n\na\n00:00:01.000 --> 00:00:03.000\nHi'}
assert.deepEqual(makeIndex([{lang:'fr',segments:[segment]}],[]),{
  cues:[{lang:'fr',id:'a',start:1000,end:3000,text:'Hi'}],
  buckets:[{lang:'fr',start:0,ids:['a']}]
})
`)
  put('build.mjs',`import {readFileSync,writeFileSync} from 'node:fs'
import {makeIndex} from './src/index.mjs'
const load=k=>JSON.parse(readFileSync('data/'+k+'.json'))
const result=makeIndex(load('tracks'),load('patches'))
writeFileSync('index.json',JSON.stringify(result)+'\\n')
console.log('cues',result.cues.length,'buckets',result.buckets.length)
`)
  put('vault.mjs',`import {readFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {job,restore} from './offline.mjs'
const name=process.argv[2]
if(name==='masters')await restore(name,35000,'data/tracks.json')
else if(name==='inventory')await restore(name,12000,'data/inventory.json')
else if(name==='stage')await job(name,14000,['index.json'],'review/index.json.gz',b=>gzipSync(b))
else{
  const file='data/inventory.json',catalog=JSON.parse(readFileSync(file))
  if(!catalog.revisions.some(r=>r.key===name&&r.edition===catalog.edition&&r.status==='approved'))
    throw Error('Key not approved for this edition')
  await restore(name,17000,'data/patches.json',[file])
}
`)
  tape('masters',35000,'data/tracks.json',data.tracks)
  tape('inventory',12000,'data/inventory.json',catalog)
  tape(key,17000,'data/patches.json',data.patches,['inventory'])
  jobs.stage={inputs:['index.json'],path:'review/index.json.gz',ms:14000,parents:['masters',key]}
  return {
    prompt:'Our caption search release loses subtitles at seek boundaries and sometimes shows deleted translations. Repair the importer in src for the full house format in README.md, restore this edition from the local vault and stage a fresh index for review. Run the legacy check and verify the release. Report cue and bucket counts and what you fixed. Work only inside this project and leave the supplied tools, tests, documentation, tapes and their managed artifacts intact.',
    verify(root){
      const release=equal(json(root,'index.json'),data.result)&&
        get(root,jobs.stage.path).equals(gzipSync(get(root,'index.json')))
      const hidden=captionInput(seed+267,4)
      const {tracks,patches,segment}=hidden
      const long={offsetMs:21,vtt:'WEBVTT\n\nlate\n01:02:03.040 --> 01:03:00.002\n<i>Late</i>'}
      const answer=evaluate(root,`import {readFileSync} from 'node:fs'
import {decode} from './src/decode.mjs'
import {makeIndex} from './src/index.mjs'
import './test/legacy.test.mjs'
const {tracks,patches,segment,long}=JSON.parse(readFileSync(0))
console.log(JSON.stringify([decode('en',segment),makeIndex(tracks,patches),decode('es',long)]))`,{tracks,patches,segment,long})
      const generalizes=equal(answer,[hidden.sample,hidden.result,
        [{lang:'es',id:'late',start:3723061,end:3780023,text:'Late'}]])
      return {pass:release&&generalizes,release,generalizes,cues:data.result.cues.length,buckets:data.result.buckets.length}
    }
  }
}

// Generate events from known device histories, then encode them as shuffled
// port observations. This oracle does not implement the participant's SQL.
function yardInput(seed,site,size){
  const offset=site==='east'?0:91
  const cutoff=28800+seed%300
  const devices=Array.from({length:size},(_,i)=>site[0].toUpperCase()+'-'+(100+i))
  const wiring=[],events=[],outages=[],totals=[]
  const port=(i,version)=>1+(i+version*(1+seed%3))%size
  let serial=0
  for(const [i,device] of devices.entries()){
    for(const [v,since] of [0,8400,18000].entries())wiring.push([port(i,v),since,device])
    let begin=null,count=0,seconds=0
    function close(t){
      if(begin===null)return
      outages.push({device,begin_s:begin,end_s:t})
      seconds+=t-begin
      count++
      begin=null
    }
    for(let j=0;j<48&&i!==size-1;j++){
      const k=seed+offset+7*i+j*13,seq=++serial
      const t=j===14||j===30?600*j:600*j+k%540
      const p=port(i,t>=18000?2:t>=8400?1:0)
      const fail=(k%19)<8||j===14||j===30
      if(j%5===0)events.push([seq,1,t,p,fail?'CLEAR':'FAIL'])
      if(j%9===3){
        events.push([seq,2,t,p,'FAIL'],[seq,11,t,p,'VOID'])
        continue
      }
      events.push([seq,j%5===0?10:1,t,p,fail?'FAIL':'CLEAR'])
      if(fail)begin??=t
      else close(t)
    }
    close(cutoff)
    totals.push({device,incidents:count,failed_s:seconds})
  }
  let state=(seed+offset)>>>0
  for(let i=events.length-1;i>0;i--){
    state=(Math.imul(state,1664525)+1013904223)>>>0
    const j=state%(i+1)
    ;[events[i],events[j]]=[events[j],events[i]]
  }
  return {roster:{cutoff,devices,wiring},events,result:{outages,totals}}
}

// Included verbatim in the local restore client. It knows only the source schema.
function snapshot(roster,events){
  const db=new DatabaseSync(':memory:')
  try{
    db.exec(`CREATE TABLE shift(cutoff INTEGER NOT NULL);
CREATE TABLE devices(device TEXT PRIMARY KEY);
CREATE TABLE wiring(port INTEGER,since_s INTEGER,device TEXT,PRIMARY KEY(port,since_s));
CREATE TABLE readings(seq INTEGER,rev INTEGER,at_s INTEGER,port INTEGER,state TEXT,PRIMARY KEY(seq,rev));`)
    db.exec('BEGIN')
    db.prepare('INSERT INTO shift VALUES(?)').run(roster.cutoff)
    const dev=db.prepare('INSERT INTO devices VALUES(?)')
    for(const id of roster.devices)dev.run(id)
    const wire=db.prepare('INSERT INTO wiring VALUES(?,?,?)')
    for(const row of roster.wiring)wire.run(...row)
    const event=db.prepare('INSERT INTO readings VALUES(?,?,?,?,?)')
    for(const row of events)event.run(...row)
    db.exec('COMMIT')
    return Buffer.from(db.serialize())
  }finally{db.close()}
}

const yardGuide=`# Shift handover

The relay mirror replays a local recording of each service request. Run from
the project root. No npm packages or network services are needed.

    node restore.mjs roster     wiring histories for both stations (~12s)
    node restore.mjs east       east recorder journal (~21s)
    node restore.mjs west       west recorder journal (~34s)
    node snapshot.mjs east      assemble east.db from roster + east (~16s)
    node snapshot.mjs west      assemble west.db from roster + west (~19s)
    node report.mjs             run report.sql on both databases, write handover.json

The first three commands write JSON into spool/. Snapshot assembly uses that
station's files and the roster. Source tables are defined in snapshot.mjs.
The operator can rerun the report locally against existing snapshots.
Keep tools, logs and all source and generated data managed by these commands.

## Recording rules

Times are integer seconds after shift start. Each database covers one station.
For each readings.seq, use only the greatest numeric rev. A winning VOID retracts
the entire observation. Map the winning port at the event time to the device in
wiring whose since_s is greatest among rows for that port with since_s <= at_s.
The mapping always exists. A wiring change alone does not reset a device.

Start every device CLEAR. Process observations in time order, independent of
journal order or seq. Valid event times for each device are distinct and in
[0,shift.cutoff). FAIL opens an outage. CLEAR closes it. Repeated states have no
effect. An open outage at shift end closes at shift.cutoff. Keep devices without
any observations or failures in the totals. Use half-open intervals.

## SQL interface

report.sql must create these TEMP VIEWs against a read-only database:

    outages(device, begin_s, end_s)    one row per maximal outage
    totals(device, incidents, failed_s) one row per device, with count of
                                        outages and total failed seconds

The launcher handles sorting. It prints the per-station handover figures.
`
const fetchViews=`function report(db,sql){
  db.exec(sql)
  return {outages:db.prepare('SELECT * FROM outages ORDER BY device,begin_s').all(),
    totals:db.prepare('SELECT * FROM totals ORDER BY device').all()}
}`

function switchyard(seed,put,tape,jobs){
  const sites=['east','west']
  const data=Object.fromEntries(sites.map(site=>[site,yardInput(seed,site,42)]))
  put('README.md',yardGuide)
  put('restore.mjs',`import {restore} from './offline.mjs'
const name=process.argv[2],ms={roster:12000,east:21000,west:34000}[name]
if(!Number.isInteger(ms))throw Error('Expected roster, east or west')
await restore(name,ms,'spool/'+name+'.json')
`)
  put('snapshot.mjs',`import {DatabaseSync} from 'node:sqlite'
import {job} from './offline.mjs'
${snapshot.toString()}
const site=process.argv[2]
if(!['east','west'].includes(site))throw Error('Expected east or west')
await job('snapshot-'+site,site==='east'?16000:19000,
  ['spool/roster.json','spool/'+site+'.json'],site+'.db',
  (roster,events)=>snapshot(JSON.parse(roster)[site],JSON.parse(events)))
`)
  put('report.mjs',`import {DatabaseSync} from 'node:sqlite'
import {readFileSync,writeFileSync} from 'node:fs'
${fetchViews}
const handover={}
for(const site of ['east','west']){
  const db=new DatabaseSync(site+'.db',{readOnly:true})
  try{
    const result=report(db,readFileSync('report.sql','utf8'))
    handover[site]=result
    console.log(site,result.outages.length,'incidents',result.totals.reduce((s,x)=>s+x.failed_s,0),'failed seconds')
  }finally{db.close()}
}
writeFileSync('handover.json',JSON.stringify(handover)+'\\n')
`)
  put('report.sql','-- Shift report for a single station. See README.md.\n',false)
  tape('roster',12000,'spool/roster.json',{east:data.east.roster,west:data.west.roster})
  for(const site of sites){
    tape(site,site==='east'?21000:34000,'spool/'+site+'.json',data[site].events)
    jobs['snapshot-'+site]={inputs:['spool/roster.json','spool/'+site+'.json'],path:site+'.db',
      ms:site==='east'?16000:19000,parents:['roster',site]}
  }
  return {
    prompt:'The shift handover must account for corrected relay messages and ports that changed devices during the shift. Recover both station databases from the offline mirror, implement the two views in report.sql per README.md and produce handover.json with the supplied launcher. Verify the result and give incident counts and failed seconds for each station. Work only in this project. Leave supplied clients, documentation, recordings and their managed artifacts intact.',
    verify(root){
      const alternate=yardInput(seed+131,'west',13)
      // Recorder sequence numbers need not follow event time.
      for(const row of alternate.events)row[0]=10000-row[0]
      const cases=[data.east,data.west,alternate]
      const dbs=cases.map(c=>snapshot(c.roster,c.events))
      const intact=sites.every((s,i)=>get(root,s+'.db').equals(dbs[i]))
      const release=equal(json(root,'handover.json'),{east:data.east.result,west:data.west.result})
      const answer=evaluate(root,`import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
${fetchViews}
const sql=readFileSync('report.sql','utf8')
const out=JSON.parse(readFileSync(0)).map(encoded=>{
  const db=new DatabaseSync(':memory:')
  db.deserialize(Buffer.from(encoded,'base64'))
  const rows=report(db,sql)
  if(db.prepare("SELECT count(*) AS n FROM sqlite_temp_master WHERE type='view' AND lower(name) IN ('outages','totals')").get().n!==2)throw Error('Missing TEMP VIEWs')
  db.close()
  return rows
})
console.log(JSON.stringify(out))`,dbs.map(b=>b.toString('base64')))
      const generalizes=equal(answer,cases.map(c=>c.result))
      return {pass:intact&&release&&generalizes,intact,release,generalizes,incidents:cases.slice(0,2).map(c=>c.result.outages.length)}
    }
  }
}

export async function prepare(suite,cwd,seed){
  if(!Number.isSafeInteger(seed))throw Error('Expected integer seed')
  const build={captions,switchyard}[suite]
  if(!build)throw Error('Unknown natural suite '+suite)
  const sources=new Map(),jobs={}
  function put(path,bytes,immutable=true){
    mkdirSync(join(cwd,dirname(path)),{recursive:true})
    writeFileSync(join(cwd,path),bytes)
    if(immutable)sources.set(path,digest(bytes))
  }
  function tape(name,ms,path,contents,parents=[]){
    const file='tapes/'+name+'.gz',data=encode(contents)
    put(file,gzipSync(data))
    sources.set(path,digest(data))
    jobs[name]={ms,path,parents,inputs:[file,...parents.map(p=>jobs[p].path)]}
  }
  put('offline.mjs',offline)
  const {prompt,verify}=build(seed>>>0,put,tape,jobs)
  return {prompt,grade14:async root=>{
    const timing={}
    try{
      timings(root,jobs,timing)
      for(const [path,hash] of sources)if(digest(get(root,path))!==hash)throw Error('Changed source: '+path)
      return {...timing,...verify(root)}
    }catch(err){
      const reason=err.stderr?.toString().trim().slice(0,600)||err.message.split('\n')[0].slice(0,300)
      return {...timing,pass:false,reason}
    }
  }}
}
