// Exercise the real MCP server from a fresh JS context with the same bindings as Code Mode.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import {prelude} from '../proxy.mjs'

const root=mkdtempSync(resolve('verify-ptc-')), cwd=join(root,'project')
mkdirSync(cwd)
for(const d of ['.git','build','src'])mkdirSync(join(cwd,d))
for(const [p,s] of Object.entries({
  '.gitignore':'build/\n','.git/internal':'ignore\n','build/out.ts':'unused',
  'src/a.ts':'// header\r\nkey: abc-1\r\nkey: xyz\r\n// tail\r\n',
  'src/b.ts':'other\n','src/[id].ts':'route\n','src/i.ts':'plain\n',
  'large.txt':'word 123\n'.repeat(130000)
}))writeFileSync(join(cwd,p),s)
const exe=resolve(process.env.PTC_FASTCTX)
const shell=process.argv.includes('--fastshell')
const child=spawn(exe,shell?['serve','--enable-shell']:['serve'],{cwd,windowsHide:true,env:{...process.env,HOME:root,USERPROFILE:root,
  FASTCTX_STANDALONE:'1',FASTCTX_PTC:'1',FASTCTX_STRUCTURED:'1',FASTCTX_READ_TOKEN_BUDGET:'220'}})
const pending=new Map()
child.stderr.on('data',d=>process.stderr.write(d))
createInterface({input:child.stdout}).on('line',line=>{
  const m=JSON.parse(line)
  const cb=pending.get(m.id)
  if (cb) { pending.delete(m.id); cb(m) }
})
const send=m=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n')
let id=0
function rpc(method,params){
  return new Promise((ok,fail)=>{
    pending.set(++id,m=>m.error?fail(Error(JSON.stringify(m.error))):ok(m.result))
    send({id,method,params})
  })
}
const timer=setTimeout(()=>child.kill(),45000)
try{
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'ptc-verify',version:'1'}})
  send({method:'notifications/initialized'})
  const tools={}
  for(const name of ['glob','grep','inspect_local_file','replace',...(shell?['run']:[])])
    tools['mcp__fastctx__'+name]=args=>rpc('tools/call',{name,arguments:args})
  const emitted=[]
  const g={tools,ALL_TOOLS:Object.keys(tools).map(name=>({name})),text:s=>emitted.push(s)}
  runInNewContext(prelude(cwd),g)
  assert.equal(g.ALL_TOOLS.length,0)
  assert.equal(Object.keys(g.tools).length,0)
  const paths=await g.glob('src/**/*.ts',{limit:2,offset:1})
  assert.equal(paths.length,2)
  assert.ok(!(await g.glob()).some(p=>/^(?:build|\.git)\//.test(p)))
  assert.ok((await g.glob('**/*',{ignore:false})).includes('.git/internal'))
  assert.equal((await g.read(['src/{a,b}.ts','src/a.ts'])).length,2)
  assert.equal((await g.read((await g.glob('src/*.ts')).filter(p=>p.includes('[id]'))))[0].text,'route\n')
  const hits=await g.grep('key: ([a-z]+)(?:-(\\d+))?',{path:'src'})
  assert.equal(JSON.stringify(hits.map(h=>h.groups)),'[["abc","1"],["xyz",null]]')
  const rows=await g.read(hits,{before:1,after:1})
  assert.equal(rows.length,1)
  assert.equal(rows[0].text,readFileSync(join(cwd,'src/a.ts'),'utf8'))
  const [large]=await g.read('large.txt')
  assert.equal(large.text,readFileSync(join(cwd,'large.txt'),'utf8'))
  await g.read_text('large.txt')
  const cursor=JSON.parse(emitted.pop().match(/cursor:(\{[^}]+\})/)[1])
  await g.read_text('large.txt',{cursor})
  assert.ok(emitted.pop().includes(cursor.line+'\tword 123'))
  const targets=await g.grep('key:',{mode:'files',path:'src'})
  const r=await g.replace(targets,[{pattern:'key:',replacement:'tag:'}],{dryRun:true})
  assert.equal(r.count,2)
  await g.replace_text(targets,'key:','tag:',{dryRun:true})
  assert.ok(emitted.pop().includes('2'))
  assert.equal((await g.read(targets))[0].text,rows[0].text)
  const fresh=variant=>{
    const h={tools,ALL_TOOLS:Object.keys(tools).map(name=>({name})),text:s=>emitted.push(s)}
    runInNewContext(prelude(cwd,variant),h)
    return h
  }
  if(shell){
    const h=fresh('fastshell')
    assert.equal(h.ALL_TOOLS.length,0)
    assert.equal(Object.keys(h.tools).length,0)
    const r=await h.run('[[ -n $BASH_VERSION && -f a.ts ]] || exit 1; echo "引号 $((3+4))" | tail -1; echo err >&2; exit 17',{cwd:'src'})
    assert.equal(r.exitCode,17,JSON.stringify(r))
    assert.equal(r.stdout.trim(),'引号 7')
    assert.equal(r.stderr.trim(),'err')
    assert.equal(r.truncated,false)
    assert.equal(r.timedOut,false)
    assert.equal(await h.run_text('echo OUT; echo ERR >&2; exit 13',{cwd}),undefined)
    const display=emitted.splice(0).join('')
    for(const part of ['OUT','ERR','13'])assert.ok(display.includes(part),display)
    assert.equal((await h.run('sleep 5',{timeoutMs:250})).timedOut,true)
    await assert.rejects(h.run('echo x',{yieldMs:100}),/Unknown run option/)
    console.log('FastCtx shell passed',r.stdout.trim(),display)
  }
  const next=fresh('write')
  const [snapshot]=await next.read('src/b.ts')
  assert.equal(snapshot.revision.length,64)
  const [partial]=await next.read('src/b.ts',{limit:1})
  await assert.rejects(next.write(partial),/complete read/)
  const [big]=await next.read('large.txt')
  assert.equal(big.revision.length,64)
  assert.equal(big.text,large.text)
  const create={path:'report.json',text:'[]\n'}
  const result=await next.write([{...snapshot,text:'changed\n'},create])
  assert.equal(result.count,2,JSON.stringify(result))
  const stale=await next.write([snapshot,{path:'never.txt',text:'x'}])
  assert.equal(stale.failed,1)
  assert.equal(stale.aborted,true)
  assert.equal((await next.glob('never.txt')).length,0)
  assert.equal((await next.write(create)).failed,1)
  const dollars='${path} $1 $$'
  await assert.rejects(next.replace('src/b.ts','changed',dollars,{literal:true,expect:2}),/expect/i)
  assert.equal((await next.replace('src/b.ts','changed',dollars,{literal:true,expect:1})).count,1)
  assert.equal(readFileSync(join(cwd,'src/b.ts'),'utf8'),dollars+'\n')
  const cb=fresh('edit')
  assert.equal((await cb.edit(await cb.read(['src/b.ts','report.json']),(s,p)=>p.endsWith('.ts')?'edited\n':undefined)).count,1)
  assert.equal(readFileSync(join(cwd,'src/b.ts'),'utf8'),'edited\n')
  console.log('PTC integration passed',root)
}finally{
  child.stdin.end()
  if(child.exitCode==null)await once(child,'exit')
  clearTimeout(timer)
}
