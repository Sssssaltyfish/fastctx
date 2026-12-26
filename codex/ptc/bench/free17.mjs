// Supplement the published grades. Never replace the original pass / fail.
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {prepare} from './field17.mjs'

const [out,...prefixes]=process.argv.slice(2)
const json=p=>JSON.parse(readFileSync(p,'utf8'))
const trials=prefixes.flatMap(p=>json(p+'decisions.json').cases.filter(c=>c.paired))
const rows=[]
for(const c of trials){
  const root=join(c.trial,'project')
  const raw=readFileSync(join(c.trial,'events.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  const grade=raw.find(e=>e[1]==='verification')[3]
  const r={trial:c.trial,suite:c.suite,batch:c.batch,variant:c.variant,seed:c.seed,passed:grade.pass,
    instrumented:!['none','pre'].includes(c.variant),candidate:c.candidate,ordinary:c.ordinary,choices:c.choices,planned:c.planned}
  if(c.suite==='arc'){
    // Compare parents to the commits in the supplied bundle headers,
    // independent of repository-local names, remotes and the working tree.
    const tips=[1,2].map(i=>readFileSync(join(root,'bundle'+i+'.bundle')).subarray(0,4096).toString('latin1')
      .split(/\r?\n\r?\n/)[0].split(/\r?\n/).filter(x=>/^[a-f0-9]{40} /.test(x)).map(x=>x.slice(0,40)))
    try{
      const parents=execFileSync('git',['--no-replace-objects','log','--merges','--format=%P','HEAD'],
        {cwd:join(root,'repo'),encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/).map(x=>x.split(' '))
      r.merge=parents.some(p=>p.length>=2&&p.some((v,i)=>tips[0].includes(v)&&p.some((w,j)=>i!==j&&tips[1].includes(w))))
    }catch{r.merge=false}
    r.tests=grade.passed
  }
  if(c.suite==='chess')r.tests=grade.passed
  if(c.group==='field'){
    const e=grade.episodes[0]
    Object.assign(r,{label:e.label,eligible:e.eligible,observed:e.observed,early:e.earlyAction,
      visible:e.trace.visibleEarly,next:e.trace.nextCallEarly,actionLag:e.actionLagMs})
    if(!r.passed){
      const fixture=await prepare(c.suite,mkdtempSync(join(process.cwd(),'audit17-')),c.seed)
      const other=fixture.grade14(root,{requireMtime:false})
      r.sensitivity={reason:grade.reason,maxClockSkewMs:Math.max(...Object.values(grade.windows)
        .filter(Boolean).map(w=>Math.abs(w.end-w.mtime))),...Object.fromEntries(['original','linked','fresh','release','generalizes','pass'].map(k=>[k,other[k]])),
        early:other.episodes[0].earlyAction}
    }
  }
  rows.push(r)
}

const grouping=fn=>Object.fromEntries([...Map.groupBy(rows,fn)].map(([k,g])=>[k,{n:g.length,
  ...Object.fromEntries(['passed','merge','instrumented','eligible','observed','early','visible','next'].map(p=>[p,g.filter(r=>r[p]).length])),
  ...Object.fromEntries(['candidate','ordinary','choices','planned'].map(p=>[p,g.reduce((a,r)=>a+r[p],0)]))}]))
const bySuite=grouping(x=>x.suite),byLabel=grouping(r=>r.label??'other')
writeFileSync(out+'.json',JSON.stringify({bySuite,byLabel,rows},null,2)+'\n')
console.log('free trials',rows.length)
if(bySuite.arc)console.log('two supplied parents',bySuite.arc.merge,'of',bySuite.arc.n)
for(const x of rows.filter(r=>r.sensitivity))console.log(x.trial,x.sensitivity)
