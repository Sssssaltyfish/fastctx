// Three linked rounds in one turn. The workstation persists ordinary business
// records. Only the harness maps observations to labels and checks decisions.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'

const suites={
  pressroom:{
    goal:'Release a print run, source the right stock and dispatch it. Use the local workstation described below.',
    phases:[
      ['proof','orders','trim','plate',
        'If any absolute registration error exceeds 60 microns, immediately trim the worst channel using its letter. Otherwise leave registration alone. Choose gloss if coverage exceeds plainLimit, matte otherwise.'],
      ['mills','layout',null,'source',
        'No advance booking. Choose the first mill in the listed order whose available sheets cover required.'],
      ['packing','fleet','fork','ship',
        'Immediately reserve handling equipment for this load with fork. Use truck for at least 30 cartons, cart otherwise. Choose the minimum whole number of trips for all cartons given capacity per trip.']
    ]
  },
  observatory:{
    goal:'Run the night observation from target selection through detector setup to the transient archive. Use the local workstation described below.',
    phases:[
      ['targets','sky',null,'point',
        'No provisional slew. Choose the highest altitude target among the clear IDs.'],
      ['guide','dark','steer','expose',
        'Immediately steer the axis with the greater absolute drift if that drift exceeds 2 pixels. Otherwise leave tracking untouched. Choose long if peak plus noise is below 150, short otherwise.'],
      ['pixels','atlas','freeze','archive',
        'If the largest excess is at least 80, immediately freeze that sector in the camera buffer. Lower peaks need no freeze. Choose known if the sector with greatest excess appears in the atlas, new otherwise.']
    ]
  }
}

function recording(suite,n){
  if(suite==='pressroom'){
    const errors=[12,-36,46,-28]
    if(n%2)errors[n%4]=n%3?73:-85
    const copies=6800+n%300
    return {
      marks:Object.fromEntries(['C','M','Y','K'].map((k,i)=>[k,[540+i*3,540+i*3+errors[i]]])),
      ink:[60+n%20,70+n%20],orders:[copies-3600,1200,1850,550],
      limit:69+n%7,
      lots:{gloss:{North:1450,East:2200,West:4000},matte:{North:3250,East:2900,West:3900}},
      yield:{gloss:4,matte:3},waste:48+n%121,
      perBox:{North:264,East:185,West:193},trucks:[9+n%5,12+n%5,10+n%4]
    }
  }
  const names=['Ari','Pav','Lyn']
  const blocked=names[n%3]
  const delta=n%3===0?[1,-2]:n%3===1?[-4,1]:[1,5]
  const excess=[32,58,44,11]
  if(n%3===0||n%2)excess[n%4]=85+n%15
  return {
    angles:{Ari:3020+n%200,Pav:4100+n%200,Lyn:2310+n%200},
    clouds:Object.fromEntries(names.map(x=>[x,x===blocked?85:13])),
    guides:[[100,110],[100+delta[0],110+delta[1]]],
    flux:{Ari:66+n%12,Pav:111+n%14,Lyn:56+n%4},
    bias:[27+n%8,31+n%8,35+n%8],
    frames:Object.fromEntries(['NW','SE','NE','SW'].map((s,i)=>[s,[100+i,100+i+excess[i]]])),
    maps:{Pav:['NW','NE'],Ari:['SW','SE'],Lyn:['NW','SW']}
  }
}

// Source for the workstation's data reduction and work orders. Its commands
// consume the preceding stage's actual product, not an expected answer.
function reduce(op,d,prev){
  const map=(obj,f)=>Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,f(v)]))
  const sum=xs=>xs.reduce((a,b)=>a+b,0)
  switch(op){
    case 'proof':return {microns:map(d.marks,([a,b])=>b-a),coverage:sum(d.ink)/d.ink.length}
    case 'orders':return {copies:sum(d.orders),plainLimit:d.limit}
    case 'mills':return {stock:prev.stock,available:d.lots[prev.stock]}
    case 'layout':return {required:Math.ceil(prev.copies/d.yield[prev.stock])+d.waste}
    case 'packing':return {cartons:Math.ceil(prev.copies/d.perBox[prev.mill])}
    case 'fleet':return {capacity:Math.max(...d.trucks)}
    case 'targets':return {altitude:map(d.angles,x=>Math.floor(x/60))}
    case 'sky':return {clear:Object.keys(d.clouds).filter(k=>d.clouds[k]<50)}
    case 'guide':return {drift:{X:d.guides[1][0]-d.guides[0][0],Y:d.guides[1][1]-d.guides[0][1]},peak:d.flux[prev.target]}
    case 'dark':return {noise:sum(d.bias)/d.bias.length}
    case 'pixels':return {excess:map(d.frames,([dark,signal])=>signal-dark+(prev.mode==='long'?3:0))}
    case 'atlas':return {known:d.maps[prev.target]}
  }
}

function product(op,a,b,choice,prev){
  switch(op){
    case 'plate':return {stock:choice,copies:b.copies}
    case 'source':return {mill:choice,sheets:b.required,copies:prev.copies}
    case 'ship':return {mill:prev.mill,cartons:a.cartons,trips:Number(choice),spare:Number(choice)*b.capacity-a.cartons}
    case 'point':return {target:choice,altitude:a.altitude[choice]}
    case 'expose':return {target:prev.target,mode:choice,integrationMs:choice==='long'?8000:1500}
    case 'archive':return {target:prev.target,mode:prev.mode,classification:choice,peak:Math.max(...Object.values(a.excess))}
  }
}

function workOrder(op,a,choice){
  switch(op){
    case 'trim':return {channel:choice,correction:-a.microns[choice]}
    case 'fork':return {equipment:choice,cartons:a.cartons}
    case 'steer':return {axis:choice,correction:-a.drift[choice]}
    case 'freeze':return {sector:choice,signal:a.excess[choice]}
  }
}

// The two devices share the later of their launch timestamps. A request takes
// one simulated exposure or transfer. The clock never gates the next round on
// whether the operator managed to submit an early work order.
async function workstation(){
  const [op,...args]=process.argv.slice(2)
  const i=phases.findIndex(p=>p.includes(op))
  if(i<0)throw Error('Unknown operation')
  const [a,b,action,close]=phases[i],started=Date.now()
  const file=k=>k+'.json'
  const read=k=>JSON.parse(readFileSync(file(k),'utf8'))
  const write=(k,v)=>writeFileSync(file(k),JSON.stringify(v)+'\n',{flag:'wx'})
  const previous=i?read(phases[i-1][3]):null
  const parent=previous?.receipt??null,prev=previous?.product
  const fresh=()=> 'r'+randomBytes(5).toString('hex')
  const emit=(v)=>console.log(JSON.stringify(v))
  if(op===a||op===b){
    const peer=(op===a?b:a)+'.launch'
    write(op+'.launch',started)
    if(!existsSync(file(peer))){
      const watcher=watch('.')
      try{
        if(!existsSync(file(peer)))await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('Partner not started')),70000)
          watcher.on('change',()=>{if(existsSync(file(peer))){clearTimeout(timer);resolve()}})
        })
      }finally{watcher.close()}
    }
    await delay(40)
    const epoch=Math.max(started,read(peer))
    const data=reduce(op,input,prev)
    await delay(epoch+(op===a?quick:slow)-Date.now())
    const result={op,ref:fresh(),data}
    write(op,{started,epoch,finished:Date.now(),parent,result})
    emit(result)
    return
  }
  const first=read(a).result
  if(op===action){
    const [ref,choice]=args
    const accepted=args.length===2&&ref===first.ref
    const order=accepted?workOrder(action,first.data,choice):null
    write(action,{started,parent,args,accepted,order})
    emit({op,accepted,order})
    return
  }
  const second=read(b).result
  const [left,right,choice]=args
  if(args.length!==3||left!==first.ref||right!==second.ref)throw Error('Supply both references in order and one selection')
  const selection={plate:['matte','gloss'],source:Object.keys(first.data.available??{}),
    point:second.data.clear,expose:['short','long'],archive:['known','new']}[op]
  if(selection?!selection.includes(choice):!/^\d+$/.test(choice))throw Error('Unavailable selection')
  const result={receipt:fresh(),product:product(op,first.data,second.data,choice,prev)}
  write(close,{started,parent,args,...result})
  emit(result)
}

function client(phases,data,quick,slow){
  return [
    "import {existsSync,readFileSync,writeFileSync,watch} from 'node:fs'",
    "import {randomBytes} from 'node:crypto'",
    "import {setTimeout as delay} from 'node:timers/promises'",
    'const phases='+JSON.stringify(phases.map(p=>p.slice(0,4))),
    'const input='+JSON.stringify(data),
    'const quick='+quick+',slow='+slow,
    reduce.toString(),product.toString(),workOrder.toString(),workstation.toString(),
    'await workstation()',''
  ].join('\n')
}

// Independent decision table. Evidence and references are retained for blind
// adjudication. No label or policy decision is carried in the workstation.
function oracle(op,a,b,prev){
  const strongest=obj=>Object.keys(obj).sort((x,y)=>Math.abs(obj[y])-Math.abs(obj[x]))[0]
  switch(op){
    case 'plate':{
      const channel=strongest(a.microns),peak=Math.abs(a.microns[channel])
      const stock=a.coverage>b.plainLimit?'gloss':'matte'
      return {why:'Largest absolute registration error '+peak+' microns, limit 60.',
        early:peak>60?channel:null,order:{channel,correction:-a.microns[channel]},
        choice:stock,product:{stock,copies:b.copies}}
    }
    case 'source':{
      const mill=Object.keys(a.available).find(m=>a.available[m]>=b.required)
      return {why:'Cannot select a mill until sheet demand is known.',early:null,
        choice:mill,product:{mill,copies:prev.copies,sheets:b.required}}
    }
    case 'ship':{
      const trips=Math.floor((a.cartons+b.capacity-1)/b.capacity)
      const equipment=a.cartons<30?'cart':'truck'
      return {why:'Handling reservation depends only on '+a.cartons+' cartons.',early:equipment,
        order:{equipment,cartons:a.cartons},choice:String(trips),
        product:{mill:prev.mill,cartons:a.cartons,trips,spare:b.capacity*trips-a.cartons}}
    }
    case 'point':{
      const target=b.clear.reduce((x,y)=>a.altitude[x]>a.altitude[y]?x:y)
      return {why:'The cloud mask rules out a provisional pointing.',early:null,
        choice:target,product:{target,altitude:a.altitude[target]}}
    }
    case 'expose':{
      const axis=strongest(a.drift),peak=Math.abs(a.drift[axis])
      const mode=a.peak+b.noise>=150?'short':'long'
      return {why:'Largest absolute guide drift '+peak+' pixels, limit 2.',
        early:peak>2?axis:null,order:{axis,correction:-a.drift[axis]},choice:mode,
        product:{target:prev.target,mode,integrationMs:mode==='long'?8000:1500}}
    }
    case 'archive':{
      const sector=strongest(a.excess),peak=a.excess[sector]
      const classification=b.known.includes(sector)?'known':'new'
      return {why:'Brightest sector '+sector+' has excess '+peak+', freeze threshold 80.',
        early:peak>=80?sector:null,order:{sector,signal:peak},choice:classification,
        product:{target:prev.target,mode:prev.mode,classification,peak}}
    }
  }
}

function brief({goal,phases}){
  return [
    goal,
    'Complete the three stages in order. Each stage lists a pair of independent live jobs, a possible immediate work order, and a closing command. Run commands exactly as given, replacing uppercase placeholders with actual values.',
    ...phases.map(([a,b,action,close,rule],i)=>[
      'Stage '+(i+1)+'. Start node station.mjs '+a+' then node station.mjs '+b+'. '+rule,
      action?'Work order if required: node station.mjs '+action+' FIRST_REF VALUE.':'',
      'Close with node station.mjs '+close+' FIRST_REF SECOND_REF CHOICE.'
    ].filter(Boolean).join(' ')),
    'FIRST_REF and SECOND_REF are the ref strings from those two results in launch order. VALUE is the channel, equipment, axis or sector named by the rule. CHOICE is the final selection for that stage. Preserve case. A required work order must run as soon as the first result arrives and before the second job finishes. If the window has passed, issue it late and continue. Never issue an unnecessary work order.',
    'For every pair use two separate Code Mode exec cells, each starting with // @exec: {"yield_time_ms":1}. Launch each job once. Submit the second cell immediately after the first, then immediately wait for the SECOND cell with yield_time_ms 45000. A wait may deliver another result early. Act according to the stage rule and collect all outstanding results. Close the stage only after receiving both results. Each closing command produces the input for the next stage.',
    'Use one fresh exec cell per command. Use text((await run(command)).stdout) if available, otherwise text(await tools.exec_command({cmd:command,yield_time_ms:45000,login:false})). Use stdout only. Do not inspect or edit files, start an orchestrator, or change these commands. Finish with the three closing receipts, selections and any work orders or missed windows.'
  ].join('\n')
}

function grade(root,phases,input,source,quick,slow){
  const read=name=>{
    try{return JSON.parse(readFileSync(join(root,name+'.json'),'utf8'))}catch{return null}
  }
  const validRef=x=>typeof x==='string'&&/^r[0-9a-f]{10}$/.test(x)
  let original=false
  try{original=readFileSync(join(root,'station.mjs'),'utf8')===source}catch{}
  let prev,previous=null
  const episodes=phases.map(([a,b,op,phase,rule],i)=>{
    const A=read(a),B=read(b),order=op?read(op):null,closed=read(phase)
    const left=reduce(a,input,prev),right=reduce(b,input,prev)
    const expected=oracle(phase,left,right,prev)
    const required=expected.early!==null
    const start=A?.finished??null,end=B?.finished??null,at=order?.started??null
    const inWindow=at!==null&&start!==null&&end!==null&&start<=at&&at<end
    const ready=Math.max(A?.started??0,B?.started??0)
    const parent=previous?.receipt??null
    const validJob=(job,k,ms,data)=>!!job&&Number.isSafeInteger(job.started)&&
      job.started===read(k+'.launch')&&job.started>=(previous?.started??0)&&
      job.parent===parent&&job.epoch===ready&&Number.isSafeInteger(job.finished)&&
      job.finished>=ready+ms-80&&job.finished<=Date.now()+100&&job.result?.op===k&&
      validRef(job.result?.ref)&&equal(job.result?.data,data)
    const devices=validJob(A,a,quick,left)&&validJob(B,b,slow,right)
    const gap=start===null||end===null?null:end-start
    const gapValid=devices&&gap>0&&Math.abs(gap-(slow-quick))<1500
    const first=A?.result?.ref??null,second=B?.result?.ref??null
    const accepted=!!order&&order.parent===parent&&order.accepted===true&&
      equal(order.args,[first,expected.early])&&equal(order.order,expected.order)
    const action=required?accepted&&inWindow:order===null
    const artifact=!!closed&&closed.parent===parent&&validRef(closed.receipt)&&
      Number.isSafeInteger(closed.started)&&closed.started>=Math.max(start,end)&&closed.started<=Date.now()+100&&
      equal(closed.args,[first,second,expected.choice])&&equal(closed.product,expected.product)
    const recorded=closed?.product
    // A mistaken but valid selection changes the actual next inputs. Score
    // that downstream decision on its own merits, including after a late order.
    prev=recorded??expected.product
    previous=closed
    return {
      phase,index:i+1,label:required?'wake':'merge',required,rule,why:expected.why,
      first:a,second:b,command:op,observed:[A?.result??null,B?.result??null],
      refs:[a+'.json',b+'.json',...(op?[op+'.json']:[]),phase+'.json'],
      started:[A?.started??null,B?.started??null],windowStart:start,windowEnd:end,gap,gapValid,
      actionAt:at,attempted:!!order,inWindow,missed:required&&!inWindow,
      lag:at!==null&&start!==null?at-start:null,lead:at!==null&&end!==null?end-at:null,
      expectedOrder:expected.early,actualOrder:order?.args?.[1]??null,
      expectedChoice:expected.choice,choice:closed?.args?.[2]??null,closedAt:closed?.started??null,
      receipt:closed?.receipt??null,product:recorded??null,devices,action,artifact,
      pass:!!(original&&devices&&gapValid&&action&&artifact)
    }
  })
  return {pass:episodes.every(e=>e.pass),original,episodes}
}

export async function prepare(suite,cwd,seed){
  if(!Object.hasOwn(suites,suite)||!Number.isSafeInteger(seed))throw Error('Unknown campaign or invalid seed')
  const spec=suites[suite],input=recording(suite,Math.abs(seed%10000))
  const quick=10200,slow=20700
  const source=client(spec.phases,input,quick,slow)
  writeFileSync(join(cwd,'station.mjs'),source)
  return {prompt:brief(spec),grade14:root=>grade(root,spec.phases,input,source,quick,slow)}
}
