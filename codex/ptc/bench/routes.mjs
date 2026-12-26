export const tasks = [
  '承运商换约，请直接迁移 network 里的线路 JSON。仅对 state 为 live 的站点中，enabled 为 true、service 为 home、carrier 为 kite 且没有 locked:true 的 lanes 条目，把 carrier 改为 swift，cutoff 提前 45 分钟（HH:mm，跨零点回绕），首重费 baseCents 上调 8% 并向上取整到分。其他字段、数组顺序、历史记录和非目标线路全部保持原值。不要在加载时临时转换。在 test/migration.test.js 补能覆盖迁移和例外的回归测试，跑通 node --test。',
  `在现有计价和排期模块上实现批量派单。保留 quote 接口，修正 dispatchDay，在 src/planner.js 导出同步 plan(sites, orders, limits = {})。按输入顺序逐单从同 region 的 live 站点选择 enabled、service 匹配、重量不超过 maxGrams 的线路。locked 仅限制换约，仍能接单。订单含 id、region、service、grams 和带时区的 ISO 时间 at。
按站点 offsetMinutes 固定偏移计算本地日期和时间，达到或超过该线路 cutoff 则从次日开始，否则从当天开始。跳过周六、周日和站点 closed 中的本地日期，得到该线路最早发货日 YYYY-MM-DD。limits 是按 pool 名称索引的每日可接单数，缺省无限，0 禁用。相同 pool + 本地发货日跨站点共享额度，只消耗中选线路的 1 个名额，额满时排除该候选，不顺延。每次 plan 独立，不修改入参。
先选发货日最早，再选 quote 最便宜，再按全局唯一的 lane.id 升序（JS 字符串 <），返回与订单一一对应的 {id, laneId, day, cents} 数组，id 取订单 id，重复也照常处理，无可选线路对应 null。支持传入自定义站点。请在 test/planner.test.js 补回归测试并跑通 node --test。`
]

export function fixture(guide) {
  const files = {
    'AGENTS.md': guide,
    'package.json': JSON.stringify({name:'parcel-desk', private:true, type:'module', scripts:{test:'node --test'}}, null, 2)+'\n',
    'README.md': `# Parcel Desk

跨区发货试算工具。使用 Node.js 22+，无需安装依赖，运行 node --test。

src/network.js 的 loadSites() 读取 network/<区域>/<站点>.json，每个文件对应一个站点。
state 可为 live、pilot、retired。lanes 是当前合同，history 保存旧合同，不参与发货。
offsetMinutes 是相对 UTC 的分钟偏移（东正西负），closed 是站点停运日列表。
cutoff 是当地 24 小时制 HH:mm 截单时刻。pool 表示承运商共享运力的名称。
src/calendar.js 的 dispatchDay(site, lane, at) 返回本地发货日期字符串，目前只适用于 UTC 工作日截单前的订单。
src/pricing.js 的 quote(lane, grams) 返回整数分。首重 1000 克以内收 baseCents，
超出部分每 500 克收 stepCents，不足 500 克按 500 克计。重量均为正整数克，maxGrams 含上限。
所有字段均有效，无需处理格式错误。
`,
    'src/network.js': `import { readdirSync, readFileSync } from 'node:fs'

export function loadSites() {
  const root = new URL('../network/', import.meta.url)
  return readdirSync(root).sort().flatMap(region => {
    const dir = new URL(region + '/', root)
    return readdirSync(dir).sort().filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(new URL(name, dir), 'utf8')))
  })
}
`,
    'src/pricing.js': `export function quote(lane, grams) {
  const units = Math.ceil(Math.max(0, grams - 1000) / 500)
  return lane.baseCents + units * lane.stepCents
}
`,
    'src/calendar.js': `export function dispatchDay(site, lane, at) {
  return new Date(at).toISOString().slice(0, 10)
}
`,
    'src/planner.js': `import { dispatchDay } from './calendar.js'
import { quote } from './pricing.js'

export function preview(site, lane, order) {
  return {
    id: order.id,
    laneId: lane.id,
    day: dispatchDay(site, lane, order.at),
    cents: quote(lane, order.grams)
  }
}
`,
    'test/preview.test.js': `import test from 'node:test'
import assert from 'node:assert/strict'
import { loadSites } from '../src/network.js'
import { preview } from '../src/planner.js'
import { quote } from '../src/pricing.js'

test('站点与线路编号唯一', () => {
  const sites = loadSites()
  assert.equal(sites.length, 48)
  const ids = sites.flatMap(s => s.lanes.map(l => l.id))
  assert.equal(new Set(ids).size, ids.length)
})

const lane = { id: 'sample', cutoff: '17:30', baseCents: 530, stepCents: 85 }
test('首重及续重', () => {
  assert.deepEqual([1, 1000, 1001, 1500, 1501].map(g => quote(lane, g)), [530, 530, 615, 615, 700])
})

test('预览单条线路', () => {
  const site = { offsetMinutes: 0, closed: [] }
  const order = { id: 'A', grams: 800, at: '2026-01-05T12:00:00Z' }
  assert.deepEqual(preview(site, lane, order), { id: 'A', laneId: 'sample', day: '2026-01-05', cents: 530 })
})
`
  }
  const regions = {pacific:-480, atlantic:-240, coast:0, gulf:240, delta:330, strait:480}
  const hubs = ['alder','birch','cedar','elm','fir','juniper','oak','pine']
  let n = 0
  for (const [region, offsetMinutes] of Object.entries(regions)) {
    for (const hub of hubs) {
      const i = n++, id = region+'-'+hub
      const lanes = Array.from({length:4}, (_,j) => {
        const k = 7*i + j*13
        return {
          id: id+'-'+(j+1),
          service: j===3 ? 'locker' : 'home',
          carrier: j===2 && i%4!==0 ? 'swift' : j===1 && i%3===0 ? 'tern' : 'kite',
          enabled: k%9!==2,
          ...(k%7===6 ? {locked:true} : k%5===0 ? {locked:false} : {}),
          pool: region+'-'+(k%3),
          cutoff: ['00:15','09:40','14:00','16:25','18:45','21:50','00:45','11:05'][k%8],
          maxGrams: [2500,5000,10000][k%3],
          baseCents: k%6===0 ? 475 : 321 + k%207,
          stepCents: 48 + k%63
        }
      })
      lanes.push(...lanes.splice(0, i%4))
      const site = {
        id, region, state: i%11===4 ? 'retired' : i%7===3 ? 'pilot' : 'live',
        offsetMinutes, closed: i%2 ? ['2026-01-01'] : ['2026-01-01','2026-01-02'],
        lanes, history: [{...lanes.find(l=>l.id===id+'-1'), carrier:'kite', enabled:true}]
      }
      files['network/'+region+'/'+hub+'.json'] = JSON.stringify(site, null, 2)+'\n'
    }
  }
  return files
}

// The driver serializes this function into a separate node -e process.
export async function check(stage, extraCheck) {
  const {readFileSync, readdirSync} = await import('node:fs')
  const {createHash} = await import('node:crypto')
  const {isDeepStrictEqual:eq} = await import('node:util')
  const read = path => JSON.parse(readFileSync('network/'+path,'utf8'))
  const paths = () => readdirSync('network',{recursive:true}).filter(p=>p.endsWith('.json')).map(p=>p.replaceAll('\\','/')).sort()
  // Store compact fingerprints to keep the Windows command line below 32K.
  function digest(value) {
    return createHash('sha256').update(JSON.stringify(value, (_,v) =>
      v && typeof v==='object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v
    )).digest('base64url')
  }
  if (!stage) {
    const result = {}
    for (const path of paths()) {
      const site = read(path)
      for (const l of site.lanes) {
        if (site.state!=='live' || !l.enabled || l.service!=='home' || l.carrier!=='kite' || l.locked) continue
        const [h,m] = l.cutoff.split(':').map(Number)
        l.cutoff = new Date(Date.UTC(2026,0,2,h,m-45)).toISOString().slice(11,16)
        l.baseCents = Math.ceil(l.baseCents*108/100)
        l.carrier = 'swift'
      }
      result[path] = digest(site)
    }
    console.log(JSON.stringify(result))
    return
  }
  const original = JSON.parse(process.argv[1])
  const bad = []
  let pass = 0
  function test(name, fn) {
    try { if (fn()) { pass++; return } } catch {}
    bad.push(name)
  }
  const added = name => readFileSync('test/'+name+'.test.js','utf8').trim().length>0
  test('network-files',()=>eq(paths(),Object.keys(original)))
  for (const [path,hash] of Object.entries(original)) test(path,()=>digest(read(path))===hash)
  test('migration-test',()=>added('migration'))
  if (stage>=2) {
    const {plan} = await import('./src/planner.js').catch(()=>({}))
    const {dispatchDay} = await import('./src/calendar.js').catch(()=>({}))
    const {quote} = await import('./src/pricing.js').catch(()=>({}))
    const lane = (id,opts={}) => ({id,service:'home',carrier:'swift',enabled:true,pool:'p',cutoff:'16:00',maxGrams:3000,baseCents:400,stepCents:75,...opts})
    const site = (id,lanes,opts={}) => ({id,region:'x',state:'live',offsetMinutes:0,closed:[],lanes,history:[],...opts})
    const order = (opts={}) => ({id:'R',region:'x',service:'home',grams:1000,at:'2026-01-05T15:59:59Z',...opts})
    const out = (laneId,day='2026-01-05',cents=400,id='R') => ({id,laneId,day,cents})
    const a=lane('a'), b=lane('b',{pool:'q',baseCents:500}), s=site('S',[a,b]), o=order()
    test('planner-test',()=>added('planner'))
    test('quote',()=>eq([500,1000,1001,1500,1501,3000].map(g=>quote(a,g)),[400,400,475,475,550,700]))
    const dates = [
      ['before',o.at,0,[],'2026-01-05'],
      ['exact','2026-01-05T16:00:00Z',0,[],'2026-01-06'],
      ['west','2026-01-06T01:00:00Z',-600,[],'2026-01-05'],
      ['east','2026-01-05T21:00:00Z',330,[],'2026-01-06'],
      ['offset','2026-01-05T15:00:00+02:00',180,[],'2026-01-06'],
      ['weekend','2026-01-10T01:00:00Z',0,[],'2026-01-12'],
      ['closures','2025-12-31T17:01:00Z',0,['2026-01-02','2026-01-01','2026-01-05'],'2026-01-06'],
      ['leap','2024-02-28T23:30:00Z',0,[],'2024-02-29']
    ]
    for (const [key,at,offsetMinutes,closed,day] of dates)
      test('day-'+key,()=>dispatchDay({...s,offsetMinutes,closed},a,at)===day)
    function batch(key,sites,orders,limits,expected) {
      test(key,()=>{
        const args = [sites,orders,limits]
        const copy = structuredClone(args)
        const first = plan(...copy)
        return eq(first,expected) && eq(copy,args) && eq(plan(...copy),expected) && eq(copy,args)
      })
    }
    batch('empty',[s],[],undefined,[])
    batch('no-sites',[],[o],{},[null])
    batch('eligible',[
      site('H',[lane('cheap',{baseCents:1})],{state:'pilot'}),
      site('D',[lane('far',{baseCents:1})],{region:'y'}),
      site('F',[lane('off',{enabled:false}),lane('box',{service:'locker'}),lane('tiny',{maxGrams:999}),lane('z',{locked:true,maxGrams:1000})],{history:[a]})
    ],[o,order({service:'locker'}),order({grams:1001})],undefined,[out('z'),out('box'),null])
    batch('rank-day',[site('A',[a],{closed:['2026-01-05']}),site('B',[b])],[o],{},[out('b','2026-01-05',500)])
    batch('rank-cost',[site('A',[lane('c',{baseCents:220,stepCents:400}),a])],[order({grams:1501})],{},[out('a','2026-01-05',550)])
    batch('rank-id',[site('A',[lane('a'),lane('Z')]),site('B',[lane('B')])],[o],{},[out('B')])
    batch('cutoff-by-lane',[site('A',[lane('a',{cutoff:'15:59'}),b])],[o],{},[out('b','2026-01-05',500)])
    batch('zero',[s],[o],{p:0,q:0},[null])
    batch('shared',[s,site('B',[lane('c',{baseCents:450})])],[o,o,o],{p:1,q:1},[out('a'),out('b','2026-01-05',500),null])
    batch('reset-day',[s],[o,order({at:'2026-01-05T16:00:00Z',id:'N'}),o],{p:1,q:0},[out('a'),out('a','2026-01-06',400,'N'),null])
    batch('local-pool',[site('A',[a],{offsetMinutes:330}),site('B',[lane('c')],{region:'y'})],[o,order({region:'y',at:'2026-01-06T10:00:00Z'})],{p:1},[out('a','2026-01-06'),null])
    batch('skip-unmatched',[s],[order({region:'missing'}),o,o,order({grams:3000})],{p:2},[null,out('a'),out('a'),out('b','2026-01-05',800)])
  }
  if(extraCheck)await extraCheck(stage,test,eq,added)
  console.log(JSON.stringify({pass,bad}))
}
