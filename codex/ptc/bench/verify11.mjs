// Test the Code Mode surface and forwarding in fresh isolates, without a model or server.
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {prelude} from '../proxy.mjs'
import {guideFor,strip} from './wire.mjs'

const io=['run','run_text','read','read_text','write']
const extra=['tree_text','glob','glob_text','grep','grep_text','replace','replace_text','jq']
const tree=[...io,'tree_text'], search=[...tree,'grep','grep_text']
const prefix='mcp__fastctx__', cwd='C:/fixture', path=cwd+'/a.json'
const line='- mcp__fastctx: Local-file tools: inspect (max 32 text ranges), search, replace. Bash and background jobs.\n'
const plain=value=>JSON.parse(JSON.stringify(value))
for (const [variant,names] of Object.entries({io,complete:[...io,...extra],lean:io,tree,search,deferred:io,hits:[...io,'grep']})){
  const body={input:[{role:'developer',content:[{text:line+guideFor(variant)}]}]}
  assert.deepEqual(strip(body,variant,true).names,names)
  assert.equal(body.input[0].content[0].text,guideFor(variant))
  const calls=[],printed=[]
  const tools={exec_command:async ({cmd})=>{
    assert.deepEqual(JSON.parse(cmd.split('\n')[1]),['-acM','--','.','a.json'])
    return {output:'2\n1\n#',exit_code:0}
  }}
  const results={
    run:{stdout:'ok',stderr:'',exitCode:0,timedOut:false,truncated:false},
    inspect_local_file:{files:[{path,offset:1,text:'1',revision:'r1'}]},
    grep:{matches:[{path,line:1,text:'1'}]},glob:{files:[path]},
    replace:{count:1,fileCount:1,failed:0}
  }
  for (const [name,structuredContent] of Object.entries(results))tools[prefix+name]=async args=>{
    calls.push([name,plain(args)])
    return args.readable?{content:[{type:'text',text:'printed'}]}:{structuredContent}
  }
  const g={tools,text:s=>printed.push(s),ALL_TOOLS:Object.keys(tools).map(name=>({name,description:name}))}
  const initial=Object.keys(g)
  runInNewContext(prelude(cwd,variant),g)
  assert.deepEqual(Object.keys(g).filter(k=>!initial.includes(k)).sort(),[...names].sort(),variant)
  const exposed=['exec_command',...(variant==='deferred'?extra:[])].sort()
  assert.deepEqual(Object.keys(g.tools).sort(),exposed)
  assert.deepEqual(Array.from(g.ALL_TOOLS,t=>t.name).sort(),exposed)
  assert.ok(g.ALL_TOOLS.every(t=>t.description&&!t.description.includes(prefix)))
  assert.deepEqual(plain(await g.run('echo ok')),results.run)
  await g.run_text('echo ok',{maxTokens:24})
  assert.equal(calls.pop()[1].max_tokens,24)
  const cursor={index:1,line:2,round:3}
  await g.read_text('*.json',{cursor,maxTokens:36})
  assert.deepEqual(calls.pop()[1],{select:['*.json'],cursor,max_tokens:36,readable:true})
  const [row]=await g.read('*.json')
  await g.write({...row,text:'2'})
  assert.deepEqual(calls.pop()[1].changes,[{path:'a.json',text:'2',revision:'r1'}])
  const helpers=variant==='deferred'?g.tools:g
  if(helpers.tree_text){
    await helpers.tree_text('src',{maxTokens:42})
    assert.deepEqual(calls.pop()[1],{pattern:['**/*'],path:'src',tree:true,max_tokens:42,readable:true})
  }
  if(helpers.grep){
    await g.read(await helpers.grep('1'),{before:2,after:1})
    assert.deepEqual(calls.pop()[1],{select:[{path:'a.json',line:1}],before:2,after:1,readable:false})
    if(variant==='hits'){
      assert.equal(helpers.grep_text,undefined)
      await g.read_text(await g.grep('1',{glob:'**/*.go'}),{before:1,after:2,maxTokens:64})
      assert.deepEqual(calls.at(-2)[1].glob,['**/*.go'])
      assert.deepEqual(calls.at(-1)[1].select,[{path:'a.json',line:1}])
    }else await helpers.grep_text('1',{maxTokens:64})
    assert.equal(calls.pop()[1].max_tokens,64)
  }
  if(helpers.jq){
    assert.deepEqual(plain(await helpers.jq('.','*.json')),[1])
    await helpers.glob_text('*.json',{maxTokens:72})
    assert.equal(calls.pop()[1].max_tokens,72)
    assert.equal((await helpers.replace('a.json','1','2',{dryRun:true})).count,1)
    await helpers.replace_text('a.json','1','2',{maxTokens:88,dryRun:true})
    assert.equal(calls.pop()[1].max_tokens,88)
  }
  assert.ok(printed.length>=2&&printed.every(s=>s==='printed\n'))
}
console.log('Study 11 declarations, visibility, discovery and forwarding passed.')
