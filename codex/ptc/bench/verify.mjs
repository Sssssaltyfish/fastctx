// Exercise the real MCP server from a fresh JS context with the same bindings as Code Mode.
import {spawn,execFileSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,renameSync} from 'node:fs'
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
const ablation=process.argv.includes('--study10')
const overview=ablation||process.argv.includes('--overview')
const exe=resolve(ablation?process.env.PTC10_FASTCTX:overview?process.env.PTC9_FASTCTX??process.env.PTC_FASTCTX:process.env.PTC_FASTCTX)
const shell=overview||process.argv.includes('--fastshell')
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
const timer=setTimeout(()=>child.kill(),ablation?90000:45000)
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
  if(ablation){
    const names=['run','run_text','read','read_text','write','tree_text','glob','glob_text','grep','grep_text','replace','replace_text','jq']
    for(const [arm,n] of [['run',1],['shell',2],['io',5],['complete',13]]){
      const h=fresh(arm)
      assert.deepEqual(names.filter(k=>typeof h[k]==='function'),names.slice(0,n),arm)
      assert.equal(h.ALL_TOOLS.length,0)
      assert.equal(Object.keys(h.tools).length,0)
    }
    const io=fresh('io'),full=fresh('complete')
    await io.read_text(['src/a.ts','src/b.ts'],{maxTokens:80})
    const sample=emitted.pop()
    assert.ok(sample.includes('abc-1')&&sample.includes('other'),sample)
    await full.glob_text('src/*',{maxTokens:80})
    assert.match(emitted.pop(),/a\.ts/)
    await full.grep_text('key:',{path:'src',maxTokens:100})
    assert.match(emitted.pop(),/abc-1/)
    await full.replace_text('src/a.ts','key:','changed:',{dryRun:true,maxTokens:16})
    assert.match(emitted.pop(),/2/)
    await full.tree_text('src',{maxTokens:80})
    assert.match(emitted.pop(),/b\.ts/)
    await assert.rejects(full.replace_text('src/a.ts','key:','oops',{maxTokens:2}),/maxTokens/)
    assert.equal((await io.read('src/a.ts'))[0].text,rows[0].text)
    const [bounded]=await io.read('src/i.ts',{limit:1000})
    assert.equal((await io.write({...bounded,text:'replacement\n'})).count,1)
    assert.equal((await io.write(bounded)).failed,1)
  }
  if(shell){
    const h=fresh(ablation?'complete':overview?'overview':'fastshell')
    if(overview){
      await h.tree_text()
      const tree=emitted.pop()
      assert.match(tree,/src\//)
      assert.ok(!tree.includes('build/')&&!tree.includes('.git/'))
      // Move the mock metadata outside this disposable checkout before testing real Git.
      renameSync(join(cwd,'.git'),join(root,'mock-git'))
      await h.tree_text()
      assert.match(emitted.pop(),/not a git repository/)
      const git=(...args)=>execFileSync('git',args,{cwd,windowsHide:true})
      git('init','-q')
      git('add','.')
      git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Snapshot')
      await h.tree_text()
      const clean=emitted.pop()
      assert.match(clean,/git clean/)
      assert.match(clean,/AGENTS\.md 0/)
      writeFileSync(join(cwd,'src','AGENTS.md'),'Use src for library code.\n')
      await h.tree_text('src')
      const dirty=emitted.pop()
      assert.match(dirty,/a\.ts/)
      assert.match(dirty,/\?\? AGENTS\.md/)
      console.log('tree',clean,dirty)
      await h.run_text('seq 1 5000; echo END',{maxTokens:60})
      const tail=emitted.pop()
      assert.match(tail,/END[\s\S]*exited 0/)
      assert.ok(tail.length<400)
      await h.run_text('for i in {1..72};do echo "warning: in the working copy of \'file$i\', LF will be replaced by CRLF the next time Git touches it";done; echo END')
      assert.match(emitted.pop(),/72 Git LF -> CRLF warnings[\s\S]*END/)
      await assert.rejects(h.run('echo NO',{maxTokens:30}),/Unknown run option/)
      await assert.rejects(h.run_text('echo NO',{maxTokens:1}),/maxTokens/)
    }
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
  const [partial]=await next.read('src/a.ts',{limit:1})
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
