import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,appendFileSync,existsSync,symlinkSync,unlinkSync} from 'node:fs'
import {spawn,spawnSync} from 'node:child_process'
import {join,basename,dirname} from 'node:path'
const variant=process.argv.find(v=>v.startsWith('--case='))?.slice(7)
const suite=process.argv.find(v=>v.startsWith('--suite='))?.slice(8)??'ledger'
const twelfth=process.env.PTC_STUDY==='12'
const eleventh=process.env.PTC_STUDY==='11'||(twelfth&&['cache','singleton','criteria'].includes(suite))
const seventeen=process.env.PTC_STUDY==='17'
const seed=Number(process.env.PTC17_SEED??1)
const fifteen=seventeen||process.env.PTC_STUDY==='15'
const fourteen=fifteen||process.env.PTC_STUDY==='14'
const tenth=fourteen||twelfth||eleventh||process.env.PTC_STUDY==='10'
const ordinary=tenth
const ninth=tenth||process.env.PTC_STUDY==='9'
const isolated=ninth||process.env.PTC_STUDY==='8'
const library=suite==='clearing'
if(!fourteen)assert.ok((eleventh?['cache','singleton','criteria']:['ledger','routes','trace','audit','large','search','parcel','clearing','cohort']).includes(suite))
if(seventeen){
  const {arms,suites}=await import('./study17.mjs')
  assert.ok(arms.includes(variant)&&suites.includes(suite))
}else if(fifteen)assert.ok(['none','pre','lean','collect','bg','adaptive'].includes(variant)&&['signal','relay','inproc','join','idle','near','scheme','sqlglot'].includes(suite))
else if(fourteen)assert.ok(['none','pre','lean','collect','progress','eta','parallel'].includes(variant)&&['scheme','sqlglot','flows','wake','overlap'].includes(suite))
else if(twelfth)assert.ok(['none','pre','io','lean','hits','deferred'].includes(variant)&&['cache','singleton','criteria','parcel','cohort','clearing'].includes(suite))
else if(eleventh)assert.ok(['none','pre','lean','tree','search','deferred','complete'].includes(variant))
else if(tenth)assert.ok(['none','pre','run','shell','io','complete'].includes(variant)&&['clearing','cohort','parcel'].includes(suite))
else if(ninth)assert.ok(['none','pre','batchread','overview'].includes(variant))
else if(isolated)assert.ok(['none','pre','fastshell','batchread'].includes(variant))
if(suite==='parcel'||variant==='batchread')assert.ok(isolated,'requires study 8 or later')
if(library||suite==='cohort'||variant==='overview')assert.ok(ninth,'requires study 9')
const {fixture,tasks,check,extraCheck,setup,oracle}=fourteen?{}:eleventh?(await import('./pro11.mjs')).instance(suite):await import('./'+suite+'.mjs')
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import http from 'node:http'
import {once} from 'node:events'
import {zstdDecompressSync} from 'node:zlib'
import {forward,strip,guideFor} from './wire.mjs'
import {createWakeHost} from '../wake.mjs'
import {setTimeout as delay} from 'node:timers/promises'
const catalog=process.argv.includes('--catalog')
const timing=process.argv.includes('--timing')
const shellProbe=process.argv.includes('--shell-probe')
let timingStep=0
if(timing)assert.ok(!catalog&&suite==='trace'&&variant==='jq')
if(shellProbe)assert.ok(!catalog&&!timing&&suite==='trace'&&variant==='bash')
if(catalog||shellProbe)process.env.CPA_API_KEY='local-probe-only'
const root=mkdtempSync(join(process.cwd(),seventeen?'trial17-':fifteen?'trial15-':fourteen?'trial14-':twelfth?'trial12-':eleventh?'trial11-':tenth?'trial10-':ninth?'trial9-':isolated?'trial8-':'trial3-'+suite+'-'+variant+'-')),home=join(root,'user'),profile=join(home,'.codex'),cwd=join(root,fourteen?'project':eleventh?'navidrome':'storefront')
const tmp={HOME:home,USERPROFILE:home,LOCALAPPDATA:join(home,'local'),APPDATA:join(home,'roaming'),CODEX_HOME:profile,FASTCTX_TEST_BUILD_ID:randomUUID().slice(0,12),FASTCTX_TEST_RUNTIME_IDLE_MS:'1000',FASTCTX_LAZY_SHARED:'1'}
import {proxy,prelude} from '../proxy.mjs'
const cli=join(process.env.USERPROFILE,'.cargo','bin',ordinary?'codex.exe':'openai-codex.exe').replaceAll('\\','/')
const host=process.env.CODE_MODE_HOST
assert.ok(existsSync(cli)&&existsSync(host),'need '+cli+' and CODE_MODE_HOST')
const upstream=variant==='upstream',pre=variant!=='none'&&!upstream, lab=catalog?'catalog':'bench'
const fastshell=tenth?pre&&variant!=='pre':['fastshell','batchread','overview'].includes(variant)
if(!tenth)assert.ok(['none','pre','old','core','text','full','rules','write','edit','jq','rg','upstream','neutral','short','bash','named','compact','fastshell','batchread','overview'].includes(variant))
const exe=upstream?join(process.env.USERPROFILE,'.fastctx','bin','fastctx.exe'):['pre','old'].includes(variant)?process.env.OLD_FASTCTX:tenth?process.env.PTC10_FASTCTX:variant==='overview'?process.env.PTC9_FASTCTX:process.env.PTC_FASTCTX
if(upstream)delete tmp.FASTCTX_LAZY_SHARED
if(pre)assert.ok(existsSync(exe),'missing FastCtx binary')
if(pre&&!['pre','old'].includes(variant))tmp.FASTCTX_PTC='1'
tmp.FASTCTX_BASH='C:/Program Files/Git/bin/bash.exe'
if(fastshell||variant==='bash')assert.ok(existsSync(tmp.FASTCTX_BASH),'Git Bash not installed')
console.log(basename(root),fourteen?suite:tasks[0])
for(const dir of [profile,join(home,'.fastctx'),tmp.LOCALAPPDATA,tmp.APPDATA,cwd,...(eleventh||fourteen?[]:[join(cwd,'src'),join(cwd,'test')])])mkdirSync(dir,{recursive:true})
const data=seventeen?await (await import('./study17.mjs')).prepare(suite,cwd,seed)
  :fourteen?await (await import(fifteen?'./study15.mjs':'./study14.mjs')).prepare(suite,cwd,variant):null
if(seventeen)writeFileSync(join(root,'prompt.txt'),data.prompt)
const prompts=fourteen?[data.prompt]:tasks
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/CODEX|HAPI|CHATGPT|OPENAI|KEY|TOKEN|SECRET|AUTH|PASSWORD|BROWSER_USE|FASTCTX/i.test(k)))
// Seeds, model paths and the batch configuration belong to the harness.
if(seventeen)for(const key of Object.keys(env))if(/^PTC(?:\d+)?_/i.test(key))delete env[key]
env.PATH=[process.execPath.slice(0,process.execPath.lastIndexOf('\\')),...Object.entries(env).filter(([k])=>k.toLowerCase()==='path').map(([,v])=>v)].join(';')
delete env.Path
if(fourteen&&data.python)env.PATH=data.python+';'+env.PATH
function sync(command,args,overrides={}){
 const p=spawnSync(command,args,{encoding:'utf8',cwd,env,windowsHide:true,...overrides})
 if(p.status!==0)throw Error([p.error,p.status,p.stderr?.slice(-600),p.stdout?.slice(-350)].join(' '))
 return p.stdout
}
const bounded=fourteen&&process.env.PTC14_LIMITS!=='0'
const guide=guideFor(seventeen&&fastshell?'bg':variant,bounded)
const files=eleventh||fourteen?{}:fixture(isolated?'':guide)
if(isolated)delete files['AGENTS.md']
for(const [name,data] of Object.entries(files)){
 mkdirSync(dirname(join(cwd,name)),{recursive:true})
 writeFileSync(join(cwd,name),data)
}
if(setup)await setup(cwd)
const git=(...args)=>sync('git',['-c','core.autocrlf=false',...args])
if(!eleventh&&(!fourteen||!existsSync(join(cwd,'.git')))){git('init','-q');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','Initial checkout')}
function validate(stage,orig='[]'){
 const script='await ('+check.toString()+')('+stage+(extraCheck?','+extraCheck.toString():'')+')'
 return JSON.parse(sync(process.execPath,['--input-type=module','-e',script,orig]))
}
const original=eleventh||fourteen?null:JSON.stringify(oracle?oracle():validate(0))
if(!eleventh&&!fourteen){
console.log('before',validate(tasks.length,original))
console.log('baseline',sync(process.execPath,['--test']).split('\n').filter(l=>/pass|fail/.test(l)))
}
if(!process.argv.includes('--live'))process.exit(0)
const start=Date.now()
const log=(...args)=>{const record=[((Date.now()-start)/1000).toFixed(seventeen?3:1),...args];appendFileSync(join(root,'events.jsonl'),JSON.stringify(record)+'\n');if(args[0]!=='item/started')console.log(JSON.stringify(record).slice(0,240))}
log('variant',variant,suite)
if(seventeen)log('seed',seed)
if(ordinary)log('ordinary',true)
if(isolated){
 assert.ok(!existsSync(join(cwd,'AGENTS.md')))
 log('project',git('rev-parse','HEAD^{tree}').trim(),git('ls-files','-z').split('\0').length-1)
 writeFileSync(join(root,'guide.md'),guide)
}
Object.assign(env,tmp,{NO_PROXY:'localhost,127.0.0.1',CODEX_CLI_PATH:cli,FASTCTX_STRUCTURED:'1'})
if(upstream){
  delete env.FASTCTX_STRUCTURED
  const version=sync(exe,['--version']).trim()
  log('upstreamVersion',version)
  assert.equal(version,'fastctx 0.2.6')
}
let provider=ordinary?'':readFileSync(join(process.env.USERPROFILE,'.codex','openai-codex.config.toml'),'utf8').split('[agents.')[0].replace('"xhigh"','"medium"')
let local,summary
const localKey=randomUUID()
const pendingReview=new Set()
if(!ordinary){
const endpoint=new URL(provider.match(/^base_url\s*=\s*"([^"]+)"/m)[1].replace(/\/$/,'')+'/responses')
assert.equal(endpoint.protocol,'https:')
assert.ok(process.env.CPA_API_KEY)
{
 local=http.createServer(async(req,res)=>{
  try{
  if(req.headers.authorization!=='Bearer '+localKey){res.writeHead(403).end();return}
  if(req.method!=='POST'||!req.url.endsWith('/responses')){res.writeHead(404).end();return}
  const chunks=[]
  for await(const chunk of req)chunks.push(chunk)
  const buf=Buffer.concat(chunks)
  const body=JSON.parse((req.headers['content-encoding']==='zstd'?zstdDecompressSync(buf):buf).toString())
  // Independent reviewer requests do not contain the task's tools or AGENTS declaration.
  // Forward to the configured provider unchanged. Never substitute a local decision.
  const mainHeader=body.input.some(x=>['developer','system'].includes(x.role)&&Array.isArray(x.content)&&x.content.some(b=>b.text?.includes('- mcp__fastctx: Local-file tools: inspect')))
  if((timing||shellProbe)&&!mainHeader){res.writeHead(400).end('Read-only probe does not handle reviews');return}
  if(!catalog&&!mainHeader&&pendingReview.size&&!(upstream&&JSON.stringify(body.tools).includes('mcp__fastctx'))){
    log('auxiliary',body.model)
    return forward(body,endpoint,process.env.CPA_API_KEY,res,(k,v)=>log('aux-'+k,v))
  }
  const audit=strip(body,variant,isolated)
  log('wire',audit)
  if(timing||shellProbe){
    const code=shellProbe?[
      'text(await tools.exec_command({cmd:"git --version"}))',
      'text(await run(\'echo "$BASH_VERSION"; uname -s; echo probe | tail -1\'))',
      'await run_text("echo run_text; exit 17")',
      `text(await tools.exec_command({cmd:"& 'C:/Program Files/Git/usr/bin/bash.exe' --noprofile --norc -c 'echo direct'; exit $LASTEXITCODE"}))`
    ][timingStep++]:[
      'text((await run("git status --short")).exitCode);text((await read("README.md")).length)',
      ...[false,true,true,false].map(parallel=>{
        const a='run("Start-Sleep -Milliseconds 900; Write-Output first")'
        const b='run("Start-Sleep -Milliseconds 900; Write-Output second")'
        return 'const data='+(parallel?'await Promise.all(['+a+','+b+'])':'[await '+a+',await '+b+']')+';text(data)'
      }),
      'text((await Promise.all([glob("**/*"),read("README.md"),grep("handler",{mode:"files"})])).map(a=>a.length))'
    ][timingStep++]
    const id='resp_'+randomUUID()
    const item=code?{type:'custom_tool_call',name:'exec',input:code,call_id:'call_'+timingStep,id:'ctc_'+timingStep}:{type:'message',role:'assistant',id:'msg_'+randomUUID(),content:[{type:'output_text',text:'done'}]}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    const emit=(type,fields)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n')
    emit('response.created',{response:{id,status:'in_progress',output:[]}})
    emit('response.output_item.done',{output_index:0,item})
    emit('response.completed',{response:{id,status:'completed',output:[item]}})
    res.end();return
  }
  if(!catalog)return forward(body,endpoint,process.env.CPA_API_KEY,res,log)
  const all=JSON.stringify(body),tools=JSON.stringify(body.tools??[])
  console.log('catalog-context',all.match(/.{0,75}mcp__fastctx.{0,150}/)?.[0],all.match(/.{0,45}inspect_local_file.{0,85}/)?.[0])
  summary={variant,toolsBytes:Buffer.byteLength(tools),names:[...new Set(all.match(/mcp__fastctx__\w+/g)??[])],schemaInTools:/mcp__fastctx|inspect_local_file|FASTCTX_STRUCTURED|nextOffset/.test(tools),guide:all.includes('await glob(pattern'),totalNames:(all.match(/mcp__fastctx/g)??[]).length,locations:Object.keys(body).filter(k=>/mcp__fastctx|inspect_local_file/.test(JSON.stringify(body[k])))}
  summary.guide=variant==='pre'?all.includes('await glob(pattern'):tenth?all.includes('declare function run(')===fastshell:all.includes('declare function glob')===pre
  summary.legacy=(all.match(/mcp__fastctx|inspect_local_file|Local-file tools: inspect|FastCtx catalog|mcp_servers\.fastctx|FASTCTX_STRUCTURED/gi)??[])
  summary.context=all.match(/.{0,30}Local-file tools: inspect.{0,90}/)?.[0]
  log('catalog',summary)
  res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{message:'Local catalog probe finished',type:'invalid_request_error'}}))
  }catch(e){log('wireFailure',e.message.slice(0,140));res.writeHead(400).end('Invalid request')}
 })
 local.listen(0,'127.0.0.1')
 await once(local,'listening')
 provider=provider.split('[model_providers.cpa]')[0]+'[model_providers.cpa]\nname="local"\nbase_url="http://127.0.0.1:'+local.address().port+'/v1"\nenv_key="CPA_API_KEY"\nwire_api="responses"\nrequires_openai_auth=false\nsupports_websockets=false\n'
}
}
// Explicit MXC fails closed. prefer_mxc alone can fall back to interactive Windows setup.
const config=provider+'\n[windows]\nsandbox = "mxc"\n'
for (const file of ordinary?['config.toml']:['openai-codex.config.toml','config.toml']) writeFileSync(join(profile,file),config)
const probe=sync(cli,['-c','windows.sandbox=mxc','sandbox','--include-managed-config','--permission-profile',':workspace','--','cmd.exe','/d','/c','echo','MXC_OK'],{timeout:90000,env:{...env,...(ordinary?{}:{CPA_API_KEY:process.env.CPA_API_KEY}),USERPROFILE:process.env.USERPROFILE,HOME:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA,APPDATA:process.env.APPDATA}})
assert.equal(probe.trim(),'MXC_OK')
log('probe','mxc')
const observe=seventeen?fastshell:fourteen&&['collect','progress','eta','parallel','bg','adaptive'].includes(variant)
const source=!pre?'':['pre','old'].includes(variant)?readFileSync(new URL(variant+'.js',import.meta.url),'utf8'):prelude(cwd,observe?'lean':variant,{bounded})
if(fourteen)log('limits',bounded)
// One bridge per trial thread. Only the idle test subscribes to a new turn.
const idle=suite==='idle'?Promise.withResolvers():null
const bgReceipt=idle&&['bg','adaptive'].includes(variant)
const wake=idle&&createWakeHost({log,start:params=>{
  log('wakePayload',params.toolOutput.output)
  done=()=>idle.resolve(completed)
  completed=false
  return rpc('turn/start',{...params,effort:'medium'})
},onError:()=>idle.resolve(false)})
const strictGrace=fifteen&&process.env.PTC15_STRICT_GRACE==='1'
if(fifteen&&variant==='adaptive')log('strictGrace',strictGrace)
const strategy=seventeen&&observe?await (await import('./strategy17.mjs')).strategy({root,variant,goal:data.prompt,log,trace,seed}):null
const bridge=pre?await proxy(host,env,cwd,log,source,observe?{
  mode:variant==='parallel'?'collect':variant,samples:data.samples,strictGrace,
  ...strategy?.options,
  onReady:wake?job=>wake.ready(threadId,'bg',job.name,job.failed):undefined,
  onConsume:wake?job=>wake.consume(threadId,'bg',job.name):undefined
}:null):null
log('setup',cli,profile,lab)
const params=['app-server','--listen','stdio://','--log-dir',join(root,'log'),'-c','windows.sandbox=mxc']
if(pre)params.push('--code-mode-host',bridge.url)
const settings={'features.code_mode_host':true,'features.code_mode.enabled':true,'features.memories':false,'model_reasoning_effort':'medium','features.code_mode.direct_only_tool_namespaces':[],['projects.'+JSON.stringify(cwd)+'.trust_level']:'trusted'}
if(ordinary)settings['features.apps']=false
if(upstream){
 settings['features.code_mode.direct_only_tool_namespaces']=['mcp__fastctx']
 Object.assign(settings,{'mcp_servers.fastctx.command':exe,'mcp_servers.fastctx.args':['serve'],'mcp_servers.fastctx.startup_timeout_sec':120,'mcp_servers.fastctx.tool_timeout_sec':300})
 for(const [k,v] of Object.entries({...tmp,FASTCTX_TOKEN_BUDGET:'54000',FASTCTX_GREP_TOKEN_BUDGET:'10800',FASTCTX_GLOB_TOKEN_BUDGET:'5400',FASTCTX_RUN_TOKEN_BUDGET:'10800',FASTCTX_JOB_OUTPUT_TOKEN_BUDGET:'5400'}))settings['mcp_servers.fastctx.env.'+k]=v
}else if(variant!=='none'){
 Object.assign(settings,{'mcp_servers.fastctx.command':exe,'mcp_servers.fastctx.args':['serve'],'mcp_servers.fastctx.enabled_tools':['glob','grep','inspect_local_file','replace'],'mcp_servers.fastctx.omit_tools_from':['direct'],'mcp_servers.fastctx.startup_timeout_sec':30,'mcp_servers.fastctx.tools.replace.approval_mode':'prompt'})
 if(fastshell){
   settings['mcp_servers.fastctx.args'].push('--enable-shell')
   settings['mcp_servers.fastctx.enabled_tools'].push('run')
   settings['mcp_servers.fastctx.tools.run.approval_mode']='prompt'
   settings['mcp_servers.fastctx.tool_timeout_sec']=300
 }
 for(const [k,v] of Object.entries({...tmp,FASTCTX_STRUCTURED:'1'}))settings['mcp_servers.fastctx.env.'+k]=v
}
const parallelMcp=variant==='parallel'||fifteen&&fastshell&&process.env.PTC15_PARALLEL!=='0'
if(fourteen){
 settings.approval_policy='never'
 if(parallelMcp)settings['mcp_servers.fastctx.supports_parallel_tool_calls']=true
 if(pre)for(const k of ['replace',...(fastshell?['run']:[])])settings['mcp_servers.fastctx.tools.'+k+'.approval_mode']='approve'
}
if(library)Object.assign(settings,{
 'mcp_servers.bulletins.command':process.execPath,
 'mcp_servers.bulletins.args':[fileURLToPath(new URL('./bulletins.mjs',import.meta.url))],
 'mcp_servers.bulletins.startup_timeout_sec':30,
 'mcp_servers.bulletins.omit_tools_from':['direct']
})
for(const [k,v] of Object.entries(settings))params.push('-c',k+'='+JSON.stringify(v))
if(ordinary){
  assert.ok(!catalog&&!timing&&!shellProbe,'ordinary sessions use direct ChatGPT login')
  // Let the CLI read its normal login. No credential is copied to the task or logs.
  const auth=join(profile,'auth.json')
  const original=join(process.env.CODEX_HOME||join(process.env.USERPROFILE,'.codex'),'auth.json')
  assert.ok(existsSync(original),'Sign into codex with ChatGPT first')
  symlinkSync(original,auth,'file')
  process.on('exit',()=>{try{unlinkSync(auth)}catch(e){if(e.code!=='ENOENT')console.error('Could not unlink trial login',e.code)}})
}else assert.ok(process.env.CPA_API_KEY)
const server=spawn(cli,params,{cwd,env:{...env,USERPROFILE:process.env.USERPROFILE,HOME:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA,APPDATA:process.env.APPDATA,...(ordinary?{}:{CPA_API_KEY:localKey})},windowsHide:true})
const send=m=>server.stdin.write(JSON.stringify(m)+'\n')
let id=0,done,completed=false,threadId,turnId
function trace(type,data){
 appendFileSync(join(root,'calls.jsonl'),JSON.stringify({ms:Date.now()-start,type,...data})+'\n')
}
const pending=new Map()
function rpc(method,params={}){return new Promise((resolve,reject)=>{pending.set(++id,{resolve,reject});send({method,params,id})})}
server.stderr.on('data',d=>{if(/error|fastctx|code_mode|failed to/i.test(d))console.log('stderr',d.toString().slice(-260))})
createInterface({input:server.stdout}).on('line',line=>{
 const m=JSON.parse(line),p=m.params
 if(m.method&&m.id!=null){log('unexpected approval',m.method);send({id:m.id,error:{code:-32601,message:'declined'}});return}
 if(pending.has(m.id)){
  const {resolve,reject}=pending.get(m.id);pending.delete(m.id)
  if(m.error)reject(Error(m.error.message.slice(0,300)));else resolve(m.result);return
 }
 if(p?.threadId===threadId)wake?.notify(m.method,p)
 if(m.method==='turn/started'&&p.threadId===threadId){
   turnId=p.turn.id
   if(idle)log('idleTurn',p.turn.id)
 }
 if(m.method==='rawResponseItem/completed'&&p.threadId===threadId&&(!turnId||p.turnId===turnId)){
  const a=p.item
  if(idle&&a.type==='function_call_output'&&a.call_id==null){log('idleInput',a.name);return}
  if(['custom_tool_call','function_call'].includes(a.type))trace('call',{id:a.call_id,name:a.name,ns:a.namespace,code:a.input??a.arguments})
  if(['custom_tool_call_output','function_call_output'].includes(a.type)){
   const body=typeof a.output==='string'?a.output:(Array.isArray(a.output)?a.output:[]).map(b=>b.type==='input_text'?b.text:'').join('')
   trace('output',{id:a.call_id,bytes:Buffer.byteLength(body),body:twelfth||fourteen?body:body.slice(0,20000)})
   strategy?.receive?.(body)
  }
  if(fourteen&&a.type==='message'&&a.role==='developer')for(const b of a.content??[]){
    const state=b.text?.match(/<command_sessions>[\s\S]*?<\/command_sessions>/)
    if(state)log('commandSessions',state[0].slice(0,600))
    const receipt=idle&&!bgReceipt&&state?.[0].match(/running (\d+)/)
    if(receipt)wake.watch(threadId,'command',receipt[1])
  }
 }
 if(m.method==='turn/completed'&&p.threadId===threadId){completed=p.turn.status==='completed';log('turn',p.turn.status,p.turn.error?.message?.slice(0,300));done?.()}
 if(m.method==='item/started'||m.method==='item/completed'){
  const a=p.item
  if(observe&&p.threadId===threadId&&a.type==='commandExecution'&&a.processId!=null){
    bridge.command(a.processId,m.method==='item/completed')
    log('nativeState',a.processId,m.method)
  }
  if(fifteen&&p.threadId===threadId&&(a.type==='commandExecution'||a.type==='mcpToolCall'))
    trace('clock',{event:m.method,id:a.id,tool:a.tool??a.type})
  if(a.type==='mcpToolCall'&&((a.server==='fastctx'&&(a.tool==='replace'||(fastshell&&a.tool==='run')))||a.server==='bulletins')){
   if(m.method==='item/started')pendingReview.add(a.id)
   else pendingReview.delete(a.id)
  }
  if(a.type==='reasoning')return
  if(m.method==='item/completed'&&a.type==='mcpToolCall')trace('mcp',{tool:a.tool,width:a.result?.structuredContent?.files?.length??a.arguments?.select?.length??a.arguments?.files?.length??a.arguments?.paths?.length??1,readable:!!a.arguments?.readable,captures:a.result?.structuredContent?.matches?.some?.(m=>!!m.groups)??false,preview:!!a.arguments?.dry_run,status:a.status,isError:!!a.result?.isError,duration:a.durationMs,jsonBytes:Buffer.byteLength(JSON.stringify(a.result?.structuredContent??null)??'')})
  log(m.method,a.type,a.server,a.tool,a.status,a.phase,a.command||a.arguments||a.changes?.map(c=>c.path)||(a.type==='agentMessage'?a.text?.slice(0,420):undefined),a.error?.message?.slice(0,200)||a.exitCode||a.result?.content?.[0]?.text?.slice(0,170))
 }
 if(m.method==='thread/tokenUsage/updated')log('usage',p.tokenUsage?.total,p.tokenUsage?.last)
 if(m.method==='error'||m.method==='warning')log(m.method,JSON.stringify(p).slice(0,260))
})
const timer=setTimeout(()=>{log('timeout');bridge?.close();server.kill();process.exit(1)},seventeen&&suite==='chess'?3600000:900000)
server.on('exit',code=>{log('exit',code);bridge?.close();clearTimeout(timer);for(const c of pending.values())c.reject(Error('server exited'));done?.()})
try{
 await rpc('initialize',{clientInfo:{name:'isolated_lab',version:'1'},capabilities:{experimentalApi:true}})
 send({method:'initialized',params:{}})
 const effective=await rpc('config/read',{cwd,includeLayers:false})
 assert.equal(effective.config.windows?.sandbox,'mxc','Refusing to run outside MXC')
 log('sandbox',effective.config.windows.sandbox)
 if(fourteen&&pre){
   const parallel=effective.config.mcp_servers?.fastctx?.supports_parallel_tool_calls===true
   log('parallel',parallel)
   assert.equal(parallel,parallelMcp)
 }
 const servers=(await rpc('mcpServerStatus/list',{})).data
 const tools=servers.find(x=>x.name==='fastctx')
 if(library){
   const names=Object.keys(servers.find(x=>x.name==='bulletins')?.tools??{}).sort()
   assert.deepEqual(names,['fetch','search'])
   log('library',names)
 }
 if(variant==='overview'||variant==='complete')assert.ok(tools.tools.glob.inputSchema.properties.tree&&tools.tools.run.inputSchema.properties.max_tokens)
 if(tenth&&fastshell)for(const tool of Object.values(tools.tools))assert.ok(tool.inputSchema.properties.max_tokens)
 log('tools',Object.keys(tools?.tools||{}))
assert.equal(Object.keys(tools?.tools||{}).length,variant==='none'?0:fastshell?5:4)
if(fastshell)assert.ok(tools.tools.run.inputSchema.properties.readable)
if(tools)assert.equal(!!tools.tools.grep.inputSchema.properties.readable,!upstream)
const account=await rpc('account/read',{refreshToken:false})
log('auth',account.account?.type)
log('loginRequired',account.requiresOpenaiAuth)
 if(ordinary)assert.equal(account.account?.type,'chatgpt','expected existing CLI ChatGPT login')
 const model=ordinary?'gpt-6.3-astra':'openai/gpt-6.3-astra',modelProvider=ordinary?'openai':'cpa'
 const t=await rpc('thread/start',{cwd,...(isolated&&guide?{developerInstructions:guide}:{}),model,modelProvider,...(fourteen?{approvalPolicy:'never'}:{approvalPolicy:'on-request',approvalsReviewer:'auto_review'}),sandbox:'workspace-write',ephemeral:true,experimentalRawEvents:true})
 if(seventeen)assert.equal(t.model,model)
 if(fourteen)assert.equal(t.approvalPolicy,'never')
 log('provider',t.modelProvider);assert.equal(t.modelProvider,modelProvider);assert.equal(t.sandbox.type,'workspaceWrite')
 threadId=t.thread.id
 if(bgReceipt)wake.watch(threadId,'bg','receipt')
 log('ready',t.model,t.sandbox?.type,t.approvalPolicy,t.approvalsReviewer,t.instructionSources)
 if(isolated)assert.deepEqual(t.instructionSources??[],[],'unexpected inherited instructions')
 else if(pre||upstream)assert.ok(t.instructionSources.some(s=>s.toLowerCase().includes(basename(root).toLowerCase())),'missing repository instructions')
 if(process.argv.includes('--setup')){local?.close();server.stdin.end();setTimeout(()=>server.kill(),3500).unref();await new Promise(r=>server.on('exit',r));process.exit(0)}
for(const [i,task] of prompts.entries()){completed=false;turnId=undefined;log('stage',i+1)
 if(seventeen)timer.refresh()
 const ended=new Promise(r=>done=r)
  await rpc('turn/start',{threadId:t.thread.id,input:[{type:'text',text:shellProbe?'Check the shell version and exit status.':timing?'Time independent read-only commands and search.':task}],effort:'medium'})
 await ended
  if(catalog){
    assert.ok(summary);assert.ok(summary.guide)
    if(variant==='pre')assert.ok(summary.legacy.length&&summary.names.length===0)
    else assert.deepEqual(summary.legacy,[])
    break
  }
 if(!completed){process.exitCode=1;break}
 if(idle&&!await Promise.race([idle.promise,delay(60000,false,{ref:false})])){
   log('idleMiss');process.exitCode=1;break
 }
  if(timing){assert.equal(timingStep,7);break}
  if(shellProbe){assert.equal(timingStep,5);break}

 if(seventeen)clearTimeout(timer) // The upstream validator has its own time limit.
 if(fourteen)log('verification',i+1,await data.grade14(cwd))
 else if(eleventh)log('verification',i+1,check(cwd))
 else{
 try{log('verification',i+1,validate(i+1,original))}catch(e){log('verificationError',e.message)}
 try{log('tests',sync(process.execPath,['--test']).split('\n').filter(l=>/pass|fail/.test(l)))}catch(e){log('testError',e.message)}
 }
 log('changes',git('status','--short'),git('diff','--stat'))
}
}finally{
  wake?.close();local?.close();local?.closeAllConnections()
  server.stdin.end()
  setTimeout(()=>{
    if(seventeen&&server.exitCode==null&&server.signalCode==null)log('shutdownDeadline')
    server.kill()
  },seventeen?15000:3500).unref()
  await strategy?.close?.()
}
