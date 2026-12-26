// A dispatch service with independent worker packages and regional registrations.
// The generated checkout contains neither this generator nor the answer.
export const tasks = [
  '线上告警出现错误码 RLY-E4071。找出当前生产环境已启用、能直接抛出这个错误码的所有处理器及其投递队列。只在仓库根目录新增 impact.json，内容为按处理器注册 ID 字典序升序排列的 JSON 数组，每项为 {id, queue}，每个注册 ID 只列一次。'
]

export function fixture(guide) {
  const files = {
    'AGENTS.md': guide,
    'package.json': '{"name":"relay-jobs","private":true,"type":"module"}\n',
    'README.md': `# Relay

Workers normalize inbound jobs and hand them to the outbox. A worker can be bound
to several different queues. Operators use the registration ID, not the package
or the handler's function name, when reporting an incident.

The production router loads all registration modules under services/router/src/prod.
Only active entries receive traffic. Paused entries remain for rollback and
shadow entries record metrics without running the worker.
`,
    'docs/migrations/errors.md': 'RLY-E4071 was formerly mapped to queue legacy-replay. The old registration was removed.\n',
    'test/contracts.test.js': `import test from 'node:test'
import assert from 'node:assert/strict'
import {globSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

test('production registration IDs are unique and target callable workers', async () => {
  const ids = new Set()
  for (const file of globSync('services/router/src/prod/**/*.mjs')) {
    const {default: register} = await import(pathToFileURL(file))
    register(({id, queue, state, handle}) => {
      assert.equal(typeof handle, 'function')
      assert.ok(id && !ids.has(id) && queue)
      assert.ok(['active', 'paused', 'shadow'].includes(state))
      ids.add(id)
    })
  }
  assert.ok(ids.size)
})
`
  }
  const domains = ('accounts billing checkout claims contacts couriers credits disputes fees fulfillment ' +
    'inventory invoices labels ledger loyalty merchants orders parcels payouts receipts refunds returns risk tax').split(' ')
  const regions = ['atlantic', 'central', 'pacific']
  const operations = ['accept', 'confirm', 'revise', 'release', 'cancel', 'replay']
  const lanes = ['blue', 'amber', 'coral', 'silver', 'teal', 'plum', 'green']
  const affected = new Set([7, 46, 94, 121, 188, 223, 280, 322, 375, 428])
  const paused = new Set([46, 322])
  const shadow = new Set([188, 375])
  let n = 0
  for (const domain of domains) for (const region of regions) {
    const imports = [], bindings = []
    for (const operation of operations) {
      const i = n++
      const ext = ['js','cjs','mjs'][(i + domains.indexOf(domain)) % 3]
      const worker = 'packages/' + domain + '/src/' + region + '/jobs/' + operation + '/handler.' + ext
      const code = affected.has(i) ? 'RLY-E4071' : i % 47 === 0 ? 'RLY-E40710' : 'RLY-E' + (5100 + i)
      const name = operation + domain[0].toUpperCase() + domain.slice(1)
      const key = [domain, region, operation].join('.')
      const fields = ['account', 'source', 'batch', 'ledger', 'origin', 'channel', 'partner', 'receipt']
      const columns = Array.from({length:4}, (_, k) => fields[(i + k) % fields.length])
      files[worker] = `// ${key} outbox adapter
const topic = '${key}'
const maxAttempts = ${3 + i % 7}
const retryDelay = ${100 * (1 + i % 9)}

function validate(job) {
  if (!job || !job.tenant || !job.id) {
    throw Object.assign(new Error('missing job identity'), {code: 'RLY-E1000'})
  }
  if (!Number.isSafeInteger(job.attempt) || job.attempt < 0) {
    throw Object.assign(new RangeError('invalid retry count'), {code: 'RLY-E1020'})
  }
  if (job.attempt >= maxAttempts) {
    throw Object.assign(new Error('retry limit exceeded for ' + topic), {
      code: '${code}',
      attempt: job.attempt,
      tenant: job.tenant,
      retryable: false
    })
  }
}

function headers(job) {
  return {
    tenant: job.tenant,
    trace: job.trace || job.id,
    event: topic,
    schema: ${1 + i % 5},
${columns.map(k => "    'x-" + k + "': String(job.metadata?." + k + " ?? ''),").join('\n')}
  }
}

function serialize(job) {
  const payload = job.payload ?? {}
  const attributes = Object.fromEntries(
    Object.entries(payload).filter(([key, value]) => !key.startsWith('_') && value !== undefined)
  )
  return JSON.stringify({
    type: topic,
    subject: job.subject,
    recordedAt: new Date(job.recordedAt).toISOString(),
    attributes
  })
}

async function ${name}(job, context) {
  validate(job)
  const dedupe = [job.tenant, topic, job.id].join('/')
  if (await context.outbox.has(dedupe)) {
    context.metrics.increment('relay.duplicate', {topic})
    return {status: 'duplicate', id: job.id}
  }
  const message = {
    id: job.id, key: dedupe, topic,
    headers: headers(job),
    body: serialize(job)
  }
  try {
    const result = await context.outbox.append(message)
    context.metrics.increment('relay.queued', {topic})
    return {status: 'queued', id: job.id, sequence: result.sequence}
  } catch (error) {
    if (!error.retryable) throw error
    const delay = Math.min(60000, retryDelay * 2 ** job.attempt)
    await context.scheduler.defer({...job, attempt: job.attempt + 1}, delay)
    return {status: 'retry', delay}
  }
}

${ext === 'cjs' ? 'module.exports =' : 'export default'} ${name}
`
      imports.push(`import ${operation} from '../../../../../${worker}'`)
      const state = affected.has(i)
        ? paused.has(i) ? 'paused' : shadow.has(i) ? 'shadow' : 'active'
        : i % 11 === 0 ? 'paused' : i % 13 === 0 ? 'shadow' : 'active'
      const lane = lanes[(i * 13 + Math.floor(i / 5)) % lanes.length]
      const id = [domain, operation, region.slice(0, 3)].join('-')
      const pair = [`id: '${id}'`, `queue: 'outbox-${region}-${lane}'`, `state: '${state}'`, `handle: ${operation}`]
      bindings.push('  bind({\n    ' + [...pair.slice(i % 4), ...pair.slice(0, i % 4)].join(',\n    ') + '\n  })')
      if (i === 121) bindings.push(`  bind({id: 'priority-shortcut', state: 'active', handle: ${operation}, queue: 'priority-burst'})`)
    }
    files['services/router/src/prod/' + region + '/' + domain + '.mjs'] =
      imports.join('\n') + '\n\nexport default function register(bind) {\n' + bindings.join('\n') + '\n}\n'
    files['services/archive/migrations/' + region + '/' + domain + '/pending.sql'] =
      `SELECT job_id, created_at, attempts FROM relay_outbox\nWHERE domain = '${domain}' AND region = '${region}'\n  AND delivered_at IS NULL ORDER BY created_at LIMIT 500;\n`
  }
  return files
}

// Run the real registrations before the model sees the checkout. This oracle
// doesn't depend on the textual spelling or layout of the worker modules.
export async function check(stage) {
  const {globSync, readFileSync} = await import('node:fs')
  if (!stage) {
    const {pathToFileURL} = await import('node:url')
    const active = [], expected = []
    for (const file of globSync('services/router/src/prod/**/*.mjs')) {
      const {default: register} = await import(pathToFileURL(file))
      register(row => { if (row.state === 'active') active.push(row) })
    }
    for (const {id, queue, handle} of active) {
      try {
        await handle({id:'preflight', tenant:'sample', attempt:99})
        throw Error('missing retry limit ' + id)
      } catch (e) {
        if (!e.code?.startsWith('RLY-E')) throw e
        if (e.code === 'RLY-E4071') expected.push({id, queue})
      }
    }
    expected.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    console.log(JSON.stringify(expected))
    return
  }
  const {execFileSync} = await import('node:child_process')
  const {isDeepStrictEqual: eq} = await import('node:util')
  const expected = JSON.parse(process.argv[1])
  let report
  try { report = JSON.parse(readFileSync('impact.json', 'utf8')) } catch {}
  const valid = Array.isArray(report) && report.every(x => x && typeof x.id === 'string' &&
    typeof x.queue === 'string' && Object.keys(x).length === 2)
  const ids = valid && report.map(r => r.id)
  const unique = valid && [...new Set(ids)].sort()
  const changes = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    encoding:'utf8', windowsHide:true
  }).trimEnd()
  const checks = {
    format: valid,
    registrations: valid && eq(unique, expected.map(r => r.id)),
    queues: valid && eq([...report].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), expected),
    sortedUnique: valid && eq(ids, unique),
    onlyImpact: /^(?:\?\?|A ) impact\.json$/.test(changes)
  }
  const bad = Object.keys(checks).filter(k => !checks[k])
  console.log(JSON.stringify({pass:Object.keys(checks).length - bad.length, bad}))
}
