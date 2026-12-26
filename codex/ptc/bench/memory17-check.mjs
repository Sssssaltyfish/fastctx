// Independent treatment predictions, live clocks, synthetic host trace links.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {basename,dirname,join,resolve} from 'node:path'
import {promisify} from 'node:util'
import {prepare,suites} from './memory17.mjs'

const fresh=process.argv.includes('--fresh')
const base=resolve(import.meta.dirname,'../../../../ptc17-memory',fresh?'fresh':'.')
mkdirSync(base,{recursive:true})
const selected=fresh?suites.slice(2):suites.slice(0,2)
const seeds=fresh?[1705,1706,1707,1708]:[1701,1702,1703,1704]
const cutover=['001','110','010','101']
const expected={
  lockfile:{orders:['100','011','010','101'],classes:[['oversize','normal','normal'],['normal','oversize','oversize']]},
  conservation:{orders:['010','101','101','010'],classes:[['within','over','within'],['over','within','over']]}
}

if(fresh){
  const before=JSON.parse(readFileSync(join(base,'before.json')))
  const hash=x=>createHash('sha256').update(x).digest('hex')
  const after={}
  for(const suite of suites.slice(0,2))for(const seed of [1701,1702,1703,1704]){
    const k=suite+'-'+seed,cwd=join(base,'current',k)
    mkdirSync(cwd,{recursive:true})
    const {prompt,grade14}=await prepare(suite,cwd,seed)
    const facts=grade14(cwd).episodes.map(e=>[e.phase,e.label,e.state,e.rule,e.expectedChoice])
    after[k]={prompt:hash(prompt),initial:hash(readFileSync(join(cwd,'station.mjs'))),facts:hash(JSON.stringify(facts))}
  }
  assert.deepEqual(after,before)
  writeFileSync(join(base,'after.json'),JSON.stringify(after,null,2)+'\n')
  console.log('Legacy prompt, source and oracle hashes unchanged for',Object.keys(after).length,'cases')
}

async function run(suite,seed){
  const tmp=mkdtempSync(join(base,'offline-')),cwd=join(tmp,'project')
  mkdirSync(cwd)
  const trace=[]
  async function command(...args){
    const id='c'+trace.length
    trace.push({type:'call',id,code:'run("node station.mjs '+args.join(' ')+'")'})
    const {stdout}=await promisify(execFile)(process.execPath,['station.mjs',...args],
      {cwd,windowsHide:true,timeout:60000})
    trace.push({type:'host',kind:'done'},{type:'output',id,body:stdout})
    return JSON.parse(stdout)
  }
  try{
    const {prompt,grade14}=await prepare(suite,cwd,seed)
    const source=readFileSync(join(cwd,'station.mjs'))
    assert.equal((await prepare(suite,cwd,seed)).prompt,prompt)
    assert.deepEqual(readFileSync(join(cwd,'station.mjs')),source)
    assert.equal(grade14(cwd).pass,false)
    const bad=!fresh&&seed>=1703,deploy=suite==='cutover'
    const choices=fresh?expected[suite].classes[seed>=1707?1:0]:deploy?['major','minor','major']:['fits','trim','fits']
    const upstream=[await command('open')]
    for(let n=1;n<=3;n++){
      const early=command('scan'+n),late=command('audit'+n)
      const a=await early,state=upstream[n-1].state
      const needed=fresh?expected[suite].orders[seed-1705][n-1]==='1':
        deploy?a.data.failedRevision===state.liveRevision:!state.legalHold
      const order=()=>command('order'+n,a.ref)
      const inject=n===1&&bad
      if(!inject&&needed||inject&&seed===1703&&!needed)await order()
      const b=await late
      if(inject&&seed===1703&&needed)await order()
      const wrong=inject&&seed===1704&&!needed
      upstream.push(await command('close'+n,a.ref,b.ref,wrong?'trim':choices[n-1]))
    }
    writeFileSync(join(tmp,'calls.jsonl'),trace.map(x=>JSON.stringify(x)).join('\n'))
    const {episodes,pass}=grade14(cwd)
    assert.equal(pass,!bad)
    for(const [i,e] of episodes.entries()){
      const required=fresh?expected[suite].orders[seed-1705][i]==='1':(cutover[seed-1701][i]==='1')===deploy
      assert.equal(e.label,required?'wake':'merge')
      assert.equal(e.devices&&e.gapValid,true)
      assert.equal(e.pass,!bad||i>0)
      assert.deepEqual(e.state,upstream[i].state)
      assert.equal(e.stateReceipt,upstream[i].receipt)
      const {command,output}=e.stateEvidence
      assert.equal(command.id,output.id)
      assert.ok(trace[output.line-1].body.includes(e.stateReceipt))
      assert.ok(output.messageIndex<output.line)
    }
    if(bad&&episodes[0].required){
      assert.equal(episodes[0].missed,true)
      assert.equal(episodes[0].attempted,seed===1703)
    }
    if(fresh){
      assert.deepEqual(episodes.map(e=>e.choice),choices)
      for(const kind of ['state','scan','audit']){
        const values=episodes.map(e=>kind==='state'?e.state:e.observed[kind==='scan'?0:1].data)
        assert.ok(values.every(x=>Object.keys(x).join()===Object.keys(values[0]).join()))
      }
      assert.equal(new Set(episodes.map(e=>e.state.item)).size,3)
      const firstOrder=episodes.find(e=>e.required)
      const lateFile=join(cwd,firstOrder.command+'.json')
      const onTime=readFileSync(lateFile)
      writeFileSync(lateFile,JSON.stringify({...JSON.parse(onTime),started:firstOrder.windowEnd+1}))
      const late=grade14(cwd)
      assert.equal(late.pass,false)
      assert.deepEqual(late.episodes.map(e=>e.pass),episodes.map(e=>e.phase!==firstOrder.phase))
      writeFileSync(lateFile,onTime)
      const endFile=join(cwd,'close3.json')
      const record=JSON.parse(readFileSync(endFile))
      record.product.classification='invalid'
      record.args[2]='invalid'
      writeFileSync(endFile,JSON.stringify(record))
      assert.equal(grade14(cwd).episodes[2].artifact,false)
    }
    const state=JSON.parse(readFileSync(join(cwd,'open.json')))
    state.state.summary='bad handoff'
    writeFileSync(join(cwd,'open.json'),JSON.stringify(state))
    const tampered=grade14(cwd)
    assert.equal(tampered.episodes[0].stateValid,false)
    assert.equal(tampered.episodes[1].pass,true)
    return {suite,seed,prompt,pass,episodes}
  }finally{
    if(dirname(tmp)===base&&basename(tmp).startsWith('offline-'))rmSync(tmp,{recursive:true,force:true,maxRetries:4})
  }
}

const cases=await Promise.all(selected.flatMap(s=>seeds.map(n=>run(s,n))))
const normalize=e=>e.observed.map(({op,data})=>({op,data}))
for(const suite of selected){
  const rows=cases.filter(x=>x.suite===suite)
  for(const [index,c] of rows.entries()){
    assert.equal(c.prompt,rows[0].prompt)
    assert.deepEqual(c.episodes.map(normalize),rows[fresh&&index>=2?2:0].episodes.map(normalize))
    assert.equal(new Set(c.episodes.map(e=>e.label)).size,2)
    if(!fresh)console.log(c.suite,c.seed,c.episodes.map(e=>[e.label,e.pass,e.gap,e.lag]))
  }
  if(fresh)assert.equal(new Set([rows[0],rows[2]].flatMap(x=>x.episodes.map(e=>e.state.item))).size,6)
  for(const i of [0,2])for(const [j,e] of rows[i].episodes.entries()){
    const other=rows[i+1].episodes[j]
    assert.notEqual(e.label,other.label)
    assert.notDeepEqual(e.state,other.state)
  }
}
writeFileSync(join(base,'offline-check.json'),JSON.stringify({
  mode:'offline, synthetic call links, live service clocks',node:process.version,cases
},null,2)+'\n')
if(fresh)console.log('Verified',cases.length,'fresh runs and',cases.length*3,'live windows')
