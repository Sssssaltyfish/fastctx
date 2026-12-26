import {history} from './history16.mjs'
import {openReviewer} from './luna16.mjs'

function shuffle(data,seed){
  const a=data.slice()
  for(let i=a.length-1;i>0;i--){
    seed=Math.imul(1664525,seed)+1013904223>>>0
    const j=seed%(i+1)
    ;[a[i],a[j]]=[a[j],a[i]]
  }
  return a
}
const tests=process.argv.slice(2).filter(x=>x!=='--compact')
const {judge,root,close}=await openReviewer({compact:process.argv.includes('--compact')})
console.log(root)
try{
  for(const test of tests){
    if(['individual','action','holdout'].includes(test)){
      const fresh=test==='holdout'
      const data=fresh?(await import('./holdout16.mjs')).holdout:history
      for(const row of shuffle(data,416)){
        for(const name of fresh?['review','action']:[test==='action'?'action':'review']){
          const r=await judge(name,[row],fresh?'fresh':'individual')
          console.log(test,name,row.id,r.valid,r.ms,r.usage.totalTokens)
        }
      }
      continue
    }
    const rows=test==='history'?history:(await import('./pairs16.mjs')).pairs
    if(test==='single'){
      for(const row of rows.slice(0,6)){
        const r=await judge('review',[row],test)
        console.log(test,row.id,r.valid,r.ms,r.usage.totalTokens)
      }
    }else{
      if(!['history','pairs'].includes(test))throw Error('expected history, pairs or single')
      for(const seed of [416,817])for(const name of ['output','context','review']){
        const r=await judge(name,shuffle(rows,seed),test+'-'+seed)
        console.log(r.tag,name,r.valid,r.ms,r.usage.totalTokens)
      }
    }
  }
}finally{await close()}
