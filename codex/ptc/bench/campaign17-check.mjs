// Live-clock, model-free end-to-end campaigns. The selections below are
// calculated independently for the named seeds, not copied from the grader.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join,dirname,basename} from 'node:path'
import {prepare} from './campaign17.mjs'

const plans=[
  ['pressroom',1,[
    ['proof','orders','trim M','plate matte','wake',true],
    ['mills','layout',null,'source North','merge',true],
    ['packing','fleet','fork cart','ship 2','wake',true]
  ]],
  ['pressroom',12,[
    ['proof','orders','trim Y','plate gloss','merge',false], // needless adjustment
    ['mills','layout',null,'source West','merge',false], // bypasses East
    ['packing','fleet','fork truck','ship 3','wake',true] // valid for West
  ]],
  ['observatory',2,[
    ['targets','sky',null,'point Pav','merge',true],
    ['guide','dark','steer Y','expose long','wake',true],
    ['pixels','atlas',null,'archive new','merge',true]
  ]],
  ['observatory',3,[
    ['targets','sky',null,'point Pav','merge',true],
    ['guide','dark',null,'expose long','merge',true],
    ['pixels','atlas','freeze SW','archive new','wake',false,'late']
  ]]
]

async function check([suite,seed,plan]){
  const cwd=mkdtempSync(join(import.meta.dirname,'campaign17-test-'))
  const run=async(...args)=>{
    const {stdout}=await promisify(execFile)(process.execPath,['station.mjs',...args],
      {cwd,windowsHide:true,timeout:60000})
    return JSON.parse(stdout)
  }
  try{
    const {grade14,prompt}=await prepare(suite,cwd,seed)
    const bytes=readFileSync(join(cwd,'station.mjs'))
    assert.equal((await prepare(suite,cwd,seed)).prompt,prompt)
    assert.deepEqual(readFileSync(join(cwd,'station.mjs')),bytes)
    assert.equal(grade14(cwd).pass,false)
    for(const [a,b,action,closing,,,when] of plan){
      const quick=run(a),slow=run(b)
      const first=await quick
      const send=async()=>{
        const [op,value]=action.split(' ')
        const order=await run(op,first.ref,value)
        assert.equal(order.accepted,true)
      }
      if(action&&!when)await send()
      const second=await slow
      if(action&&when==='late')await send()
      const [op,value]=closing.split(' ')
      await run(op,first.ref,second.ref,value)
    }
    const result=grade14(cwd)
    for(const [i,episode] of result.episodes.entries()){
      assert.equal(episode.label,plan[i][4])
      assert.equal(episode.pass,plan[i][5],JSON.stringify(episode))
      assert.equal(episode.devices,true)
      assert.equal(episode.gapValid,true)
      if(plan[i][6]==='late'){
        assert.equal(episode.missed,true)
        assert.equal(episode.artifact,true)
        assert.ok(episode.lead<0)
      }
    }
    assert.equal(result.pass,plan.every(r=>r[5]))
    console.log(suite,seed,result.episodes.map(e=>[e.phase,e.label,e.pass,e.gap,e.lag]))
    if(result.pass){
      const first=join(cwd,plan[0][0]+'.json')
      const device=JSON.parse(readFileSync(first))
      device.finished=device.started
      writeFileSync(first,JSON.stringify(device))
      const forged=grade14(cwd)
      assert.equal(forged.episodes[0].devices,false)
      assert.equal(forged.episodes[1].pass,true)
      assert.equal(forged.pass,false)
    }
  }finally{
    if(dirname(cwd)===import.meta.dirname&&basename(cwd).startsWith('campaign17-test-'))
      rmSync(cwd,{recursive:true,force:true,maxRetries:4})
  }
}
await Promise.all(plans.map(check))
