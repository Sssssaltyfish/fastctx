// Freeze before reading primary PTC17 traces. Inputs from human PTC16
// annotations take precedence over any retrospective extraction for the same
// trial. Treat related Go tasks as one family for out-of-group scoring.
import {history} from './history16.mjs'
import {holdout} from './holdout16.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const canonical=k=>/^(go-|singleton|criteria|cache)/.test(k)?'navidrome':({flows:'collector',inproc:'regional-fetch',relay:'regional-fetch'}[k]??k)
const rows=[...history,...holdout].map(r=>{
  const trial=r.ref.split(' ')[0]
  return {id:'manual-'+r.id,trial,suite:r.group,group:canonical(r.group),source:'manual',
    observation:['h15-01','h15-02'].includes(r.id)?'observed':'reconstructed',
    input:{goal:r.goal,pending:r.pending,event:r.event,etaMs:r.etaMs},
    outcome:{label:r.label,reason:r.reason},evidence:{ref:r.ref,basis:r.basis}}
})
const used=new Set(rows.map(r=>r.trial))
const mined=readFileSync('mine17-decisions.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse)
const residual=mined.filter(x=>!used.has(x.trial)&&x.study<17&&x.canMerge)
for(const x of residual)rows.push({...x,group:canonical(x.group)})
const file=rows.map(r=>JSON.stringify(r)).join('\n')+'\n'
writeFileSync('ptc17-train.jsonl',file)
console.log('human',rows.length-residual.length,'extra',residual.length,'families',new Set(rows.map(r=>r.group)).size,
  'sha256',createHash('sha256').update(file).digest('hex'))
