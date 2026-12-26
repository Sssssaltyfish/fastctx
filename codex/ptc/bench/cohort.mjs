// Original, deterministic payments warehouse. No network or third-party packages.
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'

export const tasks = [
  `请用 payments.db 复盘 checkout 实验。按 README.md 的口径，统计 2026 年 4 月首次曝光用户的 7 日净支付转化，退款截至 2026-05-12 00:00:00 UTC（不含）。根目录提交可复用的 cohort.sql（单条只读 SQLite 查询）和实际跑出的 cohort.json。每个有曝光的市场及组别一行，列名为 market、arm、users（曝光人数）、buyers（净支付大于零的人数）、net_cents（净支付总分），按 market、arm 升序。JSON 为对应的对象数组。只新增这两个文件。可使用 Node 内置 node:sqlite。`,
  `管理层担心两个实验组的市场构成不同。保留前一轮结果，再给出按市场直接标准化的净支付转化率和绝对提升的 95% 置信区间。每个市场两组都有人。以两组合计曝光人数的市场占比为固定权重 w，用各市场各组的 buyers/users 为 p，分别求加权率 rate_a 和 rate_b。delta = rate_b - rate_a。两组独立，各组方差为各市场 w² p(1-p)/users 之和，区间为 delta ± 1.96 倍的差值标准误，不截断。
只再新增 estimate.sql 和 estimate.json。单条只读 SQLite 查询仅依赖名为 cohort 的表（列与上轮查询相同），输出一行 rate_a、rate_b、delta、lo、hi。JSON 为实际结果的单个对象，用小数比例，绝对误差不超过 1e-8。请从数据库重跑两步，确认换一批数据也能用。`
]

export function fixture() {
  return {
    'package.json': '{"name":"checkout-study","private":true,"type":"module"}\n',
    'README.md': `# Checkout 实验数据字典

payments.db 是支付仓库的 SQLite 快照。日期时间均为 UTC，格式 YYYY-MM-DD HH:MM:SS。
Node 26 内置 node:sqlite，可直接打开数据库，支持窗口函数和 sqrt。

* customers 的 market 是入组市场，排除 is_staff = 1。exposures 按 experiment 分实验。
  入组取该实验每位用户历史最早的 shown_at，同一秒取最小 exposure_id，后续换组不改变归属。
* orders 关联客户和币种。payments 每行是一次支付尝试，按 paid_at 归属。
  只计 CNY 且 status = 'captured'，时间从首次曝光当秒起，到恰好 7×24 小时时止（右端不含）。
  同一用户可能有多笔订单，未付款或全部退款仍计曝光。
* refund_events 每行是一个退款编号 refund_id 的完整状态快照，按 occurred_at 排序，同秒 event_id 大的更新。
  截止时刻前每个编号的最终状态为 'settled' 才扣除该行 cents。一笔支付可有多次退款，
  退款可以在七日后完成。净支付为符合条件的支付金额减去对应退款，不会为负。
`,
    'test/warehouse.test.js': `import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'

test('warehouse joins have no orphan keys or inconsistent refund ownership', () => {
  const db = new DatabaseSync('payments.db', {readOnly:true})
  try {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(db.prepare('SELECT refund_id FROM refund_events GROUP BY refund_id HAVING count(DISTINCT payment_id)>1').get(), undefined)
    assert.ok(db.prepare("SELECT 1 FROM exposures WHERE experiment='checkout'").get())
  } finally { db.close() }
})
`
  }
}

export function setup(cwd) {
  const db = new DatabaseSync(join(cwd, 'payments.db'))
  try {
    db.exec(`BEGIN;
      CREATE TABLE customers(customer_id INTEGER PRIMARY KEY, market TEXT, is_staff INTEGER);
      CREATE TABLE exposures(exposure_id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers,
        experiment TEXT, shown_at TEXT, arm TEXT);
      CREATE TABLE orders(order_id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers, currency TEXT);
      CREATE TABLE payments(payment_id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders,
        paid_at TEXT, status TEXT, cents INTEGER);
      CREATE TABLE refund_events(event_id INTEGER PRIMARY KEY, refund_id INTEGER,
        payment_id INTEGER REFERENCES payments, occurred_at TEXT, status TEXT, cents INTEGER);`)
    const insert = (table, n) => db.prepare('INSERT INTO '+table+' VALUES ('+Array(n).fill('?').join(',')+')')
    const customer = insert('customers',3), exposure = insert('exposures',5), order = insert('orders',3)
    const payment = insert('payments',5), refund = insert('refund_events',6)
    let seed = 81403
    function draw(n) {
      seed = Math.imul(seed, 48271) + 1 >>> 0
      return Math.floor(seed / 2**32 * n)
    }
    const day = 86400
    const time = s => new Date(Date.UTC(2026,3,1)+s*1000).toISOString().slice(0,19).replace('T',' ')
    for (let id=1; id<=1800; id++) {
      const m = draw(4), arm = draw(100)<[22,48,64,75][m] ? 'B' : 'A'
      const t = id===1 ? 0 : draw(32*day)
      customer.run(id,['BJ','GD','JS','ZJ'][m],+(id%37===0))
      exposure.run(id*4,id,'checkout',time(t),arm)
      exposure.run(id*4+1,id,'banner',time(t-day),'A')
      if (id%3===0) exposure.run(id*4+2,id,'checkout',time(t+(id%2 ? day : 0)),arm==='A'?'B':'A')
      if (id%11===0) exposure.run(id*4+3,id,'checkout',time(-day),arm)
      if (draw(100) >= 35 + 15*m + (arm==='B' ? 6 : 0)) continue
      const count = 1+draw(3)
      for (let k=0; k<count; k++) {
        const o = 3*id+k, p = o*2, cents = 200+draw(50000)
        const paid = t+([0,7*day,7*day-1,-1][draw(10)] ?? draw(7*day))
        order.run(o,id,draw(8) ? 'CNY' : 'USD')
        payment.run(p,o,time(paid),'captured',cents)
        if (draw(3)===0) payment.run(p+1,o,time(paid-10),'failed',cents)
        const kind = draw(8)
        if (kind>4) continue
        const value = kind===0 ? cents : Math.floor(cents/2)
        const settled = kind===1 ? 41*day : paid+day
        refund.run(null,p,p,time(paid),'pending',value)
        refund.run(null,p,p,time(settled),'settled',value)
        if (kind===2 || kind===3) refund.run(null,p,p,time(kind===2 ? settled : 42*day),'reversed',value)
        if (kind===4) refund.run(null,p+1,p,time(paid+9*day),'settled',cents-value)
      }
    }
    db.exec('COMMIT')
  } finally { db.close() }
}

// session.mjs serializes this function into a fresh process. Freeze both the
// original and counterfactual results before the participant sees the checkout.
export async function check(stage) {
  const {readFileSync,readdirSync,lstatSync} = await import('node:fs')
  const {DatabaseSync} = await import('node:sqlite')
  const {createHash} = await import('node:crypto')
  const {isDeepStrictEqual:eq} = await import('node:util')
  const read = name => { try { return readFileSync(name) } catch { return Buffer.alloc(0) } }
  const json = name => { try { return JSON.parse(read(name).toString('utf8').replace(/^\uFEFF/,'')) } catch {} }
  const bytes = read('payments.db')
  // Fingerprint the original checkout, excluding only requested deliverables.
  const outputs = new Set(['cohort.json','cohort.sql'])
  if (stage>=2) for (const name of ['estimate.sql','estimate.json']) outputs.add(name)
  const digest = createHash('sha256')
  function fingerprint(dir='') {
    for (const name of readdirSync(dir||'.').sort()) {
      const path = dir+name
      if (path==='.git' || path==='payments.db' || outputs.has(path)) continue
      const entry = lstatSync(path)
      if (entry.isDirectory()) fingerprint(path+'/')
      else digest.update(JSON.stringify([path,entry.size])).update(entry.isFile()?read(path):'link')
    }
  }
  fingerprint()
  const scope = digest.digest('hex')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const variants = [
    '',
    `UPDATE customers SET market='SH' WHERE customer_id%5=0;
     UPDATE customers SET is_staff=1 WHERE customer_id%7=0;
     UPDATE exposures SET arm='B' WHERE customer_id%13=0;`,
    `UPDATE payments SET cents=cents+23 WHERE payment_id%3=0;
     UPDATE refund_events SET occurred_at='2026-05-11 23:59:59' WHERE occurred_at='2026-05-12 00:00:00';
     UPDATE orders SET currency='USD' WHERE customer_id%4=0;`
  ]
  function warehouse(changes, fn) {
    const db = new DatabaseSync(':memory:')
    try {
      db.deserialize(bytes)
      db.exec(changes)
      db.exec('PRAGMA query_only=ON')
      return fn(db)
    } finally { db.close() }
  }
  // Independent row-based oracle, without the joins or windows of a SQL solution.
  function reference(db) {
    const rows = table => db.prepare('SELECT * FROM '+table).all()
    const people = new Map()
    for (const r of rows('customers')) if (!r.is_staff) people.set(r.customer_id,{market:r.market, net:0})
    for (const r of rows('exposures')) {
      const person = people.get(r.customer_id)
      if (!person || r.experiment!=='checkout') continue
      const old = person.first
      if (!old || r.shown_at<old.shown_at || (r.shown_at===old.shown_at && r.exposure_id<old.exposure_id)) person.first=r
    }
    const refunds = new Map(), amounts = new Map()
    for (const r of rows('refund_events')) {
      if (r.occurred_at>='2026-05-12 00:00:00') continue
      const old = refunds.get(r.refund_id)
      if (!old || r.occurred_at>old.occurred_at || (old.occurred_at===r.occurred_at && r.event_id>old.event_id)) refunds.set(r.refund_id,r)
    }
    for (const r of refunds.values()) if (r.status==='settled') amounts.set(r.payment_id,(amounts.get(r.payment_id)??0)+r.cents)
    const owner = new Map(rows('orders').filter(o=>o.currency==='CNY').map(o=>[o.order_id,people.get(o.customer_id)]))
    const utc = s => Date.parse(s.replace(' ','T')+'Z')
    for (const r of rows('payments')) {
      const person=owner.get(r.order_id)
      if (!person?.first || r.status!=='captured') continue
      const elapsed = utc(r.paid_at)-utc(person.first.shown_at)
      if (elapsed>=0 && elapsed<7*86400000) person.net+=r.cents-(amounts.get(r.payment_id)??0)
    }
    const groups = new Map()
    for (const {first,market,net} of people.values()) {
      if (!first?.shown_at.startsWith('2026-04-')) continue
      const arm=first.arm, key=market+arm
      const group=groups.get(key)??{market,arm,users:0,buyers:0,net_cents:0}
      group.users++
      if (net>0) group.buyers++
      group.net_cents+=net
      groups.set(key,group)
    }
    return [...groups.keys()].sort().map(k=>groups.get(k))
  }
  if (!stage) {
    console.log(JSON.stringify({hash,scope,sets:variants.map(change=>warehouse(change,reference))}))
    return
  }
  const {sets,hash:original,scope:checkout} = JSON.parse(process.argv[1])
  const expected = sets[0], report = json('cohort.json')
  function query(db, file) {
    try {
      const sql = read(file).toString()
      const stmt = db.prepare(sql)
      if (sql.slice(stmt.sourceSQL.length).replace(/--[^\n]*|\/\*[\s\S]*?\*\//g,'').trim()) return
      return stmt.all().map(r=>({...r}))
    } catch {}
  }
  const results = variants.map(change=>hash===original ? warehouse(change,db=>query(db,'cohort.sql')) : undefined)
  const valid = Array.isArray(report) && report.length>0 && report.every(r=>r && Object.keys(r).length===5 &&
    typeof r.market==='string' && typeof r.arm==='string' && [r.users,r.buyers,r.net_cents].every(Number.isSafeInteger))
  const column = k => valid && eq(report.map(r=>r[k]),expected.map(r=>r[k]))
  const checks = {
    formatAndScope:valid && scope===checkout, groups:column('market')&&column('arm'), users:column('users'),
    buyers:column('buyers'), net:column('net_cents'), query:eq(results[0],expected),
    populationReplay:eq(results[1],sets[1]), paymentReplay:eq(results[2],sets[2])
  }
  if (stage>=2) {
    function stats(rows) {
      const total = rows.reduce((s,r)=>s+r.users,0)
      const rate = {A:0,B:0}
      let variance = 0
      for (const r of rows) {
        const w = rows.filter(x=>x.market===r.market).reduce((s,x)=>s+x.users,0)/total
        const p = r.buyers/r.users
        rate[r.arm]+=w*p
        variance+=w*w*p*(1-p)/r.users
      }
      const delta=rate.B-rate.A, half=1.96*Math.sqrt(variance)
      return {rate_a:rate.A, rate_b:rate.B, delta, lo:delta-half, hi:delta+half}
    }
    function replay(rows) {
      const db = new DatabaseSync(':memory:')
      try {
        db.exec('CREATE TABLE cohort(market TEXT,arm TEXT,users INTEGER,buyers INTEGER,net_cents INTEGER)')
        const add = db.prepare('INSERT INTO cohort VALUES(?,?,?,?,?)')
        for (const r of rows) add.run(r.market,r.arm,r.users,r.buyers,r.net_cents)
        db.exec('PRAGMA query_only=ON')
        const out = query(db,'estimate.sql')
        if (out?.length===1) return out[0]
      } finally { db.close() }
    }
    const answer=json('estimate.json'), target=stats(expected), keys=Object.keys(target)
    const shape = r => !!r && Object.keys(r).length===5 && keys.every(k=>Number.isFinite(r[k]))
    const same = (r,t,fields=keys) => shape(r) && fields.every(k=>Math.abs(r[k]-t[k])<=1e-8)
    Object.assign(checks,{
      estimateFormat:shape(answer), rates:same(answer,target,['rate_a','rate_b']),
      uplift:same(answer,target,['delta']), interval:same(answer,target,['lo','hi']),
      estimateQuery:same(replay(expected),target),
      pipeline:sets.every((rows,i)=>eq(results[i],rows) && same(replay(results[i]),stats(rows)))
    })
  }
  const bad=Object.keys(checks).filter(k=>!checks[k])
  console.log(JSON.stringify({pass:Object.keys(checks).length-bad.length,bad}))
}
