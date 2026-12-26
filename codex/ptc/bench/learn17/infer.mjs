// Shared, label-blind preprocessing. No Python on the scheduler path.
import {readFileSync} from 'node:fs'

const normalize = value => {
  const s = String(value ?? '').normalize('NFC').trim()
  // Keep the command/intent and the diagnostic tail of long tool output.
  return (s.length > 8192 ? s.slice(0,4096)+' … '+s.slice(-4096) : s)
    .replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().replace(/\s+/gu,' ')
}
const tokens = s => s.match(/[\p{L}\p{N}]+|!=|==|>=|<=|&&|\|\||[!?]/gu) || []
const cues = [
  /\b(?:error\w*|fail\w*|missing|denied|cannot|invalid|exception|panic|timed out|timeout|exit(?:ed)?(?: code)? [1-9]\d*)\b|失败|错误|超时/,
  /\b(?:pass(?:ed)?|success\w*|succeed\w*|ok|match(?:ed)?|exit(?:ed)?(?: code)? (?:0|zero))\b|通过|成功/,
  /\b(?:ready|found|created|available|returned|arrived|identified|saved|produced|generated)\b|就绪|找到|生成/,
  /\b(?:no|not|without|never|nothing|empty|zero|only|unchanged)\b|没有|无需|禁止/,
  /\b(?:already|automatically|stale|obsolete|previous|prior|older|earlier|supersed\w*|replacement|duplicate|replaced)\b|已经|自动|过期|重复/,
  /\b(?:then|depends?|requires?|needs?|blocked|until|after|before|wait(?:ing)? for|once)\b|等待|依赖|之后/,
  /\b(?:report|summari[sz]\w*|summary|aggregate|compare|combine|all|both|together|overall|join|total\w*)\b|汇总|全部|一起/,
  /\b(?:each|independent\w*|parallel|separate\w*|any|immediately|as soon as|deadline|within|expires?)\b|逐个|并行|立即|独立/,
  /\b(?:fix|edit|change|patch|retry|restart|repair|investigate|debug|inspect|rerun|install|start|fetch|submit|update|implement|apply)\b|修复|修改|重试|检查/,
  /\b(?:verify|check|test|validate|confirm|run|build|compile)\b|测试|验证|编译/,
]

function overlap(a,b) {
  const x=new Set(a), y=new Set(b)
  let hits=0
  for (const t of x) if (y.has(t)) hits++
  return hits / Math.sqrt(Math.max(x.size*y.size,1))
}

export function features(input) {
  const fields=[input.event,input.goal,input.pending].map(normalize)
  const parts=fields.map(tokens)
  const terms=parts.map((words,i)=>{
    const prefix='egp'[i]+':'
    return words.flatMap((w,j)=>j ? [prefix+w,prefix+words[j-1]+' '+w] : [prefix+w])
  })
  const flags=fields.map((s,i)=>[Math.log1p(parts[i].length)/8,...cues.map(p=>Number(p.test(s)))])
  const eta=Number.isFinite(input.etaMs) && input.etaMs>=0 ? input.etaMs : null
  const structure=[
    ...flags.flat(), overlap(parts[0],parts[1]), overlap(parts[0],parts[2]), overlap(parts[1],parts[2]),
    Number(eta!==null), eta===null ? 0 : Math.min(1,Math.log1p(eta)/14),
    Number(eta!==null && eta<=1500),
  ]
  return {fields,terms,structure}
}

export function loadModel(path) {
  const m=JSON.parse(readFileSync(path,'utf8'))
  if (m.version!=='learn17/word-structure-1' || m.structure.length!==features({}).structure.length ||
      !Number.isFinite(m.bias) || !(m.threshold>=0 && m.threshold<=1)) throw Error('Invalid learn17 model')
  const vocab=new Map(Object.entries(m.vocab))
  return input=>{
    const {terms,structure}=features(input)
    const counts=new Map()
    for(const token of terms.flat()) if(vocab.has(token)) counts.set(token,(counts.get(token)??0)+1)
    let norm2=0, dot=0
    for (const [token,n] of counts) {
      const [idf,w]=vocab.get(token)
      const x=idf*(1+Math.log(n))
      norm2+=x*x
      dot+=x*w
    }
    let z=m.bias+(norm2 ? dot/Math.sqrt(norm2) : 0)
    for(let i=0;i<structure.length;i++) z+=structure[i]*m.structure[i]
    const score=1/(1+Math.exp(-z)), threshold=m.threshold
    return {label:score>=threshold?'wake':'merge',score,threshold}
  }
}
