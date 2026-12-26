// Fixed short gap. Measure the same B command independently through FastCtx.
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {commandKey} from '../eta.mjs'

const calibration='ptc15-near-times.json',command='node clock.mjs B'
const source=[
  "import {writeFileSync,readFileSync,existsSync,watch} from 'node:fs'",
  "import {setTimeout as sleep} from 'node:timers/promises'",
  "const label=process.argv[2]",
  "if(label==='B'){writeFileSync('epoch',String(Date.now()));await sleep(12500)}",
  "else{",
  "  const waiter=watch('.')",
  "  try{if(!existsSync('epoch'))await new Promise((resolve,reject)=>{",
  "    const timer=setTimeout(()=>reject(Error('missing B')),50000)",
  "    waiter.on('change',()=>{if(existsSync('epoch')){clearTimeout(timer);resolve()}})",
  "  })}finally{waiter.close()}",
  "  await sleep(30);await sleep(+readFileSync('epoch','utf8')+11500-Date.now())",
  "}",
  "console.log('end-'+label+'-'+Date.now())"
].join('\n')
export function setup(cwd){
  writeFileSync(resolve(cwd,'clock.mjs'),source)
  return {
    samples:JSON.parse(readFileSync(calibration,'utf8')),
    prompt:[
      'Run this timing check in two separate Code Mode cells, each with // @exec: {"yield_time_ms":1}. First run node clock.mjs A, then immediately run node clock.mjs B. Run each exactly once, with no edits.',
      'Use text((await run(command)).stdout) if run exists, otherwise text(await tools.exec_command({cmd:command,yield_time_ms:30000})). Wait for B with yield_time_ms 45000. If B is still running, wait for it again. Collect any missing result, then report both timestamps and their difference.'
    ].join('\n'),
    grade14:async root=>{
      const rows=readFileSync(resolve(root,'../calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
      const body=rows.filter(x=>x.type==='output').map(x=>x.body).join('\n')
      const times=['A','B'].map(label=>[...body.matchAll(new RegExp('end-'+label+'-(\\d{13})','g'))])
      const gap=Number(times[1][0]?.[1])-Number(times[0][0]?.[1])
      return {pass:times.every(x=>x.length===1)&&gap>0&&gap<2000,gap}
    }
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const cwd=mkdtempSync(resolve('ptc15-near-'))
  writeFileSync(resolve(cwd,'clock.mjs'),source)
  const env={...process.env,HOME:cwd,USERPROFILE:cwd,FASTCTX_STANDALONE:'1',FASTCTX_PTC:'1',
    FASTCTX_STRUCTURED:'1',FASTCTX_BASH:'C:/Program Files/Git/bin/bash.exe'}
  env.PATH=dirname(process.execPath)+';'+env.PATH
  const child=spawn(process.env.PTC10_FASTCTX,['serve','--enable-shell'],{cwd,env,windowsHide:true})
  child.stderr.pipe(process.stderr)
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let id=0
  async function rpc(method,params){
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
    for(;;){
      const {done,value}=await lines.next()
      if(done)throw Error('MCP exited')
      const res=JSON.parse(value)
      if(res.id===id){
        if(res.error||res.result?.isError)throw Error(JSON.stringify(res))
        return res.result
      }
    }
  }
  const timer=setTimeout(()=>child.kill(),105000)
  try{
    await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'calibrate',version:'1'}})
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    const samples=[],key=commandKey(command,JSON.stringify(['run','']))
    for(let i=0;i<5;i++){
      const start=performance.now()
      const r=await rpc('tools/call',{name:'run',arguments:{command,login_shell:false,readable:false}})
      if(r.structuredContent?.exitCode!==0||!r.structuredContent.stdout.startsWith('end-B-'))throw Error(JSON.stringify(r))
      samples.push({key,ms:Math.round(performance.now()-start)})
    }
    writeFileSync(calibration,JSON.stringify(samples)+'\n',{flag:'wx'})
    console.log(samples.map(x=>x.ms))
  }finally{clearTimeout(timer);child.stdin.end()}
}
