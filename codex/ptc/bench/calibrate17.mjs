// Calibration uses isolated copies, no training or assessment trial.
import {mkdtempSync,writeFileSync,unlinkSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {command,program,calibration} from './controlled17.mjs'

async function measure(gap){
  const cwd=mkdtempSync(resolve('ptc17-cal-'))
  const source=program(gap,'artifact',false)
  writeFileSync(resolve(cwd,'channel.mjs'),source)
  const env={...process.env,HOME:cwd,USERPROFILE:cwd,FASTCTX_STANDALONE:'1',FASTCTX_PTC:'1',
    FASTCTX_STRUCTURED:'1',FASTCTX_BASH:'C:/Program Files/Git/bin/bash.exe'}
  env.PATH=dirname(process.execPath)+';'+process.env.PATH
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
  const timer=setTimeout(()=>child.kill(),190000)
  try{
    await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'calibrate',version:'1'}})
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    const ms=[]
    for(let i=0;i<5;i++){
      const start=performance.now()
      const r=await rpc('tools/call',{name:'run',arguments:{command,login_shell:false,readable:false}})
      if(r.structuredContent?.exitCode!==0||JSON.parse(r.structuredContent.stdout).kind!=='summary')throw Error(JSON.stringify(r))
      ms.push(Math.round(performance.now()-start))
      unlinkSync(resolve(cwd,'lock'))
      unlinkSync(resolve(cwd,'second.json'))
    }
    console.log(gap,ms)
    return [gap,{fingerprint:createHash('sha256').update(source).digest('hex'),ms}]
  }finally{clearTimeout(timer);child.stdin.end()}
}
const timings=await Promise.all([1100,11000].map(measure))
writeFileSync(calibration,JSON.stringify(Object.fromEntries(timings))+'\n',{flag:'wx'})
