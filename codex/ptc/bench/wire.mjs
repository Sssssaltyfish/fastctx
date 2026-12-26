import {readFileSync} from 'node:fs'
import https from 'node:https'
const ablations=['run','shell','io','complete']
const study11=['lean','tree','search','deferred','hits']
function leanGuide(variant){
  const search=variant==='search',hits=search||variant==='hits'
  const parts=['## Code Mode globals',
    'Async in exec. Paths relative to cwd or absolute.',
    '```ts',
    '// Git Bash',
    'declare function run(cmd:string,o?:{cwd?:string,timeoutMs?:number}):Promise<{stdout:string,stderr:string,exitCode:number,timedOut:boolean,truncated:boolean}>',
    '// Paths or globs. 1-based lines, limit per file.',
    'type FileRow={path:string,text:string,revision?:string}',
    'declare function read(files:string|string[]'+(hits?'|Hit|Hit[]':'')+',o?:{offset?:number,limit?:number'+(hits?',before?:number,after?:number':'')+'}):Promise<(FileRow&{offset:number,totalLines:number,nextOffset:number|null})[]>',
    '// Modify complete read rows. Omit revision only to create.',
    'declare function write(files:FileRow|FileRow[]):Promise<{count:number,fileCount:number,failed:number}>']
  if(variant==='tree'||search)parts.push(
    '// File counts, AGENTS.md locations and Git status.',
    'declare function tree_text(path?:string,o?:{maxTokens?:number}):Promise<void>')
  if(variant==='hits')parts.push(
    'type Hit={path:string,line:number,text:string}',
    'declare function grep(pattern:string,o?:{path?:string,glob?:string|string[]}):Promise<Hit[]>')
  if(search)parts.push(
    '// Rust regex. groups[0]=first capture.',
    'type Hit={path:string,line:number,text:string,groups?:(string|null)[]}',
    'type Search={path?:string,glob?:string|string[],offset?:number,limit?:number,multiline?:boolean,context?:number}',
    'declare function grep(pattern:string,o?:Search):Promise<Hit[]>',
    'declare function grep(pattern:string,o:Search&{mode:"files"}):Promise<string[]>',
    'declare function grep(pattern:string,o:Search&{mode:"summary"}):Promise<{count:number,files:number}>')
  parts.push('// run_text,read_text'+(search?',grep_text':'')+' print instead (Promise<void>). Same options plus maxTokens?:number (>=16).',
    '// read_text also accepts cursor?:{index:number,line?:number,round?:number}.')
  if(variant==='deferred')parts.push('// Discover additional file helpers on tools via ALL_TOOLS.')
  return [...parts,'```',''].join('\n')
}
function ablationGuide(variant){
  // Reuse the same signatures in every arm. Hide dependencies of omitted helpers.
  const lines=guideFor('batchread').split('\n')
  const block=(start,end)=>{
    const i=lines.findIndex(s=>s.startsWith(start)),j=lines.findIndex(s=>s.startsWith(end))
    if(i<0||j<=i)throw Error('Missing declaration block '+start)
    return lines.slice(i,j)
  }
  const all=variant==='complete',files=all||variant==='io'
  const names=all?'glob_text,grep_text,read_text,replace_text,run_text':files?'read_text,run_text':'run_text'
  const parts=block('## Code','type Paths=')
  if(all)parts.push('// Compact tree with file counts,AGENTS.md locations and Git status.',
    'declare function tree_text(path?:string,o?:{maxTokens?:number}):Promise<void>',...block('type Paths=','// Batch paths'))
  if(files)for(const line of block('// Batch paths','// Whole-file'))
    parts.push(all?line:line.replace('paths,globs or hits','paths or globs').replace('|Hit','').replace('&{before?:number,after?:number}',''))
  if(all)parts.push(...block('// Whole-file','// Git Bash'))
  parts.push(...block('// Git Bash','// glob_text'))
  if(variant!=='run')parts.push('// '+names+' '+(variant==='shell'?'takes':'take')+' the same arguments plus maxTokens?:number (>=16),print'+(variant==='shell'?'s':'')+' budgeted output and return'+(variant==='shell'?'s':'')+' Promise<void>.',
    '// run_text favors the tail and includes exit status.')
  if(files)parts.push('// read_text also accepts cursor?:{index:number,line?:number,round?:number}.')
  return [...parts,'```',''].join('\n')
}
export function guideFor(variant,bounded=false){
  if(['bg','adaptive'].includes(variant))return guideFor('lean',bounded)+
    'bg(name:string,job:Promise<unknown>):void keeps a JSON result across cells. Use fresh names. exit() cancels. E.g. bg("t",run("npm test")), later await bg("t"). Promise.race/all work. Unclaimed jobs signal readiness. wait may return early with another cell’s result.\n'
  if(variant==='parallel')return guideFor('collect',bounded)
  if(bounded&&['lean','collect','progress','eta'].includes(variant))
    return guideFor(variant).replace('// Git Bash','// Git Bash. timeoutMs 1..240000, default 120000.')
  if(['collect','progress','eta'].includes(variant))return leanGuide('lean')+
    'Yielded cells: small final outputs arrive with the next exec/wait result. If idle, wait returns early on completion. tools.ready(session_id:number):boolean|null checks native exit at cell start.\n'
  if(study11.includes(variant))return leanGuide(variant)
  if(ablations.includes(variant))return ablationGuide(variant)
  if(variant==='overview')return guideFor('batchread')
    .replace('type Paths=', '// Compact tree with file counts and Git status.\ndeclare function tree_text(path?:string):Promise<void>\ntype Paths=')
    .replace('// read_text also','// run_text also accepts maxTokens?:number (>=16). Tail-biased, exit status included.\n// read_text also')
  if(variant==='batchread')return guideFor('fastshell').replace('// Paths, globs or hits. Lines start at 1. Limit per file.',
    '// Batch paths,globs or hits in one call. read auto-pages. 1-based lines. Limit per file.')
  if(['compact','fastshell'].includes(variant)){
    const shell=variant==='fastshell'
      ? '// Git Bash, noninteractive.\ndeclare function run(command:string,o?:{cwd?:string,timeoutMs?:number,encoding?:string}):Promise<{stdout:string,stderr:string,exitCode:number,timedOut:boolean,truncated:boolean}>'
      : '// PowerShell. Live sessionId for tools.write_stdin.\ndeclare function run(command:string,o?:{cwd?:string,maxTokens?:number,yieldMs?:number}):Promise<{output:string,exitCode:number|null,sessionId?:number}>'
    return readFileSync(new URL('../compact.md',import.meta.url),'utf8').replace('{{shell}}',shell)
  }
  if(variant==='named')return guideFor('short').replace('## Code Mode globals','## Code Mode globals\nThese async functions are available directly in every exec.')
  if(variant==='neutral')return guideFor('jq')
    .replace('Call these async functions directly in every exec.','These async functions are available in exec.')
    .replace('Run jq on JSON files or globs.','jq accepts JSON files or globs.')
  if(['short','bash'].includes(variant))return readFileSync(new URL('../short.md',import.meta.url),'utf8')
    .replace('PowerShell',variant==='bash'?'Git Bash':'PowerShell')
  if(variant==='none') return ''
  if(variant==='pre')return readFileSync(new URL('pre.md',import.meta.url),'utf8')
  if(variant==='upstream')return readFileSync('upstream.AGENTS.md','utf8')
  if(variant==='rg')return guideFor('jq').replaceAll('function grep','function rg')
  if(variant==='old') return readFileSync(new URL('old.md',import.meta.url),'utf8')
  const sections=readFileSync(new URL('../globals.md',import.meta.url),'utf8').split(/<!-- (?:text|full) -->/)
  if(sections.length!==3) throw Error('expected core, text, full declarations')
  if(['core','text','full'].includes(variant))return sections.slice(0,['core','text','full'].indexOf(variant)+1).join('').trim()+'\n'
  const additions=readFileSync(new URL('../changes.md',import.meta.url),'utf8').split(/<!-- (?:write|edit|jq) -->/)
  if(additions.length!==4)throw Error('missing changes declarations')
  const extra = {rules:'',write:additions[1],edit:additions[2],jq:additions[1]+additions[3]}[variant]
  if(extra===undefined)throw Error('unknown variant')
  return sections.join('').trim()
    .replace('// Rust regex. groups[0] is the first capture. onlyMatching returns each occurrence.',
      '// Rust regex, no lookaround or backreferences. groups = captures 1..N, null if unmatched. First hit per line unless onlyMatching or multiline.')
    .replace('encoding:string}[]>','encoding:string,revision?:string}[]>')
    .replace(/type Replace = [\s\S]*?(?=declare function replace\()/,()=>additions[0].trim()+'\n')+
    (extra.trim()?'\n\n```ts\n'+extra.trim()+'\n```':'')+'\n'
}
export function strip(body,variant,isolated=false){
  if(isolated){
    const guide=guideFor(variant).trim()
    const blocks=body.input.flatMap(item=>(Array.isArray(item.content)?item.content:[]).map(b=>({role:item.role,text:b.text??''})))
    if(guide){
      const found=blocks.filter(b=>b.text.includes(guide))
      if(found.length!==1||found[0].role!=='developer'||found[0].text.split(guide).length!==2)
        throw Error('Expected one exact developer declaration, got '+found.map(b=>b.role))
    }else if(blocks.some(b=>/## (Code Mode globals|FastCtx)\b/.test(b.text)))throw Error('Unexpected baseline guide')
  }
  if(variant==='pre'){
    const header=JSON.stringify(body.input.filter(x=>['developer','system','user'].includes(x.role)))
    if(!header.includes('await glob(pattern')||header.includes('declare function glob(')||!header.includes('mcp__fastctx: Local-file tools: inspect'))throw Error('Unexpected initial prelude visibility')
    return {variant,legacy:1,removed:0}
  }
  if(variant==='upstream'){
    const header=JSON.stringify([body.tools,body.input.filter(x=>['system','developer'].includes(x.role))])
    const missing=['mcp__fastctx','inspect_local_file','grep','glob','replace'].filter(x=>!header.includes(x))
    if(!JSON.stringify(body.input).includes('prefer the FastCtx MCP'))missing.push('guide')
    if(missing.length||header.includes('declare function glob('))throw Error('Unexpected upstream visibility: '+missing.join(','))
    return {variant,legacy:4,removed:0}
  }
  const expected=variant==='none'?0:1
  let removed=0
  for(const item of body.input){
    if(item.role!=='developer'&&item.role!=='system')continue
    for(const block of item.content??[]){
      if(typeof block.text!=='string')continue
      const line=ablations.includes(variant)||study11.includes(variant)||['fastshell','batchread','overview'].includes(variant)
        ? /^- mcp__fastctx: Local-file tools: inspect \(max 32 text ranges\), search, replace\. Bash and background jobs\.\r?\n/gm
        : /^- mcp__fastctx: Local-file tools: inspect \(max 32 text ranges\), search, replace\.\r?\n/gm
      block.text=block.text.replace(line,()=>{removed++;return ''})
    }
  }
  const all=JSON.stringify(body)
  const old=all.match(/mcp__fastctx|inspect_local_file|Local-file tools: inspect|FASTCTX_STRUCTURED|FastCtx catalog|mcp_servers\.fastctx|Find files, including hidden and \.git/g)
  if(old)throw Error('Unexpected legacy surface '+old.length)
  if(removed!==expected)throw Error('Deferred lines removed '+removed)
  const header=JSON.stringify(body.input.filter(x=>['developer','system','user'].includes(x.role)))
  if(ablations.includes(variant)||study11.includes(variant)){
    const files=variant==='io'||variant==='complete'||study11.includes(variant)
    const names=['run',...(variant==='run'?[]:['run_text']),...(files?['read','read_text','write']:[]),
      ...(['tree','search'].includes(variant)?['tree_text']:[]),...(variant==='search'?['grep','grep_text']:[]),
      ...(variant==='hits'?['grep']:[]),...(variant==='complete'?['tree_text','glob','glob_text','grep','grep_text','replace','replace_text','jq']:[])]
    for(const name of ['run','run_text','read','read_text','write','tree_text','glob','glob_text','grep','grep_text','replace','replace_text','jq']){
      const visible=name.endsWith('_text')?header.includes(name):header.includes('declare function '+name+'(')
      if(visible!==names.includes(name))throw Error('Unexpected '+name+' visibility for '+variant)
    }
    return {removed,legacy:0,variant,names}
  }
  const compact=['compact','fastshell','batchread','overview'].includes(variant)
  if(header.includes('declare function tree_text(')!==(variant==='overview'))throw Error('Incorrect tree declaration')
  if(compact&&(!header.includes('glob_text,grep_text,read_text,replace_text,run_text take the same arguments')||
     !header.includes('read_text also accepts cursor?')||!header.includes('declare function run(')||
     !header.includes(variant==='compact'?'// PowerShell. Live sessionId':'// Git Bash, noninteractive.')||
     /declare function (?!tree_text\()\w+_text\(|Bash and background jobs\./.test(header)))throw Error('Incorrect compact declaration')
  const visible=name=>compact&&name.endsWith('_text')?header.includes(name):header.includes('declare function '+name+'(')
  const study6=compact||['neutral','short','bash','named'].includes(variant)
  const extended=study6||['rules','write','edit','jq','rg'].includes(variant)
  if(visible('glob')!==!!expected||visible('read_text')!==(extended||['text','full'].includes(variant))||visible('run_text')!==(extended||variant==='full')||
    visible('write')!==(study6||['write','jq','rg'].includes(variant))||visible('edit')!==(variant==='edit')||visible('jq')!==(study6||['jq','rg'].includes(variant))||
    visible('rg')!==(variant==='rg')||visible('grep')!==(!!expected&&variant!=='rg'))throw Error('Incorrect instructions for '+variant)
  return {removed,legacy:0,variant}
}
// Observe only usage on the terminal SSE event, leaving all response bytes intact.
function watchUsage(stream,log){
  const decoder=new TextDecoder()
  let tail=''
  function consume(s){
    for(const line of s.split(/\r?\n/)){
      if(!line.startsWith('data:')||!line.includes('response.completed'))continue
      try {
        const event=JSON.parse(line.slice(5)),u=event.response?.usage
        if(event.type==='response.completed'&&u)log('billing',{model:event.response.model,input:u.input_tokens,output:u.output_tokens,cached:u.input_tokens_details?.cached_tokens??0,write:u.input_tokens_details?.cache_write_tokens??u.cache_write_input_tokens??0})
      } catch { /* Ignore incomplete or non-JSON event payloads. */ }
    }
  }
  stream.on('data',b=>{
    tail+=decoder.decode(b,{stream:true})
    const i=tail.lastIndexOf('\n')
    if(i>=0){consume(tail.slice(0,i));tail=tail.slice(i+1)}
  })
  stream.on('end',()=>consume(tail+decoder.decode()))
}
export function forward(body,url,key,res,log,attempt=0){
  if(res.destroyed) return
  const upstream=https.request(url,{method:'POST',headers:{authorization:'Bearer '+key,'Content-Type':'application/json',accept:'text/event-stream'}},r=>{
    log('upstream',r.statusCode)
    if (r.statusCode===429 && attempt<10) {
      const hint=Number(r.headers['retry-after'])
      const delay=Number.isFinite(hint)?Math.max(2,hint+1):Math.min(60,5*(attempt+1))
      if(delay<180) {
        r.resume()
        log('backoff',delay)
        const timer=setTimeout(()=>forward(body,url,key,res,log,attempt+1),delay*1000)
        res.once('close',()=>clearTimeout(timer))
        return
      }
    }
    if(r.statusCode===200&&['4','5','6','7','8','9','10','11'].includes(process.env.PTC_STUDY))watchUsage(r,log)
    res.writeHead(r.statusCode,{'Content-Type':r.headers['content-type']??'text/event-stream'})
    r.on('error',()=>res.destroy())
    r.pipe(res)
  })
  const close=()=>{if(!res.writableFinished)upstream.destroy()}
  res.once('close',close)
  upstream.once('close',()=>res.off('close',close))
  upstream.on('error',e=>{log('network',e.code);if(!res.headersSent)res.writeHead(502);res.end()})
  upstream.end(JSON.stringify(body))
}
