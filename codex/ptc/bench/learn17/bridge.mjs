// Pass only the decision input across the training/inference boundary.
import {readFileSync} from 'node:fs'
import {features, loadModel} from './infer.mjs'

const inputs=JSON.parse(readFileSync(0,'utf8'))
const modelPath=process.argv[2]
if(!modelPath) {
  process.stdout.write(JSON.stringify(inputs.map(input=>{
    const f=features(input)
    if(input.previous || input.others?.length) {
      // Optional offline ablation. Deployment and dedup use the first three fields.
      f.extra=features({event:input.previous, goal:input.others?.join('\n')})
        .terms.flat().map(t=>'extra:'+t)
    }
    return f
  })))
} else {
  const start=performance.now()
  const predict=loadModel(modelPath)
  const loaded=performance.now()
  const results=[predict(inputs[0])]
  const first=performance.now()
  for(let i=1;i<inputs.length;i++) results.push(predict(inputs[i]))
  for(let i=0;i<50;i++) predict(inputs[i%inputs.length])
  const times=[]
  for(let i=0;i<500;i++) {
    const t=performance.now()
    predict(inputs[i%inputs.length])
    times.push(performance.now()-t)
  }
  times.sort((a,b)=>a-b)
  process.stdout.write(JSON.stringify({results,node:process.version,loadMs:loaded-start,
    firstMs:first-loaded,warmP50Ms:times[249],warmP95Ms:times[474]}))
}
