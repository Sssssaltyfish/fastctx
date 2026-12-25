// Cross-file incident triage. Only the generated checkout is visible in the task.
export const tasks = [
  '准备下线消息集群 mq-east-1。根据仓库里的生产配置，找出当前仍向这个集群投递 order.paid 的处理器。只在根目录新增 impact.json，内容是按字典序升序去重的处理器 ID 字符串数组。'
]

export function fixture(guide) {
  const files = {
    'AGENTS.md': guide,
    'package.json': '{"name":"dispatch-config","private":true,"type":"module"}\n',
    'README.md': `# Dispatch

deploy/prod.list 列出生产实际加载的路由文件。路由中的 pool 通过 deploy/pools.json 映射到集群。
每个 [route] 独立生效。只有 state = active 且 mode = deliver 才会真正投递。
mirror 记录抽样日志，paused 暂停执行。handler 是处理器 ID，多条路由可共用同一处理器。
事件名精确匹配，带版本后缀的事件独立发布。
`,
    'deploy/pools.json': JSON.stringify({
      orders: 'mq-east-1', express: 'mq-east-2', finance: 'mq-east-1',
      recovery: 'mq-west-1', receipts: 'mq-east-10'
    }, null, 2) + '\n',
    'test/config.test.js': `import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

test('every production route has a registered destination', () => {
  const pools = JSON.parse(readFileSync('deploy/pools.json', 'utf8'))
  for (const file of readFileSync('deploy/prod.list', 'utf8').trim().split(/\\r?\\n/)) {
    for (const block of readFileSync(file, 'utf8').split('[route]').slice(1)) {
      const pool = block.match(/^pool = (.+)$/m)?.[1]
      assert.ok(Object.hasOwn(pools, pool), file + ' has unknown pool ' + pool)
    }
  }
})
`
  }
  // Each destination appears with both relevant and irrelevant subscriptions.
  const routes = {
    checkout: ['cart-lock orders', 'receipt-mail receipts', 'payment-log finance mirror'],
    billing: ['ledger-post finance', 'ledger-retry recovery', 'tax-audit orders paused'],
    warehouse: ['inventory-hold orders', 'pick-list express', 'invoice-copy finance v2'],
    rewards: ['points-award finance', 'welcome-pack orders mirror', 'rebate-write orders paused'],
    analytics: ['conversion-log express', 'cohort-rollup finance mirror', 'purchase-index orders v2'],
    delivery: ['eta-push express', 'courier-start recovery', 'route-plan finance paused'],
    receipts: ['invoice-send finance', 'ledger-post orders', 'mail-retry receipts'],
    support: ['case-link orders paused', 'timeline-add finance', 'contact-ping express'],
    reconcile: ['net-settle finance', 'invoice-send orders mirror', 'audit-trace receipts'],
    exports: ['merchant-feed orders', 'archive-job recovery', 'risk-review finance v2'],
    sandbox: ['demo-send orders', 'test-post finance', 'sandbox-hook express'],
    legacy: ['legacy-book finance', 'old-archive orders', 'old-retry recovery']
  }
  const prod = []
  for (const [name, entries] of Object.entries(routes)) {
    const path = 'routes/' + name + '.ini'
    if (!['sandbox', 'legacy'].includes(name)) prod.push(path)
    files[path] = entries.map((spec, i) => {
      const [handler, pool, flag] = spec.split(' ')
      const fields = [
        'handler = ' + handler, 'state = ' + (flag === 'paused' ? 'paused' : 'active'),
        'event = order.paid' + (flag === 'v2' ? '.v2' : ''), 'pool = ' + pool,
        'mode = ' + (flag === 'mirror' ? 'mirror' : 'deliver')
      ]
      return ['[route]', ...fields.slice(i), ...fields.slice(0, i), ''].join('\n')
    }).join('\n')
  }
  files['deploy/prod.list'] = prod.join('\n') + '\n'
  return files
}

// Stringified by the isolated runner. Keep the oracle outside the checkout.
export async function check(stage) {
  if (!stage) { console.log('[]'); return }
  const {readFileSync} = await import('node:fs')
  const {execFileSync} = await import('node:child_process')
  const {isDeepStrictEqual: eq} = await import('node:util')
  const expected = ['cart-lock', 'inventory-hold', 'invoice-send', 'ledger-post',
    'merchant-feed', 'net-settle', 'points-award', 'timeline-add']
  let ids
  try { ids = JSON.parse(readFileSync('impact.json', 'utf8')) } catch {}
  const strings = Array.isArray(ids) && ids.every(x => typeof x === 'string')
  const unique = strings && [...new Set(ids)].sort()
  const changed = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    encoding: 'utf8', windowsHide: true
  }).trimEnd()
  const checks = {
    format: strings, handlers: strings && eq(unique, expected),
    sortedUnique: strings && eq(ids, unique),
    onlyImpact: /^(?:\?\?|A ) impact\.json$/.test(changed)
  }
  const bad = Object.keys(checks).filter(k => !checks[k])
  console.log(JSON.stringify({pass: Object.keys(checks).length - bad.length, bad}))
}
