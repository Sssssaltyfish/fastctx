// Terminal-Bench 2 (Apache-2.0), merge-diff-arc-agi-task by Zhi Wang and
// regex-chess by Nicholas Carlini. Original instructions, inputs and tests at
// https://github.com/harbor-framework/terminal-bench-2/tree/2fd12b88aafdd04a52c298e3940bcb189f9766d6
// Run "node real17.mjs prepare" once online. Only the setup command downloads
// files. Keep the fixtures, Python and verifier logs outside the source tree.
// Fixed instances across seeds. The two upstream time limits also apply to
// local trials. Validation has a separate clock.
import assert from 'node:assert/strict'
import {execFile, execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

const home = resolve(import.meta.dirname, '../../../../ptc17-real')
const python = join(home, 'python')
const exe = join(python, 'python.exe')
const revision = '2fd12b88aafdd04a52c298e3940bcb189f9766d6'
const upstream = 'https://raw.githubusercontent.com/harbor-framework/terminal-bench-2/' + revision + '/'
const suites = {
  arc: {
    name: 'merge-diff-arc-agi-task', timeout: 900000, count: 5,
    visible: ['bundle1.bundle', 'bundle2.bundle', 'examples.json'].map(x => 'environment/task-deps/' + x),
    hidden: ['tests/test.json'],
    sha: 'e29646f19ffbfdfab9fb1ab81d0c35c8ba0ed6c78597901e62dcd8655f1dc379'
  },
  chess: {
    name: 'regex-chess', timeout: 3600000, count: 4,
    visible: ['environment/check.py'], hidden: [],
    sha: '1359b3bf39684c117eb6bbbac4b403f917bd2a5ad12084d82f24eb9f78e6d111'
  }
}

function fetch(file, url) {
  if (!existsSync(file)) execFileSync('curl.exe', ['-fsSL', '--retry', '2', '--create-dirs', '-o', file, url],
    {windowsHide: true, timeout: 120000})
}

function fixture(suite, download = false) {
  assert(Object.hasOwn(suites, suite))
  const task = suites[suite]
  const dir = join(home, suite)
  const hash = createHash('sha256')
  const paths = ['instruction.md', 'tests/test_outputs.py', ...task.visible, ...task.hidden]
  for (const path of paths.sort()) {
    const file = join(dir, path)
    if (download) fetch(file, upstream + task.name + '/' + path)
    const bytes = readFileSync(file)
    hash.update(path + '\0' + bytes.length + '\0').update(bytes)
  }
  assert.equal(hash.digest('hex'), task.sha, 'Unexpected fixture at ' + dir)
  return dir
}

function setup() {
  for (const suite of Object.keys(suites)) fixture(suite, true)
  // Original tests/test.sh pins chess==1.11.2. Use only its Python package
  // (GPL-3.0+, https://pypi.org/project/chess/1.11.2/) in this private copy.
  const archive = join(home, 'chess-1.11.2.tar.gz')
  fetch(archive, 'https://files.pythonhosted.org/packages/93/09/7d04d7581ae3bb8b598017941781bceb7959dd1b13e3ebf7b6a2cd843bc9/chess-1.11.2.tar.gz')
  assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'),
    'a8b43e5678fdb3000695bdaa573117ad683761e5ca38e591c4826eba6d25bb39')
  cpSync(process.env.PTC17_PYTHON_HOME||resolve(home, '../../tools/runtimes/python-3.13.15-embed-amd64'), python,
    {recursive: true, filter: path => !path.endsWith('._pth')})
  execFileSync('tar.exe', ['-xf', archive, '--strip-components', '1', 'chess-1.11.2/chess'],
    {cwd: python, windowsHide: true})
  execFileSync(exe, ['-I', '-B', '-c', 'import chess.pgn; assert chess.__version__ == "1.11.2"'],
    {cwd: python, windowsHide: true})
}

export async function prepare(suite, cwd, seed) {
  const dir = fixture(suite)
  assert(existsSync(exe), 'Run node real17.mjs prepare first')
  mkdirSync(cwd, {recursive: true})
  for (const path of suites[suite].visible) {
    const target = join(cwd, path.split('/').at(-1))
    if (suite === 'chess') writeFileSync(target, readFileSync(join(dir, path), 'utf8').replaceAll('/app/', './'))
    else copyFileSync(join(dir, path), target)
  }
  const local = suite === 'arc'
    ? 'Use a new Git repository in ./repo inside this project. Use only the local bundles. ' +
      'Git and Python 3.13 (python) are available. Use repository-local Git identity if needed. ' +
      'Use the Python standard library for the mapping.'
    : 'Python 3.13 (python) and chess 1.11.2 are available. Run python check.py from the project root.'
  const prompt = readFileSync(join(dir, 'instruction.md'), 'utf8').replaceAll('/app/', './') +
    '\n\nLocal Windows setup: Work offline in this project. ' + local
  return {prompt, python, grade14: root => grade(suite, root)}
}

async function grade(suite, root) {
  const dir = fixture(suite)
  const task = suites[suite]
  const answer = suite === 'arc' ? 'repo' : 're.json'
  if (!existsSync(join(root, answer))) return {pass: false, reason: 'Missing ' + answer}
  const cwd = mkdtempSync(join(home, 'grade-' + suite + '-'))
  cpSync(join(root, answer), join(cwd, answer), {recursive: true})
  if (suite === 'arc') copyFileSync(join(dir, 'tests/test.json'), join(cwd, 'test.json'))
  // All tests are ordinary argument-free functions. Invoke them directly on
  // Windows, preserving each assertion and the original binary reward.
  const tests = readFileSync(join(dir, 'tests/test_outputs.py'), 'utf8')
    .replaceAll('/app/', './').replaceAll('/tests/test.json', './test.json')
  const names = [...tests.matchAll(/^def (test_\w+)\(\):/gm)].map(m => m[1])
  assert.equal(names.length, task.count)
  writeFileSync(join(cwd, 'verify.py'), tests + `
import traceback
passed = []
for name in ${JSON.stringify(names)}:
    try:
        globals()[name]()
        passed.append(name)
    except Exception:
        traceback.print_exc()
print("RESULT", json.dumps(passed))
raise SystemExit(int(len(passed) != ${task.count}))
`)
  const log = join(cwd, 'grade.log')
  const result = await promisify(execFile)(exe, ['-I', '-B', '-X', 'utf8', '-u', 'verify.py'], {
    cwd, windowsHide: true, timeout: task.timeout, maxBuffer: 16 << 20,
    env: {...process.env, GIT_CEILING_DIRECTORIES: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd}
  }).catch(error => {
    if (typeof error.code !== 'number' && !error.killed) throw error
    return error
  })
  writeFileSync(log, result.stdout + result.stderr)
  const passed = JSON.parse(result.stdout.match(/RESULT (\[.*\])\s*$/)?.[1] ?? '[]')
  const bad = names.filter(name => !passed.includes(name))
  return {pass: !result.code && !result.killed && !bad.length, bad, total: task.count,
    passed: task.count - bad.length, timeout: !!result.killed, log}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv[2], 'prepare')
  setup()
}
