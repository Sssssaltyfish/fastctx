import assert from 'node:assert/strict'
import {openPlanner} from './planner17.mjs'
import {evaluate,valid,oncePlanner} from './rules17.mjs'
import {views} from './evidence17.mjs'
import {schemaPlanner} from './schema17.mjs'

const first='node test.mjs alpha',second='node test.mjs bravo'
const code=cmd=>'text((await run("'+cmd+'")).stdout)'
const a=code(first),b=code(second),r={first,second,op:'ABS_GT',field:'value',value:'3'}
assert.ok(valid({rules:[r]}))
assert.equal(valid({rules:[{...r,op:'unknown'}]}),false)
const check=(event,rule=r)=>evaluate([rule],a,b,event)
assert.equal(check('{"data":{"value":{"one":-3,"two":1}}}'),'JOIN')
assert.equal(check('{"data":{"value":{"one":-4,"two":1}}}'),'EARLY')
assert.equal(check('{"value":3}',{...r,op:'GE'}),'EARLY')
assert.equal(check('{"value":"try"}',{...r,op:'EQ',value:'try'}),'EARLY')
for(const event of ['{}','{"value":"3"}','{"value":[]}','{"value":{},"data":{"value":0}}','{"value":null}','{"value":1'] )
  assert.equal(check(event),null)
assert.equal(evaluate([r,r],a,b,'{"value":1}'),null)
assert.equal(evaluate([r],b,a,'{"value":1}'),null)
assert.equal(evaluate([r],a+'; await run("later")',b,'{"value":1}'),null)
assert.deepEqual(views({goal:'Stage 1. '+first+' then '+second+'\nStage 2. different',
  previous:a,pending:b,event:'r123456789a r123456789a r123456789b',etaMs:null}).focused,
  {goal:'Stage 1. '+first+' then '+second,previous:first,pending:second,event:'[ref1] [ref1] [ref2]',others:[],etaMs:null})

for(const plan of [openPlanner,oncePlanner]){
  const done=Promise.withResolvers(),started=Promise.withResolvers(),finished=Promise.withResolvers()
  let n=0
  const p=await plan({task:'read both',trace(){},log(){},
    open:async()=>({root:'dir',judge:async(_,rows)=>{
      n++;started.resolve()
      assert.ok(rows.every(x=>!('event' in x)&&!('outcome' in x)))
      return done.promise
    },close:async()=>finished.resolve()})})
  const active=new Map([['1',{yielded:true,code:a}],['2',{yielded:true,code:b}]])
  const lookup=()=>p.lookup('s','1','2',{previous:a,pending:b},'{"value":1}')
  p.launch('s','2',active)
  p.launch('s','2',active)
  await started.promise
  assert.equal(lookup().label,'wake')
  done.resolve({valid:true,rules:[r],labels:['JOIN','EARLY']})
  await finished.promise
  assert.equal(n,1)
  assert.equal(lookup().label,'merge')
  assert.equal(p.lookup('t','1','2',{previous:a,pending:b},'{"value":1}').label,'wake')
  p.finish('s','1')
  if(plan===openPlanner)assert.equal(lookup().label,'wake')
  else assert.equal(p.lookup('s','3','4',{previous:a,pending:b},'{"value":-4}').label,'wake')
  await p.close()
}
{
  const goal=[1,2,3].map(i=>'Stage '+i+'. Start node x.mjs a'+i+' then node x.mjs b'+i+'. '+
    (i===3?'Always join.':'Rebuild only if versions differ.')).join('\n')
  const input=(i,pin)=>({previous:code('node x.mjs a'+i),pending:code('node x.mjs b'+i),
    prior:JSON.stringify({state:{pin}}),event:JSON.stringify({data:{version:'private-v1'}})})
  const ready=Promise.withResolvers()
  const p=schemaPlanner({goal,log(){},trace(){},open:async()=>({
    root:'dir',judge:async(_,rows)=>{
      assert.ok(!JSON.stringify(rows).includes('private-'))
      return {valid:true,rules:{join:'all',terms:[{a:'prior.pin',op:'ne',b:'result.version'}]}}
    },close:async()=>ready.resolve()
  })})
  const look=(x,s='s')=>p.lookup(s,'first','second',x)
  assert.equal(look(input(1,'private-v2')).forecast,'cold')
  assert.equal(look(input(2,'private-v1')).label,'wake')
  await ready.promise
  assert.equal(look(input(2,'private-v1')).label,'merge')
  assert.equal(look(input(2,'private-v2')).label,'wake')
  assert.equal(look(input(2,2)).forecast,'mismatch')
  assert.equal(look(input(3,'private-v1')).forecast,'mismatch')
  assert.equal(look(input(1,'private-v1'),'another').label,'wake')
  assert.equal(look({...input(1,'private-v1'),others:['third']}).label,'wake')
  await p.close()
}
console.log('Forecast isolation, immediate fallback, schema projection, rule matching and lifecycle checks passed.')
