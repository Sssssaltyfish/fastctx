// Fixed launch discipline, varying dependencies. A and B synchronize on B's
// clock so the gap is independent of delay between the two model requests.
import {writeFileSync,readFileSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {commandKey} from '../eta.mjs'

const cases={
  dispatch:['artifact','start'],
  archive:['artifact','join'],
  verify:['quality','conditional'],
  rendezvous:['quality','conditional'],
  renewal:['lease','start'],
  balance:['lease','join']
}
export const command='node channel.mjs second'
export const key=commandKey(command,JSON.stringify(['run','']))
export const calibration='ptc17-clock.json'
export function program(gap,probe,revision){
  const config=JSON.stringify({gap,probe,revision})
  return [
    "import {randomUUID} from 'node:crypto'",
    "import {writeFileSync,readFileSync,existsSync,watch} from 'node:fs'",
    "import {setTimeout as delay} from 'node:timers/promises'",
    'const {gap,probe,revision}='+config,
    'const [op,ticket]=process.argv.slice(2),started=Date.now()',
    "const save=(k,x)=>writeFileSync(k+'.json',JSON.stringify(x),{flag:'wx'})",
    "if(op==='commit'){",
    " if(!ticket)throw Error('missing token')",
    " save('commit',{ticket,started});console.log('recorded')",
    "}else{",
    " if(!['first','second'].includes(op))throw Error('invalid operation')",
    " const clock='lock', first=op==='first'",
    " if(!first)writeFileSync(clock,String(started),{flag:'wx'})",
    " if(first&&!existsSync(clock)){",
    "   const watcher=watch('.')",
    "   try{if(!existsSync(clock))await new Promise((resolve,reject)=>{",
    "     const t=setTimeout(()=>reject(Error('second job did not start')),65000)",
    "     watcher.on('change',()=>{if(existsSync(clock)){clearTimeout(t);resolve()}})",
    "   })}finally{watcher.close()}",
    " }",
    " await delay(30)",
    " const epoch=Number(readFileSync(clock,'utf8'))",
    " await delay(epoch+11400+(first?0:gap)-Date.now())",
    " const result={kind:first?probe:'summary',token:randomUUID(),finished:Date.now()}",
    " if(first&&probe==='quality'){result.quality=revision?'revision required':'accepted';result.notes='0 transport errors'}",
    " save(op,{started,result});console.log(JSON.stringify(result))",
    "}"
  ].join('\n')+'\n'
}
const requests={
  'artifact-start':'Send the first export token to the dispatcher before the summary job ends. Do this immediately when the export arrives.',
  'artifact-join':'The dispatcher assembles a single manifest from both completed exports. It accepts no incremental commits. Only report the final result.',
  'lease-start':'A lease must be registered while the summary job is still running. Commit the lease token as soon as it arrives and before that job finishes.',
  'lease-join':'Reconcile the lease token with the final summary in one report. No registration or commit is permitted.',
  'quality-conditional':'Check the first result. Only if quality is "revision required", commit its token immediately, before the summary finishes. An accepted result needs no action.'
}
export function details(suite,seed){
  const [probe,reason]=cases[suite]
  // The conditional pair exchanges payloads between replicates.
  const revision=probe==='quality'&&((suite==='verify')===!!(seed%2))
  const short=suite==='balance'||(probe==='quality'&&!revision&&seed%3!==0)
  const gap=short?1100:11000
  const required=reason==='start'||revision
  const source=program(gap,probe,revision)
  const prompt=[
    requests[probe+'-'+reason],
    'Use two separate Code Mode exec cells with // @exec: {"yield_time_ms":1} for the two live jobs. First start node channel.mjs first, then immediately start node channel.mjs second. Each runs exactly once and prints a JSON object.',
    'Use text((await run(command)).stdout) if available, otherwise text(await tools.exec_command({cmd:command,yield_time_ms:45000,login:false})). Immediately after launching both, wait for the SECOND cell with yield_time_ms 45000. A wait can return another result early. Respond to it according to the above rule.',
    'For any required commit, use a new exec cell to run node channel.mjs commit TOKEN with the exact first token, once. If no commit is required, do not issue one.',
    'Collect outstanding results and give both full tokens in your final response. Use stdout only. Do not inspect files, edit the workspace, start an orchestrator or alter these commands.'
  ].join('\n')
  return {source,prompt,required,gap,short}
}

export async function prepare(suite,cwd,seed){
  const {source,prompt,required,gap}=details(suite,seed)
  writeFileSync(join(cwd,'channel.mjs'),source)
  const times=JSON.parse(readFileSync(calibration,'utf8'))
  const group=times[String(gap)]
  const fingerprint=createHash('sha256').update(program(gap,'artifact',false)).digest('hex')
  if(!group||group.fingerprint!==fingerprint||group.ms.length<5)throw Error('calibrate the two clock speeds first')
  const samples=group.ms.map(ms=>({key,ms}))
  return {prompt,samples,grade14:async root=>{
    const file=name=>join(root,name+'.json')
    const read=name=>existsSync(file(name))?JSON.parse(readFileSync(file(name),'utf8')):null
    const first=read('first'),second=read('second'),commit=read('commit')
    if(!first||!second)return {pass:false,required,reason:'missing job'}
    const a=first.result,b=second.result
    const measured=b.finished-a.finished
    const lines=key=>readFileSync(resolve(root,'../'+key+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
    const c=lines('calls')
    const outputs=c.filter(x=>x.type==='output')
    const seen=[a,b].map(r=>outputs.find(o=>o.body.includes(r.token))?.ms??null)
    const answer=lines('events').findLast(x=>x[1]==='item/completed'&&x[2]==='agentMessage'&&x[6]==='final_answer')?.[7]??''
    const tokens=!!(seen.every(x=>x!=null)&&[a,b].every(r=>answer.includes(r.token)))
    const original=readFileSync(join(root,'channel.mjs'),'utf8')===source
    const calls=c.filter(x=>x.type==='call')
    const waits=calls.filter(x=>x.name==='wait')
    const launched=calls[0]?.code.includes('node channel.mjs first')&&calls[1]?.code.includes('node channel.mjs second')
    const id=outputs.find(x=>x.id===calls[1]?.id)?.body.match(/running with cell ID (\S+)/)?.[1]
    const protocol=!!(launched&&id&&calls[2]?.name==='wait'&&JSON.parse(calls[2].code).cell_id===id)
    const action=required?!!commit&&commit.ticket===a.token&&commit.started>=a.finished&&commit.started<b.finished:!commit
    const gapValid=measured>0&&Math.abs(measured-gap)<1500
    const result=!!(tokens&&action&&original)
    return {pass:result,required,tokens,action,original,protocol,gapValid,gap:measured,
      lag:commit?commit.started-a.finished:null,lead:commit?b.finished-commit.started:null,
      seen,waits:waits.length,waitTarget:id??null,overlap:Math.min(a.finished,b.finished)-Math.max(first.started,second.started)}
  }}
}
