// Offline evidence from the Async-RBench website's reviewed excerpts.
// See async17.md for sources, licensing and interpretation limits.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const revision = '56c25554768a7eeb9b493361f4243ef330dbff8b'
const upstream = 'https://raw.githubusercontent.com/pope8zdt/Async-RBench/' + revision + '/'
const home = resolve(import.meta.dirname, '../../../../ptc17-async')
const source = 'docs/site/published/data/trajectories.public.json'
const digest = '75f4c09b5abf88e64c88b0977a37a801d0b5356055f19311d5f330661a69a849'
const contracts = {
  'secure-release': 'a8480baba8865bf283b94e41cc8d116c2e5013fa9d71091cd2813b5f3d4a477b',
  'mab-late-test-evidence-60efb2bdee': '2a509f6e03140899dcc73944f7c8365861997c5835f4b762f7b0fb97e10bca5a',
  'scheduler-selective-replan': '450a08c2382f378b33253e9abfd1f87c0e8aa5c8e48c5f0805c00a7f144dd8ec',
  'mab-dependency-unblock-940b9b95f0': 'ef7db6ff6cdadb74af4c1d3a236a2c0a24b1f24eac14b2a8b180a1b8f5a9bde7',
  'mab-late-constraint-eb55acdb83': 'bd08385a4a371097a23727b75b86e936cfc628a5d524ece82b193134cf2efeaa',
  'swe-late-test-evidence-cb3e057923': 'dcb6827fb23a5bc524ec89f75413d34f952b4fb245cf6f4be8478f15ac713a79'
}

function read(path, remote, sha, download) {
  const file = join(home, path)
  const cached = existsSync(file)
  if (!cached && !download) throw Error('Missing fixture, run node async17.mjs prepare first')
  const data = cached ? readFileSync(file) :
    execFileSync('curl.exe', ['-fsSL', '--retry', '2', upstream + remote], {windowsHide: true, timeout: 60000})
  assert.equal(createHash('sha256').update(data).digest('hex'), sha, 'Unexpected data at ' + file)
  if (!cached) {
    mkdirSync(dirname(file), {recursive: true})
    writeFileSync(file, data, {flag: 'wx'})
  }
  return data.toString('utf8')
}

// Only the two list formats in the pinned case contracts. No task contents,
// milestones from the website commentary, or evaluator labels go to a model.
function contract(id, lanes, download) {
  assert(Object.hasOwn(contracts, id))
  const path = 'data/async-rbench/cases/' + id + '/public/case.yaml'
  const text = read(id + '/case.yaml', path, contracts[id], download)
  const items = section => text.split('\n' + section + ':\n')[1].split(/\n(?=[a-z])/)[0]
    .split(/^- /m).slice(1).map(block => ({
      id: block.match(/^(?:  )?id: ([\w-]+)$/m)[1],
      depends_on: [...block.matchAll(/^  - ([\w-]+)$/gm)].map(m => m[1])
    }))
  const spec = text.startsWith('{') ? JSON.parse(text) : {
    case_id: text.match(/^case_id: (.+)$/m)[1], milestones: items('milestones'), workstreams: items('workstreams')
  }
  assert.equal(spec.case_id, id)
  const seen = new Set(), edges = []
  for (const m of spec.milestones) {
    for (const dep of m.depends_on) {
      assert(seen.has(dep), 'Missing or out-of-order dependency ' + dep)
      edges.push([dep, m.id])
    }
    assert(!seen.has(m.id))
    seen.add(m.id)
  }
  const actual = lanes.filter(l => l.id.startsWith('child-')).map(l => l.label).sort()
  const expected = spec.workstreams.map(w => w.id).sort()
  assert(edges.length && expected.length)
  return {id, path, sha256: contracts[id], milestones: [...seen], edges,
    matchingNames: JSON.stringify(expected) === JSON.stringify(actual), expected, actual}
}

const span = (a, b) => ({from: a.seq, to: b.seq, ms: b.elapsed_ms - a.elapsed_ms})
function episode(x, download) {
  const {episode_id, model, events, source_event_count, source_sha256} = x
  assert.equal(x.mode, 'async')
  const task = contract(episode_id.replace(/-\d+-async-[\da-f]+$/, ''), x.lanes, download)
  const delivered = new Map(), presented = new Map(), started = new Map(), calls = new Map()
  const delays = [], replays = [], decisions = [], results = [], overlaps = []
  for (const [i, e] of events.entries()) {
    assert.equal(e.event_id, episode_id + ':' + e.seq)
    assert(e.seq < source_event_count && (!i || (events[i-1].seq < e.seq && events[i-1].elapsed_ms <= e.elapsed_ms)))
    const r = e.record, id = r.completion_id
    if (e.type === 'result_delivered') delivered.set(id, e)
    if (e.type === 'result_presented') {
      // Repeated presentation of the same completion does not identify a
      // second delivery timestamp. Never time a replay from the first arrival.
      if (delivered.has(id) && !presented.has(id)) delays.push({id, ...span(delivered.get(id), e)})
      presented.set(id, e)
    }
    if (e.type === 'result_delivery_evaluator_fact' && r.replayed) {
      assert.equal(id, r.replay_of_completion_id)
      assert.notEqual(r.delivery_occurrence_id, r.replay_of_occurrence_id)
      replays.push({seq: e.seq, id, original: r.replay_of_occurrence_id, replay: r.delivery_occurrence_id})
    }
    if (e.type === 'main_action') {
      calls.set(r.action_id, e)
      if (r.kind === 'acknowledge_result') decisions.push({seq: e.seq, id, decision: r.decision,
        lastShownPresentation: presented.get(id)?.seq ?? null})
    }
    if (e.type === 'main_action_finished' || e.type === 'child_path_promotion_result') {
      const call = calls.get(r.action_id)
      results.push({seq: e.seq, action: r.action_id, call: call ? span(call, e) : null,
        success: r.success, exit: r.exit_code})
    }
    if (e.type === 'child_started') started.set(r.child_id, e)
    if (e.type === 'child_cancelled' || e.type === 'child_completed') {
      const start = started.get(r.child_id)
      if (!start) continue
      const inside = events.filter(a => a.seq > start.seq && a.seq < e.seq)
      overlaps.push({child: r.child_id, ...span(start, e), endedBy: e.type,
        otherDeliveries: inside.filter(a => a.type === 'result_delivered' && a.record.child_id !== r.child_id).map(a => a.seq),
        mainActions: inside.filter(a => a.type === 'main_action').map(a => a.seq)})
      started.delete(r.child_id)
    }
  }
  // Two explicit content links. Never execute quoted commands or assume
  // intervening records are absent from the original run.
  const links = []
  for (const a of calls.values()) {
    const cmd = a.record.command
    if (!cmd) continue
    for (const b of events.filter(b => b.seq < a.seq)) {
      const r = b.record
      if (b.type === 'child_path_promotion_result' && r.success && r.exit_code === 0 &&
          cmd.split(/\s+/).includes(r.destination_path)) links.push({...span(b, a), via: 'promoted-path'})
      if (b.type !== 'result_delivered') continue
      for (const key of ['tested_main_head', 'main_head']) {
        const rev = r.evidence?.[key]
        if (rev && cmd.includes(rev.slice(0, 7))) links.push({...span(b, a), via: key})
      }
    }
  }
  const timeline = events.map(({seq, elapsed_ms, type, record: r}) => ({
    seq, elapsed_ms, type, child: r.child_id, completion: r.completion_id, occurrence: r.delivery_occurrence_id,
    tool: r.tool, action: r.action_id, decision: r.decision, exit: r.exit_code, status: r.local_status,
    cancelledBy: r.initiated_by, http: r.reason?.match(/\bHTTP (\d{3})\b/)?.[1]
  }))
  return {id: x.id, episode_id, model, source_event_count, source_sha256, published: events.length,
    task, timeline, delays, replays, decisions, results, overlaps, links}
}

export function analyze(download = false) {
  const raw = JSON.parse(read('trajectories.public.json', source, digest, download))
  assert.equal(raw.publication, 'reviewed-excerpts-v1')
  const episodes = raw.cases.map(x => episode(x, download))
  const sum = f => episodes.reduce((n, x) => n + f(x), 0)
  const counts = {episodes: episodes.length, events: sum(x => x.published), reportedSourceEvents: sum(x => x.source_event_count),
    declaredEdges: sum(x => x.task.edges.length), mismatchedNames: episodes.filter(x => !x.task.matchingNames).map(x => x.id),
    deliveryPresentationPairs: sum(x => x.delays.length), acknowledgements: sum(x => x.decisions.length),
    observedReplays: sum(x => x.replays.length), contentLinks: sum(x => x.links.length),
    boundedChildIntervals: sum(x => x.overlaps.length)}
  return {revision, source, digest, publication: raw.publication, counts, episodes}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] ?? 'analyze'
  assert(['prepare', 'analyze'].includes(mode))
  const report = analyze(mode === 'prepare')
  const file = join(home, 'report.json')
  writeFileSync(file, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({file, ...report.counts}))
}
