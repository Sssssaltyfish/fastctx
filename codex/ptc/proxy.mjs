import http2 from 'node:http2'
import {spawn} from 'node:child_process'
import {Duplex} from 'node:stream'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {observationBridge} from './observation.mjs'
export function prelude(cwd, variant='full', {bounded=false}={}) {
  if(variant==='batchread')return prelude(cwd,'fastshell')
  if(['neutral','short','named','compact'].includes(variant))return prelude(cwd,'jq')
  if(variant==='bash')return prelude(cwd,'jq')+'\n;'+readFileSync(new URL('./bash.js',import.meta.url),'utf8')
  if(variant==='rg')return prelude(cwd,'jq')+'\n;globalThis.rg=globalThis.grep; globalThis.rg_text=globalThis.grep_text; delete globalThis.grep; delete globalThis.grep_text;\n'
  if (!['core','text','full','rules','write','edit','jq','fastshell','overview','run','shell','io','complete','lean','tree','search','deferred','hits'].includes(variant)) throw Error('unknown PTC variant')
  const source=readFileSync(new URL('./prelude.js',import.meta.url),'utf8')
    .replace('/*BOUNDED*/false',JSON.stringify(bounded))
    .replace('/*ROOT*/""',()=>JSON.stringify(cwd.replaceAll('\\','/')))
    .replace('/*VARIANT*/"full"',JSON.stringify(variant))
  if (!['jq','fastshell','overview','complete','deferred'].includes(variant)) return source
  const jq=readFileSync(new URL('./jq.js',import.meta.url),'utf8')
  // Give jq its own namespace so glob expansion works without a global glob.
  if (variant==='deferred') return source+'\n;globalThis.tools.jq=((globalThis)=>{\n'+jq+
    '\nreturn globalThis.jq\n})({glob:globalThis.tools.glob,tools:globalThis.tools});\n'
  return source+'\n;'+jq
}
function varint(n) {
  const a=[]
  while(n>=128){a.push((n&127)|128);n>>>=7}
  return Buffer.from([...a,n])
}
// Preserve the complete protobuf (including unknown fields), modifying only ExecuteRequest.source.
export function patch(frame,log,source) {
  const prelude=Buffer.from(source)
  if(frame[0]!==0||frame.readUInt32BE(1)!==frame.length-5)throw Error('Expected a single uncompressed gRPC message')
  let i=5
  function read(){
    let n=0
    for(let b=0;b<70&&i<frame.length;b+=7){let x=frame[i++];n+=(x&127)*2**b;if(x<128)return n}
    throw Error('bad varint')
  }
  while(i<frame.length){
    const key=read()
    if(key===34){
      const start=i,len=read()
      if(i+len>frame.length)throw Error('bad source length')
      const buf=Buffer.concat([frame.subarray(0,start),varint(len+prelude.length+1),prelude,Buffer.from('\n'),frame.subarray(i)])
      buf.writeUInt32BE(buf.length-5,1)
      log('inject',len,buf.length-frame.length)
      return buf
    }
    switch(key%8){
      case 0: read(); break
      case 1: i+=8; break
      case 2: {const n=read(); i+=n; break}
      case 5: i+=4; break
      default: throw Error('unknown wire type')
    }
  }
  throw Error('ExecuteRequest.source absent')
}
export async function proxy(host,env,cwd,log,source=prelude(cwd),options=null){
  const proc=spawn(host,['--listen','grpc+stdio://'],{env,cwd,windowsHide:true,stdio:['pipe','pipe','inherit']})
  const io=Duplex.from({readable:proc.stdout,writable:proc.stdin})
  const up=http2.connect('http://localhost',{createConnection:()=>io})
  up.on('error',e=>log('hostError',e.message))
  const server=http2.createServer(), clients=new Set()
  const bridge=options&&observationBridge(up,log,options)
  server.on('session',s=>{clients.add(s);s.on('close',()=>clients.delete(s));s.on('error',()=>{})})
  server.on('stream',(down,headers)=>{
    const path=headers[':path']
    const hooks=bridge?.rpc(path.split('/').at(-1))
    const call=up.request(hooks?{...headers,'grpc-accept-encoding':'identity'}:headers)
    let trailers
    const fail=e=>{log('proxyError',e.message);down.close(2);call.close(2)}
    call.on('error',fail);down.on('error',()=>call.close())
    down.on('close',()=>{hooks?.close?.();call.close()})
    call.on('response',h=>{
      if(down.destroyed)return
      down.respond(h,{waitForTrailers:true})
      if(hooks?.response)call.pipe(hooks.response.on('error',fail)).pipe(down)
      else call.pipe(down)
    })
    call.on('trailers',h=>trailers=h)
    down.on('wantTrailers',()=>{if(!down.destroyed)down.sendTrailers(trailers||{})})
    log('rpc',path)
    if(!path.endsWith('/Execute')){
      if(hooks?.request)down.pipe(hooks.request.on('error',fail)).pipe(call)
      else down.pipe(call)
      return
    }
    const chunks=[]
    down.on('data',x=>chunks.push(x))
    down.on('end',()=>{try{
      const input=Buffer.concat(chunks)
      hooks?.execute(input.subarray(5))
      const patched=patch(input,log,source+(bridge?.prelude()??''))
      call.end(bridge?.background?.prepare(patched)??patched)
    }catch(e){fail(e)}})
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return {url:'http://127.0.0.1:'+server.address().port, command:bridge?.command, close(){
    server.close();for(const s of clients)s.destroy();up.destroy();proc.kill()
  }}
}
