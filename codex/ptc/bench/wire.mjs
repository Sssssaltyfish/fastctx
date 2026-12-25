import {readFileSync} from 'node:fs'
import https from 'node:https'
export function guideFor(variant){
  if(variant==='none') return ''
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
export function strip(body,variant){
  const expected=variant==='none'?0:1
  let removed=0
  for(const item of body.input){
    if(item.role!=='developer'&&item.role!=='system')continue
    for(const block of item.content??[]){
      if(typeof block.text!=='string')continue
      block.text=block.text.replace(/^- mcp__fastctx: Local-file tools: inspect \(max 32 text ranges\), search, replace\.\r?\n/gm,()=>{removed++;return ''})
    }
  }
  const all=JSON.stringify(body)
  const old=all.match(/mcp__fastctx|inspect_local_file|Local-file tools: inspect|FASTCTX_STRUCTURED|FastCtx catalog|mcp_servers\.fastctx|Find files, including hidden and \.git/g)
  if(old)throw Error('Unexpected legacy surface '+old.length)
  if(removed!==expected)throw Error('Deferred lines removed '+removed)
  const header=JSON.stringify(body.input.filter(x=>['developer','system','user'].includes(x.role)))
  const visible=name=>header.includes('declare function '+name+'(')
  const extended=['rules','write','edit','jq'].includes(variant)
  if(visible('glob')!==!!expected||visible('read_text')!==(extended||['text','full'].includes(variant))||visible('run_text')!==(extended||variant==='full')||
    visible('write')!==['write','jq'].includes(variant)||visible('edit')!==(variant==='edit')||visible('jq')!==(variant==='jq'))throw Error('Incorrect instructions for '+variant)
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
    if(r.statusCode===200&&process.env.PTC_STUDY==='4')watchUsage(r,log)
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
