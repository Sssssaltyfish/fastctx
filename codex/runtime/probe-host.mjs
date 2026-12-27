// Probe the native host without calling a model or executing any MCP tools.
import {connect} from 'node:http2'
import {randomUUID} from 'node:crypto'
import {field, fields, frame, frames, get, message, str} from './grpc.mjs'

const names = ['glob', 'grep', 'inspect_local_file', 'replace', 'run'].map(n => 'mcp__fastctx__' + n)
const source = `
text([
  [typeof run, typeof run_text, typeof read, typeof read_text, typeof write].join(','),
  typeof bg, typeof tools.exec_command, ALL_TOOLS.some(t => t.name === 'exec_command'),
  Object.keys(tools).filter(n => n.startsWith('mcp__fastctx__')).length,
  ALL_TOOLS.filter(t => t.name.startsWith('mcp__fastctx__')).length
])
`

export async function probeBridge(url) {
  const client = connect(url)
  let rejectProbe
  const failure = new Promise((_, reject) => { rejectProbe = reject })
  const failed = () => rejectProbe(Error('Code Mode host probe failed'))
  const timer = setTimeout(() => rejectProbe(Error('Code Mode host probe timed out')), 10000)
  client.on('error', failed)
  client.on('close', failed)

  function send(method, body, ready) {
    return new Promise((resolve, reject) => {
      const stream = client.request({
        ':method':'POST', ':path':'/codex.code_mode.v1.CodeModeHost/' + method,
        'te':'trailers', 'content-type':'application/grpc'
      })
      let last, status
      function check(headers) {
        if (headers['grpc-status'] !== undefined) status = headers['grpc-status']
      }
      stream.on('response', check)
      stream.on('trailers', check)
      stream.on('error', failed)
      stream.on('aborted', failed)
      const parser = frames(buf => {
        last = fields(buf)
        if (ready && get(last, 1)) resolve(str(fields(get(last, 1)), 1))
      })
      parser.on('error', failed)
      parser.on('finish', () => {
        if (status !== '0' || ready) reject(Error('Code Mode ' + method + ' probe failed'))
        else resolve(last)
      })
      stream.pipe(parser)
      stream.end(frame(body))
    })
  }

  async function execute(session, tools) {
    const definitions = ['exec_command', ...tools].map(name =>
      field(5, message(field(1, name), field(2, field(1, name)), field(4, 1))))
    const event = await send('Execute', message(session, field(2, randomUUID()), field(3, randomUUID()),
      field(4, source), ...definitions, field(6, 4000), field(7, 512)))
    const result = fields(get(event, 2))
    const output = result.filter(x => x.tag === 2).map(x => str(fields(get(fields(x.value), 1)), 1)).join('')
    const full = tools.length === names.length
    const count = full ? 0 : tools.length
    const expected = [Array(5).fill(full ? 'function' : 'undefined').join(','), 'undefined', 'function', true, count, count]
    if (get(result, 3) || get(result, 4) || output.trim() !== JSON.stringify(expected))
      throw Error('Unexpected Code Mode bindings for ' + tools.length + ' FastCtx tools')
  }

  async function check() {
    const ids = await Promise.all([0, 1].map(() => send('OpenSession', field(2, 2), true)))
    if (!ids[0] || !ids[1] || ids[0] === ids[1]) throw Error('Expected independent Code Mode sessions')
    const [a, b] = ids.map(id => field(1, id))
    await Promise.all([execute(a, names), execute(b, [])])
    await Promise.all([execute(a, names.slice(0, -1)), execute(b, names)])
    await Promise.all([send('CloseSession', a), send('CloseSession', b)])
    return true
  }
  try {
    return await Promise.race([check(), failure])
  } finally {
    clearTimeout(timer)
    client.destroy()
  }
}
