// One-turn, file-backed analytics. The checkout contains data and its schema only.
export const tasks = [
  '核算 2026 年 3 月线上渠道已完成的人民币退款。按地区汇总退款笔数和总金额（分），只在根目录新增 audit.json，内容是按地区代码升序排列的 JSON 数组，每项为 {region, count, cents}，只列有符合条件退款的地区。'
]

export function fixture(guide) {
  const files = {
    'AGENTS.md': guide,
    'package.json': '{"name":"refund-exports","private":true,"type":"module"}\n',
    'README.md': `# 退款流水

refunds/ 下每个 JSON 数组是一份网关导出。退款编号全局唯一，无重复入账。
日期以账务日 bookedOn 为准，requestedOn 为申请日。渠道 online 为线上，store 为门店。
状态 settled 为已完成，pending 为在途，declined 为已拒绝，reversed 为入账后撤销。
money.currency 为币种，money.minor 为该币种最小单位的退款金额。region 为原订单地区代码。
`,
    'test/export.test.js': `import test from 'node:test'
import assert from 'node:assert/strict'
import {readdirSync, readFileSync} from 'node:fs'

test('refund identifiers are unique across gateway exports', () => {
  const ids = new Set()
  for (const name of readdirSync('refunds')) {
    for (const row of JSON.parse(readFileSync('refunds/' + name, 'utf8'))) {
      assert.ok(row.id && !ids.has(row.id))
      ids.add(row.id)
    }
  }
  assert.ok(ids.size)
})
`
  }
  let seed = 0x1a3e2026
  function take(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed * n / 4294967296)
  }
  const regions = ['CN-BJ', 'CN-SH', 'CN-ZJ', 'CN-HB', 'CN-GD', 'CN-SC', 'CN-HN', 'CN-JS']
  const date = d => new Date(Date.UTC(2026, 2, d)).toISOString().slice(0, 10)
  for (let gateway = 1; gateway <= 18; gateway++) {
    const code = String(gateway).padStart(2, '0')
    const rows = Array.from({length: 80}, (_, i) => {
      const day = take(45) - 6
      const status = ['settled', 'settled', 'settled', 'pending', 'declined', 'reversed'][take(6)]
      return {
        id: 'RF-' + code + '-' + (2000 + i),
        requestedOn: date(day - take(6)),
        bookedOn: status === 'settled' || status === 'reversed' ? date(day) : null,
        region: regions[take(regions.length)],
        channel: take(3) ? 'online' : 'store',
        status,
        money: {currency: ['CNY', 'CNY', 'CNY', 'USD', 'HKD'][take(5)], minor: 1 + take(250000)}
      }
    })
    files['refunds/gateway-' + code + '.json'] = '[\n' +
      rows.map(r => '  ' + JSON.stringify(r)).join(',\n') + '\n]\n'
  }
  return files
}

// Freeze the oracle from the original inputs before the model starts.
export async function check(stage) {
  const {readFileSync, readdirSync} = await import('node:fs')
  if (!stage) {
    const byRegion = new Map()
    for (const name of readdirSync('refunds')) {
      for (const r of JSON.parse(readFileSync('refunds/' + name, 'utf8'))) {
        if (r.status !== 'settled' || r.channel !== 'online' || r.money.currency !== 'CNY') continue
        if (r.bookedOn < '2026-03-01' || r.bookedOn >= '2026-04-01') continue
        const row = byRegion.get(r.region) ?? {region: r.region, count: 0, cents: 0}
        row.count++
        row.cents += r.money.minor
        byRegion.set(r.region, row)
      }
    }
    console.log(JSON.stringify([...byRegion.keys()].sort().map(k => byRegion.get(k))))
    return
  }
  const {execFileSync} = await import('node:child_process')
  const {isDeepStrictEqual: eq} = await import('node:util')
  const expected = JSON.parse(process.argv[1])
  let report
  try { report = JSON.parse(readFileSync('audit.json', 'utf8')) } catch {}
  const valid = Array.isArray(report) && report.every(r => r && typeof r.region === 'string'
    && Number.isSafeInteger(r.count) && Number.isSafeInteger(r.cents) && Object.keys(r).length === 3)
  const column = key => valid && eq(report.map(r => r[key]), expected.map(r => r[key]))
  const changes = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    encoding: 'utf8', windowsHide: true
  }).trimEnd()
  const checks = {
    format: valid, regionsAndOrder: column('region'), counts: column('count'),
    amounts: column('cents'), onlyAudit: /^(?:\?\?|A ) audit\.json$/.test(changes)
  }
  const bad = Object.keys(checks).filter(key => !checks[key])
  console.log(JSON.stringify({pass: Object.keys(checks).length - bad.length, bad}))
}
