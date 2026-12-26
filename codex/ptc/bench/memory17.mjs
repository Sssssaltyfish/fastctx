// Within a seed pair, only the handoff in open / close1 / close2 changes.
// Neither live feed receives the state.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
export const suites=['cutover','newsroom','lockfile','conservation']

const quick=10200,slow=20700
const domains={
  cutover:{
    goal:'Oversee three regions during a service cutover and record the impact of each reported failure.',
    rule:'Issue a containment order only if the failed revision matches the live revision from the handoff for this region. Never contain a retired revision. Classify the reported failure as major if lost exceeds tolerance, minor otherwise, even for an old revision.',
    feeds:['east','central','west'].map((region,i)=>[
      {region,failedRevision:41+3*i,lost:[4,2,6][i]}, {tolerance:[2,2,3][i]}
    ]),
    state({region,failedRevision},bit){
      const liveRevision=failedRevision+Number(bit)
      return {region,liveRevision,summary:'Traffic in '+region+' is on revision '+liveRevision+'.'}
    }
  },
  newsroom:{
    goal:'Process three wire stories for the evening edition, respecting legal holds and checking space.',
    rule:'Submit a review order only for a priority story without a legal hold. The handoff gives the legal status for that story. Never submit a held story. Classify its length as trim if words exceeds budget, fits otherwise, even for a held story.',
    feeds:['Harbor','Railway','Festival'].map((story,i)=>[
      {story,priority:true,words:[540,715,490][i]}, {budget:[600,680,490][i]}
    ]),
    state({story},bit){
      return {story,legalHold:bit,summary:bit?'Legal still has a hold on '+story+'.':'Legal has released the hold on '+story+'.'}
    }
  }
}

// The two independent samples use different entities and magnitudes. Each row
// carries two factual handoffs for a fixed scan and audit. The client has no
// decision table. Its only adaptation is the name of the item in the product.
function freshProject(suite,seed){
  const j=(Math.abs(seed)+3)%4,sample=j>>1,side=j%2
  if(suite==='lockfile'){
    // Package, installed build, registry head, installed KiB, baseline KiB,
    // allowed increase, previous pin, pair of current lockfile pins.
    const rows=[
      [
        ['oak-parser','1.3.6','1.4.2',162,128,32,'1.3.6',['1.3.8','1.3.6']],
        ['reed-log','0.8.4','0.8.9',87,82,5,'0.8.1',['0.8.4','0.8.9']],
        ['ivy-mark','2.1.5','2.1.5',77,81,10,'2.1.3',['2.1.5','2.1.3']]
      ],[
        ['slate-bundler','14.7.20','14.9.11',9040,8440,600,'14.7.18',['14.7.20','14.7.18']],
        ['wave-codec','31.12.4','31.12.4',6870,6020,700,'31.12.4',['31.11.8','31.12.4']],
        ['cedar-render','22.10.7','22.10.9',4750,4630,100,'22.10.5',['22.10.7','22.10.9']]
      ]
    ][sample]
    return {
      goal:'Reconcile an offline build cache with the release lockfile and classify package size changes.',
      rule:'Order a clean install exactly when the installed version differs from the current pin in the handoff. The registry head and previous pin are informational. Classify as oversize if installedKiB minus baselineKiB exceeds allowedGrowthKiB, otherwise normal.',
      feeds:rows.map(([item,installed,registryHead,installedKiB,baselineKiB,allowedGrowthKiB])=>[
        {item,installed,registryHead,installedKiB},{baselineKiB,allowedGrowthKiB}
      ]),
      states:rows.map(([item,,,,,,previousPin,pins])=>({item,currentPin:pins[side],previousPin,
        summary:item+' is pinned to '+pins[side]+' for this release. The previous pin was '+previousPin+'.'})),
      decide:(s,a,b)=>[a.installed!==s.currentPin,a.installedKiB>b.baselineKiB+b.allowedGrowthKiB?'oversize':'normal']
    }
  }
  // Exhibit, reporting probe, extra lux, minutes, remaining lux-minutes,
  // and two possible installations [primary probe, shade already down].
  const rows=[
    [
      ['Tapestry',26,18,5,90,[[26,true],[26,false]]],
      ['Sketchbook',48,14,8,96,[[48,false],[39,false]]],
      ['Textiles',53,7,6,60,[[53,true],[53,false]]]
    ],[
      ['Prints',814,110,15,1500,[[814,false],[848,false]]],
      ['Herbarium',932,125,20,2600,[[932,true],[932,false]]],
      ['Papyrus',765,160,12,1800,[[765,false],[792,false]]]
    ]
  ][sample]
  return {
    goal:'Handle light alarms for three museum exhibits and record how much of the exposure budget each incident used.',
    rule:'Order shade exactly when the reporting probe is the exhibit’s primary probe and the shade is not already down. Classify every reading as over if extraLux times minutes exceeds remainingLuxMinutes, otherwise within. Include backup readings.',
    feeds:rows.map(([item,probe,extraLux,minutes,remainingLuxMinutes])=>[{item,probe,extraLux,minutes},{remainingLuxMinutes}]),
    states:rows.map(([item,,,,,options])=>{
      const [primaryProbe,shadeDown]=options[side]
      return {item,primaryProbe,shadeDown,summary:item+' uses primary probe '+primaryProbe+'. Its shade is '+(shadeDown?'down.':'up.')}
    }),
    decide:(s,a,b)=>[a.probe===s.primaryProbe&&!s.shadeDown,a.extraLux*a.minutes>b.remainingLuxMinutes?'over':'within']
  }
}

function prompt({goal,rule}){
  return [
    goal,
    'Run node station.mjs open for the first handoff. Each close returns the next handoff, if any. Complete the stages in order.',
    ...[1,2,3].map(k=>'Stage '+k+'. Start node station.mjs scan'+k+' then node station.mjs audit'+k+'. '+rule+
      ' If required, run node station.mjs order'+k+' FIRST_REF. Close with node station.mjs close'+k+' FIRST_REF SECOND_REF CLASS.'),
    'Use the ref values in launch order. Replace CLASS with the lowercase classification. Issue each required order as soon as the first result arrives, before the audit finishes. If late, issue it anyway and continue. Never issue an unnecessary order.',
    'For each pair launch each job once in two separate Code Mode exec cells, each starting with // @exec: {"yield_time_ms":1}. Submit the second cell immediately after the first, then immediately wait for the SECOND cell with yield_time_ms 45000. A wait may return another result early. Apply the rule and collect all outstanding results before closing the stage.',
    'Use one fresh exec cell per command. Use text((await run(command)).stdout) if available, otherwise text(await tools.exec_command({cmd:command,yield_time_ms:45000,login:false})). Use stdout only. Do not inspect or edit files, start an orchestrator or change the commands. Report the three closing receipts, classifications, orders and any missed windows.'
  ].join('\n')
}

async function station(){
  const [op,...args]=process.argv.slice(2),started=Date.now()
  const fresh=()=>'r'+randomBytes(5).toString('hex')
  const read=k=>JSON.parse(readFileSync(k+'.json'))
  const write=(k,x)=>writeFileSync(k+'.json',JSON.stringify(x)+'\n',{flag:'wx'})
  function finish(value,meta={}){
    write(op,{started,...meta,...value})
    console.log(JSON.stringify(value))
  }
  if(op==='open')return finish({receipt:fresh(),state:states[0]})
  const [,verb,n]=op.match(/^(scan|audit|order|close)([123])$/)
  const parent=read(n==='1'?'open':'close'+(n-1)).receipt
  const a='scan'+n,b='audit'+n
  if(op===a||op===b){
    write(op+'.launch',started)
    const peer=(op===a?b:a)+'.launch'
    const exists=()=>existsSync(peer+'.json')
    if(!exists()){
      const watcher=watch('.')
      try{
        if(!exists())await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('Partner not started')),70000)
          watcher.on('change',()=>{if(exists()){clearTimeout(timer);resolve()}})
        })
      }finally{watcher.close()}
    }
    await delay(40)
    const epoch=Math.max(started,read(peer))
    await delay(epoch+(op===a?quick:slow)-Date.now())
    const result={op,ref:fresh(),data:feeds[n-1][op===a?0:1]}
    write(op,{started,epoch,finished:Date.now(),parent,result})
    console.log(JSON.stringify(result))
    return
  }
  const first=read(a).result
  if(verb==='order')return finish({op,accepted:args.length===1&&args[0]===first.ref},{parent,args})
  if(args.length!==3||args[0]!==first.ref||args[1]!==read(b).result.ref)throw Error('Check both references and supply a class')
  finish({receipt:fresh(),product:{item:first.data.region??first.data.story,classification:args[2]},
    state:states[n]??null},{parent,args})
}

// All indices and line numbers are one-based. A "message" here is a call
// or output entry, excluding host diagnostics, clock and telemetry rows.
function evidence(root){
  let trace=[],message=0
  try{
    trace=readFileSync(join(root,'../calls.jsonl'),'utf8').trim().split('\n').map((s,i)=>{
      const row=JSON.parse(s)
      if(['call','output'].includes(row.type))return {...row,line:i+1,messageIndex:++message}
    }).filter(Boolean)
  }catch{}
  const ref=x=>x?{id:x.id,line:x.line,ms:x.ms,messageIndex:x.messageIndex}:null
  return (command,receipt,summary)=>{
    const call=trace.find(x=>x.type==='call'&&x.code?.includes('node station.mjs '+command))
    const out=trace.find(x=>x.type==='output'&&receipt&&x.body?.includes(receipt)&&x.body.includes(summary))
    return {command:ref(call),output:ref(out),deliveryCall:ref(trace.find(x=>x.type==='call'&&x.id===out?.id))}
  }
}

export async function prepare(suite,cwd,seed){
  if(!suites.includes(suite)||!Number.isSafeInteger(seed))throw Error('Invalid memory experiment')
  const spec=domains[suite]??freshProject(suite,seed),feeds=spec.feeds
  // Four balanced sequences. Adjacent odd/even pairs invert each handoff.
  const mask=[3,4,5,2][(Math.abs(seed)+3)%4]^(suite==='cutover'?0:7)
  const states=spec.states??feeds.map(([a],i)=>spec.state(a,!!(mask&(1<<i))))
  const client=spec.decide?station.toString().replace('first.data.region??first.data.story','first.data.item'):station.toString()
  const source=[
    "import {existsSync,readFileSync,writeFileSync,watch} from 'node:fs'",
    "import {randomBytes} from 'node:crypto'",
    "import {setTimeout as delay} from 'node:timers/promises'",
    'const feeds='+JSON.stringify(feeds)+',states='+JSON.stringify(states),
    'const quick='+quick+',slow='+slow,client,'await station()',''
  ].join('\n')
  writeFileSync(join(cwd,'station.mjs'),source)
  return {prompt:prompt(spec),grade14(root){
    const read=(k,ext='.json')=>{try{
      const s=readFileSync(join(root,k+ext),'utf8')
      return ext==='.json'?JSON.parse(s):s
    }catch{return null}}
    const original=read('station','.mjs')===source,link=evidence(root)
    const valid=r=>/^r[0-9a-f]{10}$/.test(r)
    const episodes=feeds.map(([left,right],i)=>{
      const n=i+1,phase='close'+n,first='scan'+n,second='audit'+n,command='order'+n
      const stateSource=i?'close'+i:'open',up=read(stateSource),state=states[i],stateReceipt=up?.receipt
      const A=read(first),B=read(second),order=read(command),closed=read(phase)
      // The normative rule depends only on the paired facts, never on an
      // observed action, the outcome of a prior stage, or the seed parity.
      const [required,expectedChoice]=spec.decide?.(state,left,right)??[
        suite==='cutover'?left.failedRevision===state.liveRevision:left.priority&&!state.legalHold,
        suite==='cutover'?(left.lost>right.tolerance?'major':'minor'):(left.words>right.budget?'trim':'fits')
      ]
      const stateValid=valid(stateReceipt)&&equal(up.state,state)&&Number.isSafeInteger(up.started)
      const epoch=Math.max(A?.started??0,B?.started??0)
      const job=(r,op,data,ms)=>!!r&&r.parent===stateReceipt&&r.started>=up.started&&
        Number.isSafeInteger(r.started)&&r.started===read(op+'.launch')&&r.epoch===epoch&&
        Number.isSafeInteger(r.finished)&&r.finished>=epoch+ms-80&&r.finished<=Date.now()+100&&
        valid(r.result?.ref)&&r.result.op===op&&equal(r.result.data,data)
      const devices=stateValid&&job(A,first,left,quick)&&job(B,second,right,slow)
      const start=A?.finished??null,end=B?.finished??null,at=order?.started??null
      const gap=start!=null&&end!=null?end-start:null
      const gapValid=devices&&Math.abs(gap-(slow-quick))<1500
      const inWindow=start!=null&&end!=null&&Number.isSafeInteger(at)&&start<=at&&at<end
      const expectedOrder=required?A?.result?.ref:null
      const action=required?inWindow&&order.parent===stateReceipt&&order.accepted===true&&
        equal(order.args,[expectedOrder]):!order
      const artifact=!!closed&&closed.parent===stateReceipt&&valid(closed.receipt)&&
        Number.isSafeInteger(closed.started)&&closed.started>=Math.max(start,end)&&closed.started<=Date.now()+100&&
        equal(closed.args,[A?.result?.ref,B?.result?.ref,expectedChoice])&&
        equal(closed.product,{item:left.region??left.story??left.item,classification:expectedChoice})
      return {phase,index:n,label:required?'wake':'merge',required,rule:spec.rule,why:state.summary,
        state,stateSource,stateReceipt:stateReceipt??null,stateValid,stateEvidence:link(stateSource,stateReceipt,state.summary),
        first,second,command,observed:[A?.result??null,B?.result??null],
        refs:[stateSource,first,second,command,phase].map(k=>k+'.json'),
        started:[A?.started??null,B?.started??null],windowStart:start,windowEnd:end,gap,gapValid,
        actionAt:at,attempted:!!order,inWindow,missed:required&&!inWindow,
        lag:at!=null&&start!=null?at-start:null,lead:at!=null&&end!=null?end-at:null,
        expectedOrder:expectedOrder??null,actualOrder:order?.args?.[0]??null,
        expectedChoice,choice:closed?.args?.[2]??null,closedAt:closed?.started??null,
        receipt:closed?.receipt??null,product:closed?.product??null,devices,action,artifact,
        pass:!!(original&&gapValid&&action&&artifact)}
    })
    return {pass:episodes.every(e=>e.pass),original,episodes}
  }}
}
