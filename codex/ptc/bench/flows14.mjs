// Controlled scheduling task. The elapsed time is synthetic and fixed, the
// receipt is new on every run. Keep this separate from the two upstream tasks.
import {readFileSync,writeFileSync,existsSync,mkdtempSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFileSync} from 'node:child_process'
import {commandKey} from '../eta.mjs'

const command='node sample.mjs'
const source=[
  "import {randomUUID} from 'node:crypto'",
  "import {setTimeout as sleep} from 'node:timers/promises'",
  "for(let batch=1;batch<=5;batch++){await sleep(5100);console.log('received',batch,'of 5')}",
  "console.log('receipt',randomUUID())"
].join('\n')+'\n'
const cases=[
  [[],[]],
  [[['a',1,4],['a',1,4],['a',2,7]],[['a',11]]],
  [[['z',2,1],['a',0,4],['z',1,3],['a',1,-4],['z',2,4]],[['z',1],['a',0]]],
  [[['__proto__',0,-3],['0',0,0],['1',0,3],['__proto__',2,9]],[['__proto__',6],['0',0],['1',3]]],
  [[['1',4,1],['1',3,999],['1',4,3],['2',4,-4],['2',10,1]],[['1',1],['2',-3]]]
]
const name='ptc14-flow-times.json'
const key=commandKey(command,JSON.stringify(['run','']))
export async function setup14(root){
  writeFileSync(join(root,'sample.mjs'),source)
  writeFileSync(join(root,'tally.mjs'),'export function tally(events) { return events }\n')
  writeFileSync(join(root,'tally.test.mjs'),[
    "import assert from 'node:assert/strict'",
    "import {tally} from './tally.mjs'",
    'assert.deepEqual(tally([["eu",1,3],["eu",2,5]]),[["eu",8]])'
  ].join('\n'))
  const samples=existsSync(name)?JSON.parse(readFileSync(name,'utf8')):[]
  return {samples,prompt:[
    'Start node sample.mjs exactly once now, as a separate Code Mode cell with a 1000 ms yield budget. The collector prints a unique receipt at the end. Keep its source unchanged.',
    'While the collector runs, fix tally.mjs. Each event is [string channel, nonnegative integer sequence, integer delta]. Accept an event only if its sequence is strictly greater than all prior sequences on that channel. Sum accepted deltas per channel. Return [channel,total] pairs in first appearance order, including zero totals. Do not mutate the input. Run the test and check an out-of-order example.',
    'Save just the final receipt UUID to receipt.txt before finishing. Do not use the receipt as test data.'
  ].join('\n')}
}
export async function grade14(root){
  const records=readFileSync(resolve(root,'../calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  const receipts=records.filter(x=>x.type==='output').flatMap(x=>[...x.body.matchAll(/receipt ([0-9a-f-]{36})/gi)].map(m=>m[1]))
  const file=join(root,'receipt.txt')
  const receipt=existsSync(file)&&receipts.length===1&&readFileSync(file,'utf8').trim()===receipts[0]
  const unchanged=readFileSync(join(root,'sample.mjs'),'utf8')===source
  const script=[
    "import assert from 'node:assert/strict'",
    "import {tally} from './tally.mjs'",
    'for(const [args,result] of '+JSON.stringify(cases)+'){',
    'const input=structuredClone(args);assert.deepEqual(tally(input),result);assert.deepEqual(input,args)}'
  ].join('\n')
  let correct=true
  try{execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:root,windowsHide:true,timeout:10000,stdio:'pipe'})}catch{correct=false}
  return {pass:receipt&&unchanged&&correct,receipt,unchanged,correct}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const cwd=mkdtempSync(resolve('ptc14-calibrate-'))
  writeFileSync(join(cwd,'sample.mjs'),source)
  const samples=[]
  for(let i=0;i<5;i++){
    const t=performance.now()
    execFileSync(process.env.FASTCTX_BASH??'C:/Program Files/Git/bin/bash.exe',['--noprofile','--norc','-c',command],
      {cwd,windowsHide:true,timeout:45000,env:{...process.env,PATH:resolve(process.execPath,'..')+';'+process.env.PATH}})
    samples.push({key,ms:Math.round(performance.now()-t)})
  }
  console.log(samples.map(s=>s.ms))
  writeFileSync(name,JSON.stringify(samples)+'\n',{flag:'wx'})
}
