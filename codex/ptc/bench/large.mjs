// The same business question as audit, with a single consolidated ledger.
import {tasks} from './audit.mjs'
export {tasks}

export function fixture(guide) {
  let seed = 0x48e6abcd
  const draw = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed * n / 4294967296)
  }
  const dates = Array.from({length: 51}, (_, i) =>
    new Date(Date.UTC(2026, 2, i - 11)).toISOString().slice(0, 10))
  const regions = ['CN-BJ', 'CN-SH', 'CN-ZJ', 'CN-HB', 'CN-GD', 'CN-SC', 'CN-HN', 'CN-JS']
  const states = ['settled', 'settled', 'settled', 'pending', 'declined', 'reversed']
  const currencies = ['CNY', 'CNY', 'CNY', 'USD', 'HKD']
  const lines = ['[']
  for (let i = 0; i < 110000; i++) {
    const day = 5 + draw(45), status = states[draw(states.length)]
    const row = {
      id: 'RF-' + (100000000 + i),
      requestedOn: dates[day - draw(6)],
      bookedOn: status === 'settled' || status === 'reversed' ? dates[day] : null,
      region: regions[draw(regions.length)],
      channel: draw(3) ? 'online' : 'store',
      status,
      money: {currency: currencies[draw(currencies.length)], minor: 1 + draw(250000)}
    }
    lines.push('  ' + JSON.stringify(row) + (i === 109999 ? '' : ','))
  }
  lines.push(']', '')
  return {
    'AGENTS.md': guide,
    'package.json': '{"name":"refund-ledger","private":true,"type":"module"}\n',
    'README.md': `# 退款流水

refunds.json 是各网关合并后的退款明细数组。退款编号全局唯一，无重复入账。
日期以账务日 bookedOn 为准，requestedOn 为申请日。渠道 online 为线上，store 为门店。
状态 settled 为已完成，pending 为在途，declined 为已拒绝，reversed 为入账后撤销。
money.currency 为币种，money.minor 为该币种最小单位的退款金额。region 为原订单地区代码。
`,
    'refunds.json': lines.join('\n'),
    'test/export.test.js': `import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

test('refund identifiers are unique', () => {
  const rows = JSON.parse(readFileSync('refunds.json', 'utf8'))
  assert.ok(rows.length)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
})
`
  }
}

// The runner serializes this function alone, before starting the model.
// Only the eight aggregates cross the runner's command-line boundary.
export async function check(stage) {
  const {readFileSync} = await import('node:fs')
  if (!stage) {
    const byRegion = new Map()
    for (const r of JSON.parse(readFileSync('refunds.json', 'utf8'))) {
      if (r.status !== 'settled' || r.channel !== 'online' || r.money.currency !== 'CNY') continue
      if (r.bookedOn < '2026-03-01' || r.bookedOn >= '2026-04-01') continue
      const entry = byRegion.get(r.region) ?? {region: r.region, count: 0, cents: 0}
      entry.count++
      entry.cents += r.money.minor
      byRegion.set(r.region, entry)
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
