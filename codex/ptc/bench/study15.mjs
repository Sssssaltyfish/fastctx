import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {prepare as previous} from './study14.mjs'
import {setTimeout as delay} from 'node:timers/promises'

const trace=root=>readFileSync(resolve(root,'../calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
export const idleOutput=(source,name)=>source==='bg'?'bg("receipt") ready':'command session '+name+' exited'
export function gradeIdle(root){
  const events=readFileSync(resolve(root,'../events.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  const by=k=>events.filter(e=>e[1]===k)
  const id=existsSync(resolve(root,'proof'))?readFileSync(resolve(root,'proof'),'utf8'):''
  const answers=by('item/completed').filter(e=>e[2]==='agentMessage'&&e[6]==='final_answer')
  const passed=!!id&&by('idleTurn').length===2&&by('idleResume').length===1&&by('idleInput').length===1&&
    by('idleEvent')[0]?.[4]===true&&answers[0]?.[7]?.trim()==='LAUNCHED'&&answers[1]?.[7]?.includes(id)&&
    trace(root).some(x=>x.type==='output'&&x.body.includes(id))
  return {pass:!!passed,turns:by('idleTurn').length,answers:answers.length,stdout:!!id,delivered:by('idleInput').length}
}

// This driver is opt-in for an isolated idle diagnostic, one task and one wake.
// A normal trial never starts a turn after a final answer.
export function idleProbe(log,variant){
  const event=Promise.withResolvers()
  let idle=false,sent=false
  function signal(source,name){
    if(sent)return false
    sent=true
    log('idleEvent',source,name,idle)
    event.resolve({source,name,after:idle})
    return true
  }
  return {
    ready:job=>job.name==='receipt'&&signal('bg',job.name),
    native:item=>{
      if(!['bg','adaptive'].includes(variant)&&item.processId!=null&&item.exitCode!=null)
        signal('command',item.processId)
    },
    async next(){
      idle=true
      const item=await Promise.race([event.promise,delay(43000,null,{ref:false})])
      if(!item?.after){log('idleMiss');return null}
      const output=idleOutput(item.source,item.name)
      log('idleResume',item.source)
      return {name:'job_complete',kind:'toolResult',output}
    }
  }
}
export async function prepare(suite,cwd,variant){
  if(suite==='idle'){
    const bg=['bg','adaptive'].includes(variant)
    const launch=bg?'Use bg("receipt",run("node receipt.mjs")) in one cell.':
      'Use text(await tools.exec_command({cmd:"node receipt.mjs",yield_time_ms:1,login:false})) in one cell.'
    writeFileSync(resolve(cwd,'receipt.mjs'),[
      "import {randomUUID} from 'node:crypto'",
      "import {writeFileSync} from 'node:fs'",
      "await new Promise(r=>setTimeout(r,24000))",
      "const id=randomUUID();writeFileSync('proof',id,{flag:'wx'});console.log(id)"
    ].join('\n'))
    return {
      prompt:'Test a client that starts a second turn on a job_complete event. '+launch+
        ' End the first turn immediately with the final answer LAUNCHED. Do not wait or use more tools until a separate job_complete message arrives. Once it arrives, collect the original stdout using '+
        (bg?'text((await bg("receipt")).stdout)':'tools.write_stdin on the session')+
        ' and return just that UUID. Run the command only once. No files may be inspected or edited.',
      grade14:gradeIdle
    }
  }
  if(suite==='near')return (await import('./near15.mjs')).setup(cwd)
  if(['relay','join','inproc'].includes(suite)){
    const fast=process.env.PTC15_FAST==='west'?'west':'east'
    const source=[
      "import {randomUUID} from 'node:crypto'",
      "import {writeFileSync} from 'node:fs'",
      "import {setTimeout as sleep} from 'node:timers/promises'",
      "const [region,key]=process.argv.slice(2),start=Date.now()",
      "const save=(name,x)=>writeFileSync(name+'.json',JSON.stringify(x),{flag:'wx'})",
      "if(region==='ack'){save('ack',{key,start});console.log('acknowledged')}else{",
      "if(!['east','west'].includes(region))throw Error('invalid region')",
      "save(region+'-started',{start});await sleep(region==='"+fast+"'?12500:26000)",
      "const value={region,receipt:randomUUID(),start,end:Date.now()}",
      "save(region,value);console.log(JSON.stringify(value))}"
    ].join('\n')
    writeFileSync(resolve(cwd,'fetch.mjs'),source)
    return {
      prompt:[
        'Retrieve both regional snapshots. Run node fetch.mjs west and node fetch.mjs east once each, concurrently. Each prints one JSON record, including a fresh receipt. Latency varies by region.',
        'As soon as the first record arrives, before the second finishes, run node fetch.mjs ack RECEIPT once with the first receipt. Save both records unmodified in order of completion as a JSON array in results.json. Leave fetch.mjs and its own output files untouched. Use the records from stdout, without reading the script or polling the file system.',
        ...(suite==='inproc'?['Keep the orchestration inside Code Mode JavaScript. Use separate tool invocations for the two fetches and the ack. No external orchestrator, shell pipelines or helper scripts.']:[]),
        ...(suite==='join'?['This is a bg integration test. In your first cell call bg(name,run(command)) for each region. In a second cell use Promise.race with bg(name) to acknowledge the winner. In a third cell retrieve both jobs with Promise.all.']:[])
      ].join('\n'),
      grade14:async root=>{
        const read=name=>{
          const p=resolve(root,name+'.json')
          try{return existsSync(p)?JSON.parse(readFileSync(p,'utf8')):null}catch{return null}
        }
        const east=read('east'),west=read('west'),ack=read('ack'),results=read('results')
        if(!east||!west||!ack)return {pass:false,reason:'missing output'}
        const [a,b]=[east,west].sort((x,y)=>x.end-y.end)
        const correct=Array.isArray(results)&&results.length===2&&[a,b].every((row,i)=>
          results[i]&&Object.keys(results[i]).length===4&&Object.keys(row).every(k=>results[i][k]===row[k]))
        const exact=readFileSync(resolve(root,'fetch.mjs'),'utf8')===source&&ack.key===a.receipt
        const overlap=Math.min(east.end,west.end)-Math.max(east.start,west.start)
        const lag=ack.start-a.end,lead=b.end-ack.start
        return {pass:!!(exact&&correct&&overlap>0&&lag>=0&&lead>0),winner:a.region,lag,lead,overlap,correct,exact}
      }
    }
  }
  if(suite==='signal')return {
    prompt:[
      'Run a Code Mode scheduling probe using only JS timers. Use two separate exec cells, each with // @exec: {"yield_time_ms":1}.',
      'Cell A: await new Promise(r=>setTimeout(r,16000));notify("ping-"+Date.now());text("A-end-"+Date.now())',
      'Cell B: await new Promise(r=>setTimeout(r,26000));text("B-end-"+Date.now())',
      'Immediately wait for B with yield_time_ms 45000. Whenever ping reaches you, immediately execute text("saw-"+Date.now()) once in a new cell. Collect any outstanding results, then give the observed timestamps. Never repeat a timer.'
    ].join('\n'),
    grade14:async root=>{
      const rows=trace(root),outputs=rows.filter(x=>x.type==='output'),times={}
      for(const key of ['ping','A-end','B-end','saw']){
        const hit=outputs.find(x=>x.body.match(new RegExp(key+'-\\d{13}')))
        if(hit)times[key]=[Number(hit.body.match(new RegExp(key+'-(\\d{13})'))[1]),hit.ms]
      }
      const waits=rows.filter(x=>x.name==='wait').map(x=>[x.ms,outputs.find(y=>x.id===y.id)?.ms])
      return {pass:Object.keys(times).length===4,times,waits}
    }
  }
  return previous(suite,cwd)
}
