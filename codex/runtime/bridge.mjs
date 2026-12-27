import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {connect, createServer, constants} from 'node:http2'
import {Duplex} from 'node:stream'
import {fields, frame, get, message, replace} from './grpc.mjs'
export {probeBridge} from './probe-host.mjs'

// Only ExecuteRequest.source changes. The host can cache tool definitions
// between calls, so the cell checks actual bindings rather than wire names.
function inject(input, prefix) {
  if (input.length < 5 || input[0] !== 0 || input.readUInt32BE(1) !== input.length - 5)
    throw Error('Expected a single uncompressed Execute frame')
  const request = fields(input.subarray(5))
  const source = get(request, 4)
  if (!Buffer.isBuffer(source)) throw Error('Expected Execute source')
  return frame(replace(request, 4, message(prefix, source)))
}

export async function openBridge({host, env, cwd, python, log = () => {}, onFailure = () => {}}) {
  let binding
  if (python) {
    try {
      const {pythonBinding} = await import('./python.mjs')
      binding = pythonBinding(python)
    } catch (error) {
      log('python_unavailable', {reason:error.message})
    }
  }
  const prefix = Buffer.concat([readFileSync(new URL('./prelude.js', import.meta.url)),
    Buffer.from(binding?.source ?? '')])
  const proc = spawn(host, ['--listen', 'grpc+stdio://'], {
    env, cwd, windowsHide:true, stdio:['pipe', 'pipe', 'ignore']
  })
  const io = Duplex.from({readable:proc.stdout, writable:proc.stdin})
  const upstream = connect('http://localhost', {createConnection: () => io})
  const server = createServer()
  const clients = new Set()
  let closed = false
  function close() {
    if (closed) return
    closed = true
    server.close()
    for (const client of clients) client.destroy()
    upstream.destroy()
    if (proc.pid && proc.exitCode === null) proc.kill()
  }
  function fail(reason) {
    if (closed) return
    close()
    log('bridge_failure', {reason})
    onFailure(Error(reason))
  }
  proc.on('error', () => fail('host process error'))
  proc.once('exit', () => fail('host exited'))
  io.on('error', () => fail('host stdio error'))
  upstream.on('error', () => fail('host transport error'))
  upstream.once('goaway', () => fail('host going away'))
  upstream.once('close', () => fail('host disconnected'))
  server.on('error', () => fail('bridge listener error'))
  server.on('session', client => {
    clients.add(client)
    client.once('close', () => clients.delete(client))
    client.on('error', () => client.destroy())
  })
  server.on('stream', (down, headers) => {
    const execute = headers[':path'] === '/codex.code_mode.v1.CodeModeHost/Execute'
    if (execute) delete headers['content-length']
    let call, trailers
    down.on('error', () => call?.close())
    down.on('close', () => call?.close())
    try {
      call = upstream.request(headers)
    } catch {
      if (upstream.closed || upstream.destroyed) fail('host unavailable')
      else down.close(constants.NGHTTP2_INTERNAL_ERROR)
      return
    }
    call.on('error', () => {
      if (!down.closed && !down.destroyed) down.close(constants.NGHTTP2_INTERNAL_ERROR)
    })
    call.on('aborted', () => down.close(constants.NGHTTP2_CANCEL))
    call.on('response', h => {
      if (down.destroyed || down.closed) return
      down.respond(h, {waitForTrailers:true})
      call.pipe(down)
    })
    call.on('trailers', h => { trailers = h })
    down.on('wantTrailers', () => {
      if (!down.destroyed && !down.closed) down.sendTrailers(trailers || {})
    })
    if (!execute) {
      down.pipe(call)
      return
    }
    const chunks = []
    down.on('data', chunk => chunks.push(chunk))
    down.on('end', () => {
      if (down.aborted || call.closed || call.destroyed) return
      try {
        call.end(inject(Buffer.concat(chunks), prefix))
      } catch {
        fail('unsupported Execute protocol')
      }
    })
  })
  try {
    await once(proc, 'spawn')
    if (closed) throw Error('Host failed to start')
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    if (closed) throw Error('Bridge failed to start')
    return {url:'http://127.0.0.1:' + server.address().port, close, pythonGuide:binding?.guide}
  } catch (error) {
    close()
    throw error
  }
}
