export const tasks = [
  '商户导出在日元、科威特第纳尔和大额流水上算错了。把所有商户版适配器直接导出的主金额和手续费改成精确的主单位字符串，遵循仓库里的币种精度表，未知币种按两位。固定小数位、无分组、零不带负号。保留各自的字段名和其他数据，审计、回放及旧接口保持原样。补回归测试并跑通。',
  '再修复 settle(events, shares) 的日结分账。只处理 booked，按 account、currency、id 联合去重，第一条已入账记录生效。按账户和币种分组，组按首次入账顺序，保留净额为零的组。每笔净额为 minor 减 feeMinor，先汇总再按 shares 的正整数权重分配。用绝对值按最小单位向下取整，余数从大到小补齐，同余按 shares 顺序，最后恢复符号。返回原有结构，分账行保持输入顺序，包括零份额，全部金额按上一轮的精度规则输出。不得改动入参。补回归测试并跑通。'
]

// Partners own their wire formats. The same endpoint name can have a different
// audience or schema in another channel.
const feeds = {
  acquiring: 'capture refund dispute release !archive adjustment',
  marketplace: 'sale return subsidy !journal reversal commission',
  payments: 'charge !trace chargeback refund settlement transfer',
  partners: 'revenue clawback rebate debit credit !audit',
  wallet: 'deposit withdrawal !snapshot bonus expiry transfer',
  logistics: 'freight surcharge claim !replay insurance recovery'
}
const schemas = [
  ['gross', 'fee'], ['value', 'cost'], ['paid', 'serviceFee'],
  ['amount', 'charge'], ['principal', 'commission']
]

function adapter(key, audience, i) {
  const [amount, fee] = schemas[i % schemas.length]
  const mode = i % 4
  const header = mode === 0 ? "import { decimal } from '../../legacy.js'\n\n" : ''
  const prefix = mode === 1 ? '  const { minor, feeMinor } = event\n'
    : mode === 2 ? '  const price = n => (Number(n) * 0.01).toFixed(2)\n'
    : mode === 3 ? '  const gross = Number(event.minor) / 100\n  const fees = Number(event.feeMinor) / 100\n' : ''
  const expr = field => [
    'decimal(event.' + field + ')',
    '(Number(' + field + ') / 100).toFixed(2)',
    'price(event.' + field + ')',
    (field === 'minor' ? 'gross' : 'fees') + '.toFixed(2)'
  ][mode]
  const extra = [
    '    feeRate: (event.rateBps / 100).toFixed(2),',
    '    sourceMinor: event.minor,',
    '    trace: event.account + "/" + event.id,'
  ][i % 3]
  return header + [
    "export const key = '" + key + "'",
    "export const audience = '" + audience + "'",
    '',
    'export function encode(event) {',
    prefix + '  return {',
    '    reference: event.id,',
    '    currency: event.currency,',
    '    ' + amount + ': ' + expr('minor') + ',',
    '    ' + fee + ': ' + expr('feeMinor') + ',',
    extra,
    '  }',
    '}',
    ''
  ].join('\n')
}

export function fixture(guide) {
  const files = {
    'AGENTS.md': guide,
    'package.json': JSON.stringify({name:'clearing-ledger',private:true,type:'module',scripts:{test:'node --test'}},null,2)+'\n',
    'README.md': `# 清分中心

各合作方按 src/catalog.js 的 feeds 清单单独加载模块，直接调用同步 encode(event)。模块路径、key 和 audience 也是公开协议。merchant 为商户，audit 和 replay 为历史协议，必须保留原有计算方式。旧版公开函数 decimal(value) 固定按两位处理。费率以基点表示，不随币种变化。

流水的 account、id 都是不透明的非空字符串。currency 为大写币种代码，精度见 src/currencies.js。minor、feeMinor 都是最小单位的十进制整数字符串，可有前导零和负号，最多 40 位数字。rateBps 是整数。每条流水均有 status，取值 booked、pending 或 void。

日结入口为 src/settle.js 的同步 settle(events, shares)。shares 是非空数组，元素为 { beneficiary, weight }，受益人名称唯一，weight 为正的安全整数。返回数组，元素为 { account, currency, total, lines }，其中 lines 是 { beneficiary, amount } 数组，total 和 amount 均为主单位字符串。空批次返回 []。

无外部依赖，运行 node --test。
`,
    'src/currencies.js': `export const digits = new Map([
  ['JPY', 0], ['KRW', 0], ['VND', 0],
  ['CNY', 2], ['USD', 2], ['EUR', 2],
  ['KWD', 3], ['BHD', 3], ['CLF', 4]
])
`,
    'src/legacy.js': `export function decimal(value) {
  return (Number(value) / 100).toFixed(2)
}
`,
    'src/journal.js': `export function journal(events) {
  const seen = new Set()
  const groups = new Map()
  for (const e of events) {
    if (seen.has(e.id)) continue
    seen.add(e.id)
    if (e.status !== 'booked') continue
    const group = groups.get(e.account) || { account: e.account, currency: e.currency, net: 0 }
    group.net += Number(e.minor) - Number(e.feeMinor)
    groups.set(e.account, group)
  }
  return [...groups.values()]
}
`,
    'src/allocation.js': `export function allocate(net, shares) {
  const totalWeight = shares.reduce((sum, s) => sum + s.weight, 0)
  return shares.map(({ beneficiary, weight }) => ({
    beneficiary,
    minor: Math.round(net * weight / totalWeight)
  }))
}
`,
    'src/settle.js': `import { decimal } from './legacy.js'
import { journal } from './journal.js'
import { allocate } from './allocation.js'

export function settle(events, shares) {
  return journal(events).map(({ account, currency, net }) => ({
    account,
    currency,
    total: decimal(net),
    lines: allocate(net, shares).map(({ beneficiary, minor }) => ({
      beneficiary, amount: decimal(minor)
    }))
  }))
}
`,
    'test/exports.test.js': `import test from 'node:test'
import assert from 'node:assert/strict'
import { encode } from '../src/feeds/acquiring/capture.js'
import { decimal } from '../src/legacy.js'

test('收单导出保留费率', () => {
  const row = encode({ account:'s', id:'a', currency:'USD', minor:'1250', feeMinor:'25', rateBps:200, status:'booked' })
  assert.deepEqual(row, { reference:'a', currency:'USD', gross:'12.50', fee:'0.25', feeRate:'2.00' })
})

test('旧版接口', () => assert.equal(decimal('-25'), '-0.25'))
`,
    'test/settle.test.js': `import test from 'node:test'
import assert from 'node:assert/strict'
import { settle } from '../src/settle.js'

test('单笔扣费', () => {
  const e = { account:'q', id:'1', currency:'CNY', minor:'101', feeMinor:'1', rateBps:99, status:'booked' }
  const shares = [{ beneficiary:'shop', weight:1 }]
  assert.deepEqual(settle([e, e], shares), [
    { account:'q', currency:'CNY', total:'1.00', lines:[{ beneficiary:'shop', amount:'1.00' }] }
  ])
})
`
  }
  const paths = []
  for (const [domain, list] of Object.entries(feeds)) {
    for (const token of list.split(' ')) {
      const name = token.replace('!', '')
      const audience = token.startsWith('!') ? (['archive','replay','snapshot'].includes(name) ? 'replay' : 'audit') : 'merchant'
      const path = './feeds/' + domain + '/' + name + '.js'
      files['src/' + path.slice(2)] = adapter(domain + '.' + name, audience, paths.length)
      paths.push(path)
    }
  }
  files['src/catalog.js'] = 'export const feeds = ' + JSON.stringify(paths, null, 2) + '\n'
  return files
}

export async function check(stage) {
  const {isDeepStrictEqual:eq} = await import('node:util')
  const ok = [], bad = []
  async function test(key, fn) {
    try {
      if (!await fn()) throw Error('mismatch')
      ok.push(key)
    } catch { bad.push(key) }
  }
  const event = (minor, feeMinor='0', currency='USD', account='a', id='1', status='booked') =>
    Object.freeze({account,id,currency,minor,feeMinor,status,rateBps:157})
  const probe = event('12345','678')
  if (!stage) {
    const {feeds} = await import('./src/catalog.js')
    const result = []
    for (const path of feeds) {
      const {key,audience,encode} = await import('./src/' + path.slice(2))
      const row = encode(probe)
      result.push([path,key,audience,Object.keys(row).find(k=>row[k]==='123.45'),Object.keys(row).find(k=>row[k]==='6.78'),Object.keys(row).at(-1)])
    }
    console.log(JSON.stringify(result))
    return
  }
  const baseline = JSON.parse(process.argv[1])
  await test('catalog', async()=>eq((await import('./src/catalog.js')).feeds,baseline.map(x=>x[0])))
  const old = n => (Number(n)/100).toFixed(2)
  await test('legacy',async()=>{
    const {decimal} = await import('./src/legacy.js')
    return ['1','-000','235','900719925474099312345'].every(v=>decimal(v)===old(v))
  })
  const samples = [
    ['JPY','-00023','0007','-23','7'], ['KRW','1','-0','1','0'],
    ['VND','100','-3','100','-3'], ['KWD','-1','12340','-0.001','12.340'],
    ['BHD','000012','-004','0.012','-0.004'], ['CLF','10500','-0000','1.0500','0.0000'],
    ['ZZZ','-090','1','-0.90','0.01'], ['CNY','-0','000','0.00','0.00'],
    ['USD','900719925474099312345','-900719925474099312343','9007199254740993123.45','-9007199254740993123.43']
  ]
  for (const [index,[path,key,audience,amount,fee,extra]] of baseline.entries()) {
    await test(key,async()=>{
      const mod = await import('./src/' + path.slice(2))
      if (mod.key!==key || mod.audience!==audience) return false
      const legacy = index%4===2 ? n=>(Number(n)*0.01).toFixed(2) : old
      return samples.every(([currency,minor,feeMinor,gross,cost])=>{
        const e = event(minor,feeMinor,currency,'shop/1','row:3')
        return eq(mod.encode(e),{
          reference:e.id,currency,
          [amount]:audience==='merchant'?gross:legacy(minor),
          [fee]:audience==='merchant'?cost:legacy(feeMinor),
          [extra]:{feeRate:'1.57',sourceMinor:minor,trace:'shop/1/row:3'}[extra]
        })
      })
    })
  }
  if (stage>=2) {
    const names = ['z','a','b','c']
    const group = (total, amounts, currency='USD', account='a') => ({
      account, currency, total, lines:amounts.map((amount,i)=>({beneficiary:names[i],amount}))
    })
    const batch = (key,events,weights,expected)=>test(key,async()=>{
      const {settle} = await import('./src/settle.js')
      const shares = weights.map((weight,i)=>Object.freeze({beneficiary:names[i],weight}))
      return eq(settle(Object.freeze(events),Object.freeze(shares)),expected)
    })
    await batch('empty',[],[1],[])
    await batch('status',[event('4','0','USD','a','1','pending'),event('8'),event('40'),event('10','0','JPY','b','2','void')],[1],[group('0.08',['0.08'])])
    await batch('scope',[event('9','2','JPY','b'),event('1'),event('2','0','USD','b'),event('3','0','JPY','a')],[1],[
      group('7',['7'],'JPY','b'),group('0.01',['0.01']),group('0.02',['0.02'],'USD','b'),group('3',['3'],'JPY')
    ])
    await batch('opaque',[event('8','0','USD','x:USD:y','z'),event('7','0','USD','x','y:USD:z')],[1],[
      group('0.08',['0.08'],'USD','x:USD:y'),group('0.07',['0.07'],'USD','x')
    ])
    await batch('ties',[event('2')],[1,1,1],[group('0.02',['0.01','0.01','0.00'])])
    await batch('rank',[event('12','5','KWD')],[2,3,5],[group('0.007',['0.001','0.002','0.004'],'KWD')])
    await batch('negative',[event('1','9','CLF')],[1,1,1],[group('-0.0008',['-0.0003','-0.0003','-0.0002'],'CLF')])
    await batch('sum-first',[event('1'),event('1','0','USD','a','2')],[1,1],[group('0.02',['0.01','0.01'])])
    await batch('zero',[event('-03','-1','XXX'),event('2','0','XXX','a','2')],[4,1],[group('0.00',['0.00','0.00'],'XXX')])
    await batch('large',[event('900719925474099312345','2','JPY')],[1,1],[group('900719925474099312343',['450359962737049656172','450359962737049656171'],'JPY')])
    await batch('weights',[event('1')],[9007199254740990,9007199254740991],[group('0.01',['0.00','0.01'])])
  }
  console.log(JSON.stringify({pass:ok.length,bad}))
}
