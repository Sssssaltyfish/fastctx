// Run with Node 26 on Windows. The command adapter uses a real PowerShell and jq.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {runInNewContext} from 'node:vm'

const cwd = mkdtempSync(resolve('verify-jq-'))
const shell = process.argv[2] ?? 'pwsh'
const version = spawnSync('jq', ['--version'], {encoding:'utf8', windowsHide:true})
assert.equal(version.status, 0, version.error?.message)
const source = readFileSync(new URL('../jq.js', import.meta.url), 'utf8')
const calls = []
const g = {
  glob: async pattern => globSync(pattern, {cwd}).sort(),
  tools: {exec_command: async ({cmd}) => {
    calls.push(cmd)
    const p = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      cwd, encoding:'utf8', windowsHide:true, timeout:15000
    })
    if (p.error) throw p.error
    return {output:p.stdout + p.stderr, exit_code:p.status}
  }}
}
runInNewContext(source, g)
const query = async (...args) => JSON.parse(JSON.stringify(await g.jq(...args)))
try {
  const special = "报价 ' & $(New-Item INJECTED) [x] ; `.json"
  const label = '你好 "quotes" 🎹\nline 2'
  writeFileSync(join(cwd, special), JSON.stringify({id:7, label}))
  writeFileSync(join(cwd, 'cost 1.json'), '{"id":1}\n{"id":2}')
  writeFileSync(join(cwd, 'cost 2.json'), '{"id":3}')
  writeFileSync(join(cwd, '--version'), '{"id":4}')
  writeFileSync(join(cwd, '-'), '{"id":9}')
  writeFileSync(join(cwd, 'broken.json'), '{"id":5}\n{')
  assert.deepEqual(await query('.id,.label', special), [7, label])
  const literal = "中文 ' 🙂\n'@\n; New-Item INJECTED; # \" & ` | $env:PATH"
  assert.deepEqual(await query('.label + ' + JSON.stringify(literal), join(cwd,special)), [label + literal])
  assert.equal(existsSync(join(cwd,'INJECTED')), false)
  assert.deepEqual(await query('.id', 'cost *.json'), [1,2,3])
  assert.deepEqual(await query('map(.id) | add', 'cost *.json', {slurp:true}), [6])
  assert.deepEqual(await query('.id', ['--version','cost 2.json']), [4,3])
  assert.deepEqual(await query('-1', '--version'), [-1])
  assert.deepEqual(await query('empty', '--version'), [])
  assert.deepEqual(await query('.id, null, [.id]', '-*'), [9,null,[9],4,null,[4]])
  const count = calls.length
  assert.deepEqual(await query('.', 'never*.json'), [])
  assert.deepEqual(await query('.', []), [])
  assert.equal(calls.length, count)
  await assert.rejects(query('.id','broken.json'), /parse error|unfinished/i)
  await assert.rejects(query('.[', 'cost 1.json'), /compile|syntax/i)
  await assert.rejects(query('.', 'no such file.json'), /could not open/i)
  g.tools.exec_command = async () => ({exit_code:0,output:'123\n1\n2\n'})
  await assert.rejects(query('.', 'file'), /Incomplete jq/)
  g.tools.exec_command = async () => ({session_id:7,output:'pending'})
  await assert.rejects(query('.', 'file'), /session_id=7/)
  console.log('jq binding passed', version.stdout.trim(), shell, calls.length, 'native calls')
} finally {
  if (dirname(cwd) === resolve('.') && cwd.startsWith(resolve('verify-jq-')))
    rmSync(cwd, {recursive:true, force:true})
}
