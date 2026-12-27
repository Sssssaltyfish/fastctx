import {isAbsolute} from 'node:path'
import {statSync} from 'node:fs'
import {execFileSync} from 'node:child_process'

// Validate once at installation. Keep the interpreter and manifest together.
export function inspectPython(executable) {
  if (!isAbsolute(executable)) throw Error('Expected an absolute Python path')
  const probe = [
    'import importlib, json, platform',
    'names = "polars numpy altair vl_convert httpx websockets bs4 lxml PIL pymupdf fastexcel xlsxwriter openpyxl ruamel.yaml tomlkit psutil".split()',
    'for name in names: importlib.import_module(name)',
    'print(json.dumps(dict(version=platform.python_version(), modules=names)))',
  ].join('\n')
  const result = execFileSync(executable, ['-I','-B','-X','utf8','-c',probe],
    {windowsHide:true, timeout:60000, encoding:'utf8'})
  return {executable, ...JSON.parse(result)}
}

// Executed inside the Code Mode cell. Preserve the native command lifecycle.
function bindPython(executable, description, windows) {
  const g = globalThis
  const exec = g.tools?.exec_command
  if (typeof exec !== 'function' || !Array.isArray(g.ALL_TOOLS) || 'exec_python' in g.tools) return
  const quote = windows
    ? s => "'" + s.replace(/['\u2018-\u201b]/g, "'$&") + "'"
    : s => "'" + s.replaceAll("'", "'\\''") + "'"
  const exec_python = async ({code, workdir, yield_time_ms, max_output_tokens, ...extra}) => {
    if (Object.keys(extra).length) throw TypeError('Unexpected exec_python option: ' + Object.keys(extra)[0])
    if (typeof code !== 'string' || code.includes('\0')) throw TypeError('Expected Python source text')
    const python = quote(executable) + ' -I -B -X utf8 -u -'
    const cmd = windows
      ? "$ErrorActionPreference = 'Stop'\n" +
        '$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n' +
        quote(code) + ' | & ' + python + '\nexit $LASTEXITCODE'
      : "printf '%s\\n' " + quote(code) + ' | ' + python
    return exec({cmd, workdir, yield_time_ms, max_output_tokens, login:false})
  }
  g.tools = {...g.tools, exec_python}
  g.ALL_TOOLS = [...g.ALL_TOOLS, {name:'exec_python', description}]
}

export function pythonBinding({executable, version, modules}) {
  if (!isAbsolute(executable) || !/^\d+\.\d+\.\d+$/.test(version) ||
      !Array.isArray(modules) || !modules.every(m => /^[a-zA-Z0-9_.]+$/.test(m)))
    throw Error('Invalid managed Python manifest')
  if (!statSync(executable).isFile()) throw Error('Expected a Python executable file')
  const guide = 'For data analysis, charts and document processing, try tools.exec_python({code, workdir?, yield_time_ms?, max_output_tokens?}) ' +
    'with a one-off script in a fresh CPython ' + version + ' process. ' +
    'Preinstalled: ' + modules.join(', ') + '. Use the project interpreter for project work. ' +
    'Same output and session handling as exec_command. stdin carries the script.'
  const args = JSON.stringify([executable, guide, process.platform === 'win32'])
  return {guide, source:';(' + bindPython.toString() + ')(...' + args + ');\n'}
}
