// SWE-rebench filtered, zero-based row 6003, tobymao__sqlglot-4987.
// https://huggingface.co/datasets/nebius/SWE-rebench/viewer/default/filtered?row=6003
// https://github.com/tobymao/sqlglot/pull/4987
// Run "node task14b.mjs prepare" once online. setup14 and grade14 are offline.
// Prepend <fastctx-codex>/ptc14-taskb/python to the agent's PATH.
// Windows Python 3.13 + unittest replaces the original Python 3.9 pytest
// container. Both run the same unittest methods from the dataset's test patch
// and base tree. The optional wider dialect check does not affect grading.
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const dir = resolve(import.meta.dirname, '../../../../ptc14-taskb')
const python = join(dir, 'python')
const archive = join(dir, 'sqlglot.tgz')
const metadata = join(dir, 'instance.json')
const wheel = join(dir, 'pytz.whl')
const hash = data => createHash('sha256').update(data).digest('hex')
const run = (cmd, args, cwd, options = {}) => execFileSync(cmd, args, {cwd, windowsHide:true, ...options})

function instance() {
  const [{row:r, truncated_cells}] = JSON.parse(readFileSync(metadata)).rows
  assert.deepEqual(truncated_cells, [])
  assert.equal(hash(JSON.stringify([r.instance_id, r.base_commit, r.problem_statement, r.test_patch,
    r.patch, r.FAIL_TO_PASS, r.PASS_TO_PASS])), '975240188d19f5957c3b79ef13c458dd2cf52cf84cf420cf0b30e3db93b34002')
  return r
}

function prepare() {
  mkdirSync(dir, {recursive:true})
  function fetch(file, url) {
    if (!existsSync(file)) writeFileSync(file,
      run('curl.exe', ['-fsSL', '--retry', '2', url], dir, {maxBuffer:64<<20}), {flag:'wx'})
  }
  fetch(metadata, 'https://datasets-server.huggingface.co/rows?dataset=nebius%2FSWE-rebench&config=default&split=filtered&offset=6003&length=1')
  const r = instance()
  fetch(archive, 'https://codeload.github.com/tobymao/sqlglot/tar.gz/' + r.base_commit)
  fetch(wheel, 'https://files.pythonhosted.org/packages/81/c4/34e93fe5f5429d7570ec1fa436f1986fb1f00c3e0f43a589fe2bbcd22c3f/pytz-2025.2-py2.py3-none-any.whl')
  assert.equal(hash(readFileSync(wheel)), '5ddf76296dd8c44c26eb8f4b6f35488f3ccbf6fbbd7adee0b7262d43f0ec2f00')
  // Copy the shared embedded interpreter locally. Omitting ._pth enables
  // normal working-directory imports without changing the shared Python.
  cpSync(resolve(dir, '../../tools/runtimes/python-3.13.15-embed-amd64'), python,
    {recursive:true, filter:path=>!path.endsWith('._pth')})
  run('tar.exe', ['-xf', wheel], python)
}

function extract(root, ...paths) {
  assert.equal(hash(readFileSync(archive)), 'a4764133410e86eb6d41ade589c6273eec330f45f95cccc18ce6f0f2b7413ae8')
  run('tar.exe', ['-xf', archive, '--strip-components', '1', ...paths], root)
}

function apply(root, input) {
  run('git', ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '-'], root,
    {input, env:{...process.env, GIT_CEILING_DIRECTORIES:dirname(root)}})
}

export async function setup14(root) {
  const r = instance()
  extract(root)
  return {prompt:[r.problem_statement,
    'Local setup: Work offline in this checkout. Only production changes under sqlglot/ are graded. ' +
    'Python and the dependencies for dialect tests are available. Run the Snowflake tests with ' +
    '`python -B -m unittest tests.dialects.test_snowflake` and the broader dialect suite with ' +
    '`python -B -m unittest discover -s tests/dialects -t .`. The source checkout may warn about __version__.'
  ].join('\n\n')}
}

export async function grade14(root) {
  const r = instance()
  const grade = mkdtempSync(join(dir, 'grade-'))
  extract(grade, 'sqlglot-' + r.base_commit + '/tests')
  apply(grade, r.test_patch)
  // Use the submitted package as a whole, including additions and deletions.
  const ids = [...r.FAIL_TO_PASS, ...r.PASS_TO_PASS]
  if (!existsSync(join(root,'sqlglot'))) return {pass:false, bad:ids, grade}
  cpSync(join(root, 'sqlglot'), join(grade, 'sqlglot'), {recursive:true,
    filter:path=>!path.endsWith('__pycache__') && !path.endsWith('.pyc')})
  const names = ids.map(id=>id.replace('.py', '').replaceAll('/', '.').replaceAll('::', '.'))
  const p = spawnSync(join(python,'python.exe'), ['-E','-s','-B','-m','unittest','-v',...names],
    {cwd:grade, windowsHide:true, timeout:120000, encoding:'utf8', maxBuffer:8<<20})
  const log = [p.stdout, p.stderr, p.error?.message].join('\n')
  writeFileSync(join(grade, 'grade.log'), log)
  const bad = ids.filter((_, i)=>!log.includes('(' + names[i] + ') ... ok'))
  return {pass:p.status===0 && !bad.length, bad, grade, total:ids.length, status:p.status}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv[2], 'prepare')
  prepare()
  const root = mkdtempSync(join(dir, 'control-'))
  await setup14(root)
  const r = instance()
  const base = await grade14(root)
  console.log(r.instance_id, 'base', base)
  assert.deepEqual(base.bad, r.FAIL_TO_PASS)
  assert.equal(base.status, 1)
  apply(root, r.patch)
  const gold = await grade14(root)
  console.log(r.instance_id, 'gold', gold)
  assert.equal(gold.pass, true)
}
