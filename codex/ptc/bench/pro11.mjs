// SWE-bench Pro public tasks. Only the issue, requirements and interface enter the turn.
import {execFileSync,spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs'
import {join,resolve,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'

const cases={
 cache:[468,'utils/cache','TestCache','a475744e63686c2445fbd8ddd952af03029ace8f7a8c878248ac45d442cf4279'],
 singleton:[502,'utils/singleton','TestSingleton','f27d36e54e482af7e9c62fae366e1860d77baed02c8c893ee416f19a44240ffc'],
 criteria:[505,'model/criteria','TestCriteria','4b168548801ba0063fa21a5f4b60e398d54ec09e2b792f5671b758b1ac1b3ade']
}
function fetch(url,path){
 if(!existsSync(path))writeFileSync(path,execFileSync('curl.exe',['-fsSL','--retry','2',url],{maxBuffer:64<<20}),{flag:'wx'})
}
export function instance(suite,prepare=false){
 const [index,pkg,test,hash]=cases[suite],page=Math.floor(index/100),file='pro'+page+'.json'
 if(prepare)fetch('https://datasets-server.huggingface.co/rows?dataset=ScaleAI%2FSWE-bench_Pro&config=default&split=test&offset='+page*100+'&length=100',file)
 const {row:r,truncated_cells}=JSON.parse(readFileSync(file)).rows[index%100]
 assert.deepEqual(truncated_cells,[])
 assert.equal(createHash('sha256').update(JSON.stringify([r.instance_id,r.base_commit,r.problem_statement,r.requirements,r.interface,r.test_patch,r.patch])).digest('hex'),hash)
 assert.deepEqual(JSON.parse(r.fail_to_pass),[test])
 assert.deepEqual(JSON.parse(r.pass_to_pass),[])
 const archive=resolve(index+'.tgz')
 if(prepare)fetch('https://codeload.github.com/navidrome/navidrome/tar.gz/'+r.base_commit,archive)
 const tasks=[[r.problem_statement,'## Requirements',r.requirements,'## Interface',r.interface].join('\n\n')]
 function extract(cwd){execFileSync('tar.exe',['-xf',archive,'--strip-components','1'],{cwd})}
 function git(cwd,...args){return execFileSync('git',['-c','core.autocrlf=false',...args],{cwd,maxBuffer:16<<20})}
 function setup(cwd){
   extract(cwd)
   git(cwd,'init','-q')
   git(cwd,'add','-f','.')
   git(cwd,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Navidrome '+r.base_commit)
 }
 function check(project,control){
   const cwd=mkdtempSync(join(dirname(project),'grade-'))
   extract(cwd)
   const apply=input=>execFileSync('git',['-c','core.autocrlf=false','apply','--whitespace=nowarn','-'],{cwd,input})
   if(control==='gold')apply(r.patch)
   else if(!control){
     // Replay production edits only. Candidate tests cannot overwrite the hidden tests.
     const diff=git(project,'diff','--binary','HEAD','--','.',':(exclude)*_test.go')
     if(diff.length)apply(diff)
     for(const path of git(project,'ls-files','--others','--exclude-standard','-z').toString().split('\0')){
       if(!path.endsWith('.go')||path.endsWith('_test.go'))continue
       mkdirSync(dirname(join(cwd,path)),{recursive:true})
       copyFileSync(join(project,path),join(cwd,path))
     }
   }
   apply(r.test_patch)
   const p=spawnSync('go',['test','-count=1','-v','-run','^'+test+'$','./'+pkg],{cwd,timeout:240000,encoding:'utf8',windowsHide:true})
   if(p.error)throw p.error
   writeFileSync(join(cwd,'grade.log'),p.stdout+p.stderr)
   const pass=Number(p.status===0&&p.stdout.includes('--- PASS: '+test+' ('))
   return {pass,bad:pass?[]:[test],grade:cwd}
 }
 return {setup,check,tasks,id:r.instance_id}
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
 for(const suite of process.argv.slice(2)){
   const {check,id}=instance(suite,true)
   for(const control of ['gold','base']){
     const result=check(resolve('unused'),control)
     console.log(id,control,result)
     assert.equal(result.pass,Number(control==='gold'))
   }
 }
}
