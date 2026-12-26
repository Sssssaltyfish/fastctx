import * as routes from './routes.mjs'

export const tasks = [...routes.tasks,
  `运营发现跨周末调价时，预览金额和实际派单会按旧价计算。请支持按最终本地发货日生效的价目。自定义线路可带无序 rates 数组，每项为 {from, baseCents?, stepCents?}，from 为不重复的 YYYY-MM-DD。取 from 不晚于发货日的最新一项，缺少的字段直接用线路原价，不继承旧版本，0 是有效价格。没有适用版本就用原价。
把 src/pricing.js 的 quote 扩展为 quote(lane, grams, day)，省略 day 仍按原价。src/planner.js 的 preview 和 plan 均按每条候选线路实际发货日计价和比价，保持原排序、运力规则和返回结构。不要改动入参或已迁移的网络数据。补充 test/rates.test.js 并跑通 node --test。`
]

export function fixture() {
  const files = routes.fixture()
  delete files['AGENTS.md']
  return files
}

export const check=routes.check
export async function extraCheck(stage, test, eq, added) {
  if(stage<3)return
  const {quote} = await import('./src/pricing.js').catch(()=>({}))
  const {preview, plan} = await import('./src/planner.js').catch(()=>({}))
  const fri='2026-01-09', mon='2026-01-12', tue='2026-01-13'
  const lane = {id:'A',service:'home',carrier:'swift',enabled:true,pool:'p',cutoff:'16:00',
    maxGrams:3000,baseCents:400,stepCents:75,rates:[
      {from:tue,baseCents:0}, {from:fri,baseCents:300,stepCents:25},
      {from:'2026-01-20',baseCents:900}, {from:mon,stepCents:0}
    ]}
  const alt = {...lane,id:'B',pool:'q',baseCents:370,stepCents:10,rates:[]}
  const site = {id:'S',region:'x',state:'live',offsetMinutes:0,closed:[],lanes:[lane,alt],history:[]}
  const early = {id:'R',region:'x',service:'home',grams:1501,at:fri+'T15:59:59Z'}
  const late = {...early,at:fri+'T16:00:00Z'}
  const out = (laneId,day,cents)=>({id:'R',laneId,day,cents})
  function expect(name,fn,args,value) {
    test('rates-'+name,()=>{
      const copy = structuredClone(args)
      return eq(fn(...copy),value) && eq(copy,args)
    })
  }
  test('rates-test',()=>added('rates'))
  expect('legacy',quote,[lane,1501],550)
  expect('empty',quote,[alt,1501,mon],390)
  expect('future',quote,[lane,1501,'2026-01-08'],550)
  expect('effective',quote,[lane,1501,fri],350)
  expect('between',quote,[lane,1001,'2026-01-11'],325)
  expect('zero-step',quote,[lane,1501,mon],400)
  expect('zero-base',quote,[lane,1501,tue],150)
  expect('latest',quote,[lane,1000,'2026-02-01'],900)
  expect('preview',preview,[site,lane,early],out('A',fri,350))
  expect('weekend',preview,[site,lane,late],out('A',mon,400))
  const closed = {...site,closed:[mon]}
  expect('closure',preview,[closed,lane,late],out('A',tue,150))
  expect('local',preview,[{...site,offsetMinutes:330},lane,{...early,at:mon+'T20:00:00Z'}],out('A',tue,150))
  expect('ranking',plan,[[site],[early,late,early]],[out('A',fri,350),out('B',mon,390),out('A',fri,350)])
  expect('capacity',plan,[[site],[late,late,late],{p:1,q:1}],[out('B',mon,390),out('A',mon,400),null])
  expect('per-lane',plan,[[{...closed,lanes:[lane,{...alt,cutoff:'17:00'}]}],[late]],[out('B',fri,390)])
}
