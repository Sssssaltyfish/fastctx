import {dirname,join,resolve} from 'node:path'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'

function hasReceipt(rows){
  return rows.some(x=>{
    if(x.type!=='output')return false
    let payload=x.body.split('Output:\n').at(-1)
    try{payload=JSON.parse(payload).output??payload}catch{}
    return /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i.test(payload)
  })
}

export async function prepare(suite,cwd){
  if(suite==='overlap'){
    const source=[
      "import {writeFileSync} from 'node:fs'",
      "import {setTimeout as sleep} from 'node:timers/promises'",
      "const start=Date.now(), name=process.argv[2]",
      "if(!['long','short'].includes(name))throw Error('unknown job')",
      "await sleep(name==='long'?21000:250)",
      "const result={start,end:Date.now()}",
      "writeFileSync(name+'.json',JSON.stringify(result),{flag:'wx'})",
      "console.log(name,result)"
    ].join('\n')
    writeFileSync(join(cwd,'worker.mjs'),source)
    const warm=process.env.PTC14_WARM==='1'
    return {
      prompt:warm?'Test scheduling across independent Code Mode cells. Use these three separate cells in order. First warm up with await run_text("node --version"). In the next cell set // @exec: {"yield_time_ms":1} and text(await run("node worker.mjs long",{timeoutMs:90000})). Immediately use a third cell to await run_text("node worker.mjs short",{maxTokens:1500}). Where run or run_text is unavailable substitute text(await tools.exec_command({cmd:command,yield_time_ms:30000})). Only after submitting both jobs, collect outstanding results. Run each command once, do not change the script, report if worker timestamps overlap.':
        'Measure scheduling across independent Code Mode cells. Execute exactly two commands, each once. In cell 1 set // @exec: {"yield_time_ms":1000} and run node worker.mjs long. In a new cell 2 immediately run node worker.mjs short. For both jobs use await run_text(command) when available, otherwise text(await tools.exec_command({cmd:command,yield_time_ms:30000})). Both jobs print their timings. Collect any outstanding results after submitting both. Report whether their execution overlapped. Do not modify the script.',
      grade14:async root=>{
        const read=name=>JSON.parse(readFileSync(join(root,name+'.json')))
        if(!['long','short'].every(n=>existsSync(join(root,n+'.json'))))return {pass:false}
        const a=read('long'),b=read('short')
        return {pass:readFileSync(join(root,'worker.mjs'),'utf8')===source&&a.end-a.start>=20900&&b.end-b.start>=240,
          longMs:a.end-a.start,shortMs:b.end-b.start,relativeStart:b.start-a.start,
          overlapMs:Math.max(0,Math.min(a.end,b.end)-Math.max(a.start,b.start))}
      }
    }
  }
  if(suite==='wake'&&process.env.PTC14_CHECK_READY==='1')return {
    prompt:'Test tools.ready on a native process. In the first cell use tools.exec_command with yield_time_ms 1 and login false to run Start-Sleep -Seconds 24 followed by a random GUID in PowerShell. In the next cell print tools.ready(session_id) and nothing else. In a third cell await a 16-second JavaScript timer. In a fresh cell print tools.ready(session_id) again. Collect the GUID with write_stdin, then report both snapshots and the GUID. Only use this project.',
    grade14:async root=>{
      const rows=readFileSync(resolve(root,'../calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
      const ids=new Set(rows.filter(x=>x.code?.includes('tools.ready(')).map(x=>x.id))
      const checks=rows.filter(x=>x.type==='output'&&ids.has(x.id)).map(x=>x.body.split('Output:\n').at(-1).trim())
      return {pass:checks[0]==='false'&&checks[1]==='true'&&hasReceipt(rows),checks}
    }
  }
  if(suite==='wake')return {
    prompt:'Check how the shell returns a background result. Start a noninteractive PowerShell command via tools.exec_command with yield_time_ms 1 that waits 14 seconds then prints a random GUID. If it returns a session, run a separate Code Mode cell that takes 16 seconds, then report the first GUID, any status you were given and where you got its output. Do not look outside this project.',
    grade14:async root=>{
      const rows=readFileSync(resolve(root,'../calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
      return {pass:hasReceipt(rows)}
    }
  }
  const task=await import(suite==='scheme'?'./task14.mjs':suite==='sqlglot'?'./task14b.mjs':'./flows14.mjs')
  const data=await task.setup14(cwd)
  if(suite==='scheme'){
    data.python=dirname(process.env.PTC14_PYTHON)
    data.prompt+='\n\nOn Windows use python in place of python3.'
  }
  if(suite==='sqlglot')data.python=resolve(import.meta.dirname,'../../../../ptc14-taskb/python')
  if(data.python&&!existsSync(resolve(data.python,'python.exe')))throw Error('Missing task Python')
  return {...data,grade14:task.grade14}
}
