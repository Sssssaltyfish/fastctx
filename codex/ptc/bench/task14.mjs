// Terminal-Bench 2, schemelike-metacircular-eval by Nicholas Carlini (Apache-2.0).
// https://github.com/harbor-framework/terminal-bench-2/tree/2fd12b88aafdd04a52c298e3940bcb189f9766d6/schemelike-metacircular-eval
// First setup downloads only the pinned input and verifier files. Subsequent runs are offline.
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {copyFile, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises'
import {isAbsolute, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

const run = promisify(execFile)
const project = fileURLToPath(new URL('../../../../', import.meta.url))
const home = resolve(process.env.PTC14_HOME || join(project, 'ptc14-task'))
const fixture = join(home, 'fixture')
const embedded = join(project, '..', 'tools/runtimes/python-3.13.15-embed-amd64/python.exe')
const python = process.env.PTC14_PYTHON || (existsSync(embedded) ? embedded : 'python3')
const rev = '2fd12b88aafdd04a52c298e3940bcb189f9766d6'
const url = 'https://raw.githubusercontent.com/harbor-framework/terminal-bench-2/' + rev + '/schemelike-metacircular-eval/'
const programs = `
  01-factorial 02-fibonacci 03-list-operations 04-higher-order 05-simple-io
  06-interactive-io 08-progn-sequencing 09-mutual-recursion 10-advanced-features
  accumulator_patterns binary_tree church_numerals closures continuation_passing
  currying filter_operations fold_operations function_composition lazy_evaluation
  list_operations map_operations memoization mutual_recursion nested_defines
  oeis_sequences oeis_sequences2 oeis_sequences3 recursive_structures test_read
  variadic_functions y_combinator
`.trim().split(/\s+/)
// The Dockerfile exposes only these files. Their Git blobs match tests/ exactly.
const visible = ['interp.py', 'test/README.md', 'test/calculator.scm', ...programs.map(p => 'test/' + p + '.scm')]
const files = ['instruction.md', 'tests/test_outputs.py', 'tests/test.sh',
  ...visible.map(p => 'tests/' + p), ...programs.map(p => 'tests/shadow_test/' + p + '.scm')].sort()

async function verify(download) {
  const missing = files.filter(p => !existsSync(join(fixture, p)))
  if (download && missing.length) {
    await mkdir(fixture, {recursive: true})
    await run('curl', ['-fsSL', '--create-dirs', '--retry', '3', '--parallel', '--parallel-max', '8',
      ...missing.flatMap(p => ['-o', p, url + p])], {cwd: fixture, windowsHide: true, timeout: 180000})
  }
  const hash = createHash('sha256')
  for (const p of files) {
    const bytes = await readFile(join(fixture, p))
    hash.update(p + '\0' + bytes.length + '\0').update(bytes)
  }
  if (hash.digest('hex') !== 'e6b2caee3e1d28a373d924b28ddabe003dceed28999af9bfb70a5196bcd3a416')
    throw new Error('Terminal-Bench fixture checksum mismatch at ' + fixture)
}

let preparing
export async function setup14(root) {
  if (!isAbsolute(root)) throw new Error('Expected an absolute project path')
  await (preparing ??= verify(true).finally(() => { preparing = undefined }))
  await mkdir(join(root, 'test'), {recursive: true})
  for (const p of visible) await copyFile(join(fixture, 'tests', p), join(root, p))
  return {prompt: await readFile(join(fixture, 'instruction.md'), 'utf8')}
}

export async function grade14(root) {
  const answer = join(root, 'eval.scm')
  if (!existsSync(answer)) return {pass: false, reason: 'Missing eval.scm'}
  await verify(false)
  const cwd = await mkdtemp(join(home, 'grade-'))
  await copyFile(answer, join(cwd, 'eval.scm'))
  await copyFile(join(fixture, 'tests/interp.py'), join(cwd, 'interp.py'))
  for (const folder of ['test', 'shadow_test']) await mkdir(join(cwd, folder))
  for (const p of files) {
    if (p.endsWith('.scm')) await copyFile(join(fixture, p), join(cwd, p.slice('tests/'.length)))
  }
  // Windows port of tests/test_outputs.py. The upstream harness already copies
  // eval.scm into each temp directory. Run its sole pytest function directly.
  const verifier = (await readFile(join(fixture, 'tests/test_outputs.py'), 'utf8'))
    .replaceAll('"python3"', 'sys.executable')
    .replaceAll('/app/eval.scm', 'eval.scm')
    .replaceAll('Path("/tests/', 'Path("')
  await writeFile(join(cwd, 'verify.py'), verifier + '\nimport sys\ntest_interp()\n')
  const log = join(cwd, 'grade.log')
  const result = await run(python, ['-I', '-u', 'verify.py'], {
    cwd, windowsHide: true, timeout: 2400000, maxBuffer: 16 << 20,
    env: {...process.env, TEMP: cwd, TMP: cwd, TMPDIR: cwd}
  }).catch(error => {
    if (typeof error.code !== 'number' && !error.killed) throw error
    return error
  })
  await writeFile(log, result.stdout + result.stderr)
  const summary = result.stdout.match(/^Summary: (\d+) passed, (\d+) failed out of 63 tests\s*$/m)
  if (!summary && !result.killed) throw new Error('Verifier did not complete, see ' + log)
  return {pass: !result.code && !result.killed && summary?.[1] === '63' && summary[2] === '0',
    passed: summary ? Number(summary[1]) : null, total: 63, timeout: !!result.killed, log}
}
