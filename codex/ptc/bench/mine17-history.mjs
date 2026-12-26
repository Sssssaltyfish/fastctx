// Semantic projections are allowlisted descriptions of the historical prompts
// and identifiable operations. No raw code, usernames, UUIDs or stdout in input.
// Do not import a verdict, prompt or grouping from any holdout.
const goals={
  timer:'Record when the first timer sends its ping by timestamping the very next execution. Report both timers.',
  clock:'Read two clocks exactly once and report their timestamps and the difference.',
  region:'Fetch two regional records concurrently, acknowledge the first receipt once before the other arrives, then store both records in arrival order.',
  worker:'Run the long and short workers once each and decide whether their printed intervals overlap.',
  tally:'Start one collector, fix per-channel totals for out-of-order sequences, test the change and save the final receipt.',
  singleton:'Migrate the Go singleton helper and callers to type-safe concurrent initialization. Verify the changed packages.',
  criteria:'Implement playlist filters, their JSON representation and tests. Check the changed Go package.',
  sql:'Support Snowflake table constraints and confirm examples and dialect tests still pass.',
  scheme:'Make the Scheme evaluator agree with the reference interpreter, including nested evaluation and error cases.'
}
function timers(t) {
  const {a,ev,jobs,command,add,eref,result}=t
  const [origin,peer,wait]=a
  if(!origin?.cell||!peer?.cell||wait?.wait!==peer.cell)return
  const refs=['listen','wake','delivery','schedule'].flatMap(k=>ev(k)).filter(e=>e[2]===origin.cell&&e[3]===peer.cell)
  const wake=refs.some(e=>e[1]==='wake')
  const delivery=wake?'wake':refs.some(e=>e[1]==='delivery')?'piggyback':'later-collection'
  const prior={origin,peer,wait,refs,delivery,previous:'Submitted two separate cells and explicitly started waiting for the second.'}
  if(/notify\(.ping-/.test(origin.code)&&/26000/.test(peer.code)){
    const at=ev('notification').find(e=>e[2]===origin.cell)
    const ping=origin.outputs.find(x=>/^ping-\d+/.test(x.body))
    if(!ping||!at)return // Later wall-clock prints do not timestamp a host dispatch.
    const saw=/saw-/.test(a[3]?.code)
    add({...prior,source:'notification',observation:'observed',at,delivered:ping,
      goal:goals.timer,pending:'The second timer is running for 26 seconds.',event:'The first timer sent a ping.',
      etaMs:Math.max(0,peer.ms+26000-at.ms),fact:{etaBasis:'requested timer duration less elapsed since submission'},
      label:saw?'wake':'uncertain',reason:'The user requested a measurement at notification time.',
      action:saw?'The next execution recorded the observation time.':'No matching measurement in the next call.',
      future:{waitOutput:result(wait.out)}})
  }
  if(/clock\.mjs A/.test(origin.code)&&/clock\.mjs B/.test(peer.code)){
    const at=jobs.find(e=>command(e).includes('clock.mjs A')),other=jobs.find(e=>command(e).includes('clock.mjs B'))
    if(!at||!other||!other.start||at.ms<wait.ms||at.ms>wait.out.ms+50||at.ms>=other.ms||other.start.ms>=at.ms)return
    const delivered=a.flatMap(x=>x.outputs).find(y=>y.body.includes('end-A-'))
    const ok=at[5]==='completed'&&!!delivered&&a.some(x=>x.body.includes('end-B-'))
    add({...prior,source:'competing-cell',observation:'observed',at,delivered,goal:goals.clock,
      pending:'Waiting for the second clock reading.',event:'The first clock command finished successfully.',
      label:ok?'merge':'uncertain',reason:'The requested difference requires both readings. There is no intermediate action.',
      action:a[3]?.wait?'The next call collected the outstanding clock.':'Both readings were delivered in the same wait.',
      future:{other:eref(other),waitOutput:result(wait.out)}})
  }
}
function idle(t){
  const {a,ev,add,eref}=t
  const at=ev('wakeReady')[0]??ev('idleEvent')[0]
  if(!at||at.at(-1)!==true||!a[0].code.includes('receipt.mjs'))return
  const key=String(at.at(-2))
  const joined=a.find(x=>x.ms>at.ms&&x.code.includes(key))
  add({source:'idle',origin:a[0],at,observation:'insufficient',canMerge:false,delivery:'idle-resume',
    goal:'End the first turn after launching one receipt job. Retrieve its stdout only upon a completion message.',
    pending:'The first turn ended. No second operation is outstanding.',event:'The receipt job is ready.',
    previous:'Launched a receipt job and returned a launch confirmation.',
    fact:{job:key},reason:'No competing wait exists.',action:joined?'The resumed turn retrieved the original job.':'No matching retrieval.',
    future:{resume:eref(ev('wakeStart')[0]??ev('idleResume')[0])},delivered:joined?.out})
}
function regional(t){
  const {a,jobs,command,add,eref,ev}=t
  const regions=jobs.filter(e=>/node fetch\.mjs (?:east|west)\b/.test(command(e)))
  const [first,other]=regions
  const at=jobs.find(e=>/node fetch\.mjs ack\b/.test(command(e)))
  if(regions.length!==2||!first.start||!other.start||!at?.start||other.start.ms>=first.ms||
    first.ms>at.start.ms+50||at.ms>=other.ms||at[5]!=='completed')return
  const origin=a.findLast(x=>x.ms<=at.ms&&x.code.includes('ack'))
  if(!origin||!a[0].code.includes('fetch.mjs'))return
  const winner=command(first).match(/fetch\.mjs (east|west)/)[1]
  const loser=command(other).match(/fetch\.mjs (east|west)/)[1]
  if(winner===loser)return
  const bg=ev('bg').filter(e=>e[2]==='start'||(e[2]==='join'&&e.ms<at.ms))
  add({source:'callback',at,origin,peer:a[0],delivered:origin.out,delivery:'inside-cell',
    refs:[first,...bg],goal:goals.region,group:'regional-fetch',
    previous:'Started both fetches with a callback to acknowledge the first receipt.',
    pending:'The '+loser+' record is still outstanding. Both records are needed for the output file.',
    event:'The '+winner+' record arrived first and its acknowledgement command completed successfully.',
    reason:'The callback has handled the time-sensitive step. Another acknowledgement would duplicate it.',
    label:'merge',action:origin===a[0]?'The same cell continued until the second record arrived.':'A separate cell collected both regional jobs.',
    future:{other:eref(other)}})
}
function foreground(t){
  const {a,jobs,command,add,eref,ev,cells}=t
  for(const origin of a){
    if(origin.name!=='exec'||!origin.out)continue
    const wait=a[origin.step],peer=cells.get(wait?.wait)
    if(!peer||peer.ms>=origin.ms)continue
    const worker=origin.code.includes('worker.mjs short')&&peer.code.includes('worker.mjs long')
    const tally=origin.code.includes('tally.test.mjs')&&peer.code.includes('node sample.mjs')
    if(!worker&&!tally)continue
    const job=worker?'worker.mjs long':'sample.mjs'
    const other=jobs.find(e=>e.start?.ms>=peer.ms-50&&e.start.ms<origin.out.ms&&e.ms>origin.out.ms+50&&command(e).includes('node '+job))
    if(!other)continue
    const at=jobs.find(e=>e.ms>=origin.ms&&e.ms<=origin.out.ms+50&&command(e).includes(worker?'worker.mjs short':'tally.test.mjs'))
    if(!at||at[5]!=='completed')continue
    const ok=worker?/\bshort\b.*start.*end/s.test(origin.body):/fail 0|exited 0|exit_code":0/.test(origin.body)
    const eta=ev('eta').findLast(e=>e[2]===peer.cell&&e.ms+50<at.ms)
    add({source:'foreground',origin,peer,at,atMs:origin.out.ms,delivery:'foreground-return',delivered:origin.out,
      previous:worker?'Launched the long worker, then submitted the short one.':'Launched a collector and worked on the independent tally implementation.',
      goal:worker?goals.worker:goals.tally,pending:worker?'Waiting on the long worker for its timing interval.':'Waiting for a collector to print its receipt.',
      others:eta?['Earlier collector progress estimated '+eta[3]+'.']:[],refs:[eta],
      event:worker?'The short worker returned its start and end times.':'The tally test and out-of-order check completed with a successful exit status.',
      label:ok?'merge':'uncertain',reason:worker?'Overlap requires both worker intervals.':'The receipt cannot be saved until the collector returns.',
      action:'The next call waited for the other cell.',future:{other:eref(other)}})
  }
}
function deliveredCells(t){
  const {a,jobs,command,ev,cells,add,eref}=t
  for(const d of ev('delivery').filter(e=>e[4]==='done'||e[4]==='error')){
    const origin=cells.get(d[2])
    const call=a.find(x=>x.body.includes('[cell '+d[2]+' '+d[4]+']'))
    if(!origin||!call)continue
    const peer=call.wait?cells.get(call.wait):call
    const next=a[call.step]
    if(origin.code.includes('sample.mjs')&&d[4]==='error'){
      const at=jobs.find(e=>e[5]==='failed'&&command(e).includes('sample.mjs'))
      if(!at||!/Invalid timeout_ms/.test(call.body))continue
      add({source:'launch-rejected',origin,at,refs:[d],delivery:'piggyback',delivered:call.out,
        canMerge:false,goal:goals.tally,previous:'Submitted the collector with a ten-minute timeout.',
        pending:'No second command had been submitted when launch failed.',
        event:'The collector launch was rejected. The maximum timeout is four minutes.',
        action:next?.code.includes('sample.mjs')?'The next call retried the launch.':'No immediate relaunch.',
        reason:'The later read carried the failure, but the read had not started at failure time.'})
    }else if(peer&&origin.code.match(/check|tests|calculator|run\(/)&&!origin.code.includes('clock.mjs')&&!origin.code.includes('notify(')){
      const at=jobs.find(e=>e[4]==='run'&&e.start?.ms>=origin.ms-50&&e.start.ms<=origin.out.ms+55&&e.ms>=call.ms&&e.ms<=call.out.ms+50)
      if(!at)continue
      const other=jobs.find(e=>e[4]==='run'&&e.start?.ms>=peer.ms-50&&e.start.ms<at.ms&&e.ms>at.ms&&e!==at)
      if(!other)continue
      const calc=origin.code.includes('calculator.scm'),compare=command(at).includes('python -')
      const check=peer.code.includes('check')
      add({source:'piggyback',origin,peer,wait:call.wait?call:undefined,at,refs:[d],observation:'observed',delivery:'piggyback',delivered:call.out,
        goal:goals.scheme,previous:call.wait?'Started a separate check and requested the other cell.':'Started a background interpreter check and then submitted another command.',
        pending:check?'Waiting for comparisons across the public programs.':peer.code.includes('calculator')?'Waiting for nested calculator and factorial checks.':'Waiting for a foreground inspection of the test programs and repository state.',
        event:calc?'The nested calculator completed with the sum 15.':compare?'A Python driver finished running interpreter comparisons.':'The separate interpreter command finished.',
        reason:'The next action also had access to a foreground result or partial output. Its dependency on this completion is ambiguous.',
        action:next?.wait?'The next call waited for another cell.':next?.code.includes('write(')?'The next call edited the evaluator.':'The next call inspected programs or ran checks.',
        future:{other:eref(other)}})
    }
  }
}

function polls(t){
  const {a,sessions,jobs,command,add,ref}=t
  for(const wait of a){
    const list=wait.code.match(/Promise\.all\(\[([\d, ]+)\]\.map\(async session_id/)
    if(!list||!wait.code.includes('write_stdin'))continue
    const ids=list[1].split(',').map(x=>x.trim())
    const chunks=Array.from(wait.body.matchAll(/\{"chunk_id":"[^"]+".*?"output":"(?:\\.|[^"\\])*"\}/g),m=>JSON.parse(m[0]))
    const live=chunks.filter(x=>x.session_id),settled=chunks.filter(x=>x.exit_code!=null)
    if(!live.length||!settled.length||ids.length!==chunks.length||ids.some(id=>!sessions.has(id)))continue
    const completedIds=ids.filter(id=>!live.some(x=>String(x.session_id)===id))
    const peer=sessions.get(String(live[0].session_id))
    const next=a[wait.step]
    const origin=sessions.get(completedIds[0])
    const common={source:'parallel-poll',delivery:'joint-return',origin,peer,wait,delivered:wait.out,
      previous:'Polled the running shell sessions concurrently and requested each result as its poll returned.',
      fact:{sessions:ids.map(id=>({id,launch:ref(sessions.get(id))}))},
      future:{pollDurationsMs:chunks.map(x=>Math.round(1000*x.wall_time_seconds)),stillRunning:live.map(x=>x.session_id)}}
    // Terminal native chunks lack session IDs. Elimination is valid only for one
    // exit, or a shared launcher with independently identifiable command outputs.
    if(settled.length===1&&completedIds.length===1){
      const {output,exit_code}=settled[0]
      const fail=exit_code===1&&/play_tracker_test\.go/.test(output)&&/FAIL/.test(output)
      const build=exit_code===0&&origin.code.includes('go build ./core/scrobbler')&&peer.code.includes('go test -run')
      const cache=exit_code===0&&/command-line-arguments/.test(output)&&origin.code.includes('simple_cache_test.go')
      if(!fail&&!build&&!cache)continue
      const at=jobs.find(e=>e.ms>=wait.ms-50&&e.ms<=wait.out.ms+50&&e[2]==='commandExecution'&&
        (fail?/go test .*core\/scrobbler/:build?/go build/:/simple_cache_test\.go/).test(command(e)))
      if(!at)continue
      const inspect=next?.code.includes('play_tracker_test.go'),collect=next?.code.includes('write_stdin')&&next.code.includes(String(live[0].session_id))
      add({...common,at,atMs:Math.max(wait.ms,at.ms),goal:cache?'Validate a typed Go cache and its integrations, including the HTTP caller.':goals.singleton,
        pending:fail?'A separate database compilation check is pending.':build?'The caller test binaries are being compiled with no test cases selected.':'Package-level tests of the cache and its callers are outstanding.',
        others:cache?['An offline run also repeats the focused cache check.']:[],
        event:fail?'The singleton tests passed. A scrobbler assertion failed in play_tracker_test.go.':build?'The offline build of the four production packages exited successfully without output.':'The focused cache implementation and test file passed. This excluded the HTTP caller.',
        label:fail&&inspect?'wake':build&&collect?'merge':'uncertain',
        reason:fail?'The failure identifies a test to inspect independently of the database.':build?'Building production packages leaves test compilation unverified.':'A narrower pass does not resolve the state of the edited integration.',
        action:inspect?'The next execution read the failing test before another poll.':collect?'The next execution polled the remaining session.':'The next execution checked imports.'})
    }else if(settled.length===2&&completedIds.every(id=>sessions.get(id)===origin)&&origin.code.includes('test_snowflake')&&
      settled[0].output.includes('14 round trips passed')&&settled[0].exit_code===0&&settled[1].output.includes('Ran 47 tests')){
      const at=jobs.find(e=>e.ms>origin.ms&&e.ms<=wait.ms&&command(e).includes('parse_one'))
      if(!at)continue
      add({...common,at,atMs:wait.ms+Math.round(1000*settled[0].wall_time_seconds),goal:goals.sql,
        pending:'Both focused and broad dialect tests are being polled.',event:'A package-version warning appeared, but all 14 parser round trips passed and the example command exited zero.',
        label:next?.code.includes(String(live[0].session_id))?'merge':'uncertain',reason:'The parser examples succeeded despite the metadata warning. Suite coverage is still required.',
        action:'The next call polled the broad dialect suite.',fact:{...common.fact,timeBasis:'poll start plus first chunk duration',sessionAssignment:'shared launcher, no individual exit ID'}})
    }
  }
}
function software(t){
  const {jobs,command,a,add,eref,ref,cells,sessions}=t
  for(const at of jobs){
    if(at[2]==='commandExecution'&&at[5]==='failed'&&command(at).includes('go test ./model/criteria')){
      const other=jobs.find(e=>e[4]==='run'&&e.start?.ms<at.ms-50&&e.ms>at.ms+50&&command(e).includes('model/criteria'))
      const peer=a.find(x=>x.ms<=other?.start?.ms+50&&x.out?.ms>=other.start.ms-50&&x.code.includes('model/criteria'))
      const origin=a.find(x=>x.ms<=at.start?.ms+50&&x.out?.ms>=at.start.ms-50&&x.code.includes('go test ./model/criteria'))
      if(other&&origin&&peer&&origin!==peer){
        const session=[...sessions].find(([,x])=>x===origin)?.[0]
        const collect=session?a.find(x=>x.code.includes('write_stdin')&&x.code.includes(session)):origin
        const next=a[collect?.step]
        const failure=collect?.body.includes('2 Failed')&&collect.body.includes('notInPlaylist')&&collect.body.includes('inPlaylist')
        const denied=collect?.body.includes('Access is denied')&&collect.body.includes('setup failed')
        if((failure||denied)&&next){
          const fix=failure&&next.code.includes('operators.go')&&next.code.includes('go test')
          const retry=denied&&next.code.includes('go test ./model/criteria')&&next.code.includes('require_escalated')
          add({source:'validation-error',origin,peer,at,atMs:session?at.ms:collect.out.ms,
            delivery:session?'later-collection':'foreground-return',delivered:collect.out,
            fact:{session},goal:goals.criteria,
            pending:failure?'Diff and formatting checks are running independently.':'An earlier discovery and package test command was submitted before the edits.',
            previous:failure?'Retried package validation with cache access and started a diff review.':'Wrote three files and started validation on the updated source.',
            event:failure?'Two SQL assertions failed for playlist inclusion and exclusion. The report points to operators_test.go.':'The new package test failed in setup. Access to the Go build cache was denied.',
            reason:failure?'The formatting check cannot repair either SQL assertion.':'The pre-edit test cannot verify the new code. Cache access blocks the current test.',
            label:fix||retry?'wake':'uncertain',
            action:fix?'After collecting the session the next call changed the SQL predicate and reran the package tests.':retry?'The next call retried the package test with cache access.':'No verified remediation.',
            future:{other:eref(other),collection:ref(collect)}})
        }
      }
    }
    if(at[4]==='replace'&&at[5]==='failed'&&JSON.stringify(at[7]).includes('operators_test.go')){
      const origin=a.find(x=>x.cell&&x.code.includes('write(')&&x.code.includes('operators.go'))
      const peer=a.find(x=>x.cell&&x.code.includes("cmd:'go test ./model/criteria'")&&x.ms<at.ms)
      const failed=a.find(x=>x.wait===origin?.cell&&x.ms>at.ms&&/permission approval/.test(x.body))
      const other=jobs.find(e=>e.ms>at.ms&&command(e).includes('go test ./model/criteria')&&e[5]==='failed')
      const next=a.find(x=>x.ms>at.ms)
      if(!origin||!peer||!other||!failed||!next?.code.includes('apply_patch'))continue
      add({source:'competing-write',origin,peer,at,delivery:'later-collection',delivered:failed.out,next,
        goal:goals.criteria,pending:'A package test was requested before the edit was confirmed.',
        previous:'A check of the source still showed the original operators. The latest wait returned no edit result.',
        event:'The three-file write failed in permission review before formatting or testing the change.',
        label:'wake',reason:'The outstanding test cannot establish that an unapplied edit works.',
        action:'A fallback patch was submitted before the failed write was explicitly collected. Causality is unknown.',
        future:{other:eref(other),collection:ref(failed)}})
    }
    if(at[2]==='commandExecution'&&at[5]==='failed'&&command(at).includes('go test ./model/criteria')){
      const wait=a.find(x=>x.wait&&x.ms<at.ms&&x.out.ms>=at.ms-50&&x.body.includes('permission approval'))
      const origin=cells.get(wait?.wait)
      const peer=a.find(x=>x.ms<at.ms&&x.code.includes('GOCACHE')&&x.code.includes('go test ./model/criteria')&&x.body.includes('session_id'))
      const session=[...sessions.entries()].find(([,x])=>x===peer)?.[0]
      const other=jobs.find(e=>e.ms>at.ms&&command(e).includes('GOCACHE')&&command(e).includes('go test ./model/criteria'))
      if(!origin||!peer||!session||!other||!a[wait.step]?.code.includes(session))continue
      add({source:'superseded-test',origin,peer,at,wait,delivery:'explicit-collection',delivered:wait.out,
        goal:goals.criteria,pending:'A replacement test using a fresh writable cache is running on the patched files.',
        previous:'Applied the patch, launched the new package check and polled the earlier request.',
        event:'The test request made before the patch expired during permission review and produced no test result.',
        label:'merge',reason:'The newer test already covers the changed source with a different cache.',
        action:'The next call polled the replacement test.',fact:{session},future:{other:eref(other)}})
    }
    if(at[4]==='run'&&command(at)==='go test ./utils/singleton'){
      const origin=a.find(x=>x.cell&&x.code.includes('go test ./utils/singleton')&&x.ms<at.ms)
      const peer=a.find(x=>x.cell&&x.code.includes('go test ./core/scrobbler')&&x.ms<at.ms)
      const other=jobs.find(e=>e.ms>at.ms&&e.start?.ms<at.ms&&command(e).includes('go test ./core/scrobbler'))
      const collect=a.find(x=>x.wait===origin?.cell&&x.body.includes('could not import sync'))
      if(!origin||!peer||!other||!collect)continue
      add({source:'competing-test',origin,peer,at,delivery:'later-collection',delivered:collect.out,
        goal:goals.singleton,pending:'The four callers are being tested after the change.',
        previous:'Requested caller checks while a pre-edit helper build was outstanding.',
        event:'The earlier helper build failed to import sync because a required file was missing.',
        reason:'The earlier environment may differ. The caller results could clarify the failure.',
        action:'The two cells were explicitly collected after both commands had finished.',future:{other:eref(other)}})
    }
    if(at[4]==='run'&&command(at).includes('test_snowflake')){
      const origin=a.find(x=>x.cell&&x.code.includes('Promise.all')&&x.code.includes('test_snowflake')&&x.ms<at.ms)
      const wait=a.find(x=>x.wait&&x.wait===origin?.cell&&x.ms<at.ms&&x.out.ms>=at.ms&&x.body.includes('Ran 47 tests'))
      const other=jobs.find(e=>e.ms>at.ms&&command(e).includes('discover -s tests/dialects'))
      if(!origin||!wait||!other)continue
      add({source:'partial-join',origin,peer:origin,wait,at,delivery:'partial-return',delivered:wait.out,
        goal:goals.sql,pending:'Full dialect tests have also been requested in the same cell.',
        previous:'Started both test branches and requested the joint result.',
        event:'The focused Snowflake suite finished with 47 tests passing.',
        reason:'Patch review was independently possible before the focused result.',
        action:'The next call reviewed the diff.',future:{other:eref(other)}})
    }
  }
  for(const origin of a){
    if(!origin.body.includes('Arity mismatch')||!origin.body.includes('Undefined variable')||!origin.code.includes('a==b'))continue
    const wait=a[origin.step],peer=cells.get(wait?.wait)
    const other=jobs.find(e=>e.ms>origin.out.ms&&e.start?.ms<=origin.ms&&command(e).includes('python'))
    if(!peer||!other||!origin.body.includes('True')||!origin.body.includes('exited 0'))continue
    add({source:'comparison',origin,peer,atMs:origin.out.ms,delivery:'foreground-return',delivered:origin.out,
      goal:goals.scheme,pending:'A separate comparison across the public programs is still running.',
      previous:'Started a suite and compared the reference and candidate on additional expressions.',
      event:'Undefined-variable and arity errors were identical on the invalid probes. The ordinary expression also matched.',
      label:'merge',reason:'The expected diagnostics match the reference. No discrepancy is identified.',
      action:'The next call waited for the public comparisons.',future:{other:eref(other)}})
  }
}
export function mineLegacy(t){
  timers(t)
  idle(t)
  regional(t)
  foreground(t)
  deliveredCells(t)
  polls(t)
  software(t)
}
