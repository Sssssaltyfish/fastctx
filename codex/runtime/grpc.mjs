// Small wire helpers for codex.code_mode.v1. Preserve unknown protobuf fields
// verbatim. The observation bridge requests uncompressed upstream responses.
import {Transform} from 'node:stream'

export function vint(n){
  let v=BigInt(n)
  const a=[]
  if(v<0n)throw Error('negative unsigned field')
  while(v>=128n){a.push(Number(v&127n)|128);v>>=7n}
  return Buffer.from([...a,Number(v)])
}
export function field(id,x){
  if(typeof x==='number'||typeof x==='bigint')return Buffer.concat([vint(id*8),vint(x)])
  const b=Buffer.from(x)
  return Buffer.concat([vint(id*8+2),vint(b.length),b])
}
export const message=(...fields)=>Buffer.concat(fields)
export function frame(body){
  const b=Buffer.alloc(5);b.writeUInt32BE(body.length,1)
  return Buffer.concat([b,body])
}
export function fields(body){
  let i=0
  function read(){
    let n=0n
    for(let b=0n;b<70n&&i<body.length;b+=7n){
      const x=body[i++]
      n|=BigInt(x&127)<<b
      if(x<128)return n
    }
    throw Error('invalid protobuf varint')
  }
  const result=[]
  while(i<body.length){
    const start=i,key=Number(read()),tag=Math.floor(key/8)
    let value
    switch(key%8){
      case 0:value=read();break
      case 1:i+=8;break
      case 2:{const len=Number(read());value=body.subarray(i,i+len);i+=len;break}
      case 5:i+=4;break
      default:throw Error('unexpected wire type')
    }
    if(!tag||i>body.length)throw Error('invalid field length or tag')
    result.push({tag,value,raw:body.subarray(start,i)})
  }
  return result
}
export const get=(f,tag)=>f.find(x=>x.tag===tag)?.value
export const str=(f,tag)=>get(f,tag)?.toString()??''
export const replace=(f,tag,value)=>message(...f.map(x=>x.tag===tag?field(tag,value):x.raw))
export function frames(map){
  let chunks=[],length=0,expected
  return new Transform({
    transform(data,encoding,callback){
      const parse=async()=>{
        chunks.push(data);length+=data.length
        if(length<(expected??5))return
        let buf=Buffer.concat(chunks,length)
        while(buf.length>=5){
          if(buf[0]!==0)throw Error('unexpected compressed gRPC message')
          expected=5+buf.readUInt32BE(1)
          if(buf.length<expected)break
          const out=await map(buf.subarray(5,expected))
          if(out)this.push(frame(out))
          buf=buf.subarray(expected);expected=undefined
        }
        chunks=buf.length?[buf]:[];length=buf.length
      }
      parse().then(()=>callback(),callback)
    },
    flush(callback){callback(length?Error('partial gRPC message'):undefined)}
  })
}
