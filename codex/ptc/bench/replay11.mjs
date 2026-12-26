// Fixed source comparisons are separate from spontaneous agent choices.
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,mkdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {createInterface} from 'node:readline'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import {prelude} from '../proxy.mjs'
import {instance} from './pro11.mjs'

const root=mkdtempSync(resolve('replay11-')),cwd=join(root,'navidrome')
mkdirSync(cwd)
instance('singleton').setup(cwd)
const child=spawn(process.env.PTC10_FASTCTX,['serve','--enable-shell'],{
  cwd,windowsHide:true,env:{...process.env,USERPROFILE:root,HOME:root,FASTCTX_STANDALONE:'1',
    FASTCTX_PTC:'1',FASTCTX_STRUCTURED:'1',FASTCTX_BASH:'C:/Program Files/Git/bin/bash.exe'}
})
const pending=new Map()
let id=0
function rpc(method,params){
  return new Promise((resolve,reject)=>{
    pending.set(++id,{resolve,reject})
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
}
child.once('exit',()=>{for(const {reject} of pending.values())reject(Error('MCP exited'))})
child.stderr.pipe(process.stderr)
createInterface({input:child.stdout}).on('line',line=>{
  const m=JSON.parse(line),cb=pending.get(m.id)
  if(!cb)return
  pending.delete(m.id)
  if(m.error)cb.reject(Error(JSON.stringify(m.error)))
  else cb.resolve(m.result)
})
const timer=setTimeout(()=>child.kill(),150000)
try{
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'replay',version:'1'}})
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  const tools={}
  for(const name of ['run','glob','inspect_local_file','grep','replace'])
    tools['mcp__fastctx__'+name]=args=>rpc('tools/call',{name,arguments:args})
  const emitted=[]
  function context(variant){
    const g={tools:{...tools},ALL_TOOLS:Object.keys(tools).map(name=>({name})),text:s=>emitted.push(s)}
    runInNewContext(prelude(cwd,variant),g)
    return g
  }
  const g=context('search')
  const short=process.argv.includes('--hits')?context('hits'):null
  const rows=[]
  for(const [path,expected] of [['core',1],['utils/singleton',6],['server',1]]){
    const pattern='singleton.Get'
    const rg='rg -n '+pattern+' '+path
    const raw=await g.run(rg)
    assert.equal(raw.exitCode,0,raw.stderr)
    const hits=await g.grep(pattern,{path})
    assert.equal(hits.length,expected)
    if(short){
      assert.equal(short.grep_text,undefined)
      const matches=await short.grep(pattern,{path,glob:'**/*.go'})
      assert.deepEqual(JSON.parse(JSON.stringify(matches)),JSON.parse(JSON.stringify(hits)))
      const windows=await short.read(matches,{before:1,after:3})
      assert.ok(windows.length&&windows.every(row=>!row.revision))
      for(const hit of matches)assert.ok(windows.some(w=>w.path===hit.path&&w.text.includes(hit.text)))
      emitted.length=0
      await short.read_text(matches,{before:1,after:3,maxTokens:800})
      assert.ok(emitted.join('').includes(pattern))
      console.log('hits',path,matches.length,'windows',windows.length)
    }
    const norm=s=>s.replaceAll('\\','/')
    assert.deepEqual(Array.from(hits,h=>norm(h.path)+':'+h.line+':'+h.text).sort(),raw.stdout.trimEnd().split(/\r?\n/).map(norm).sort())
    for(const code of ['await run_text("'+rg+'")','await grep_text("'+pattern+'",{path:"'+path+'"})']){
      emitted.length=0
      await runInNewContext('(async()=>{'+code+'})()',g)
      const output=emitted.join('')
      assert.equal(output.split('singleton.Get').length-1,expected)
      rows.push([code,output])
    }
  }
  const counts=execFileSync(process.env.PTC_COUNTER,[],{input:rows.flat().join('\0'),encoding:'utf8'}).trim().split(/\s+/).map(Number)
  for(const [i,[code]] of rows.entries())console.log(code,counts[i*2],counts[i*2+1])
}finally{clearTimeout(timer);child.stdin.end()}
