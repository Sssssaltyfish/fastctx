// Small, English-only baseline. Synthetic training set, independent of the
// historical annotations and stress pairs. Features cost no model tokens.
const jobs=[
  ['unit tests','A test failed on line 17.','Repair the failing test.','Compare all test summaries.'],
  ['installer','Download completed successfully.','Install the package as soon as it is available.','Publish one report after all transfers.'],
  ['CI','The build exited 1.','Debug the broken build.','This is an old build. Only use the latest result.'],
  ['payment','A new request arrived with an approval deadline.','Approve each request before it expires.','A worker already processed this request. Report totals.'],
  ['lint','The scan found a warning.','Fix the warning in the affected module.','Summarize warnings after both checks finish.'],
  ['directory walk','Matching file found in lib/.','Inspect the matching file.','Compute the difference of the two lists.'],
  ['jobs','Job 2 finished, status ok.','Start the next independent stage for each job.','Wait for the final job, then combine results.'],
  ['tests','One suite timed out.','Retry the timed out suite immediately.','Aggregate the durations of all suites.'],
  ['index','The new dataset is ready.','Index the new dataset in parallel.','The runner handles indexing automatically.'],
  ['upload','Upload failed on a transient error.','Retry the failed upload.','That upload was superseded. Check only its replacement.'],
  ['report','Request returned ticket number 950.','Acknowledge the ticket within 30 seconds.','A script already acknowledged the ticket.'],
  ['archive','Migration complete.','Verify the migrated data.','Write one summary of the entire migration.']
]
const training=jobs.flatMap(([task,event,a,b],i)=>{
  const common={event,pending:'A separate '+task+' operation is running.',etaMs:i%3?30000:null}
  return [[{...common,goal:a},1],[{...common,goal:b},0],[{...common,goal:a,etaMs:300},0]]
})
training.push(
  [{goal:'Finish the upgrade.',pending:'A second build is running.',event:'Compiler error, cannot proceed without fix.'},1],
  [{goal:'Refresh the report.',pending:'Waiting for source B.',event:'Duplicate completion for source A.'},0],
  [{goal:'Prepare the release.',pending:'Publishing documentation.',event:'Packaging failed on missing assets.'},1],
  [{goal:'Prepare the release.',pending:'Packaging files.',event:'Documentation task succeeded.'},0],
  [{goal:'Start the requested export.',pending:'Waiting for a callback.',event:'Callback received, queue ready.'},1],
  [{goal:'Fix the test suite.',pending:'A new retry is running.',event:'Test run failed on an obsolete revision.'},0]
)
const error=/\b(fail(?:ed|ure|ing|ures)?|error[s]?|broken|exit(?:ed)? [1-9]\d*|panic|timed out|timeout|exception|cannot)\b/i
const urgent=/\b(deadline|ack(?:nowledge)?|expires?|immediately|within \d|before (?:the )?(?:second|other)|as soon as|urgent|on arrival)\b/i
const short=r=>Number.isFinite(r.etaMs)&&r.etaMs<=1500
export function rule(r){
  return !short(r)&&(error.test(r.event)||urgent.test(r.goal+' '+r.event))?'wake':'merge'
}
function features(r){
  const e=r.event,g=r.goal,p=r.pending,all=[g,p,e].join(' ')
  return [1,short(r),error.test(e),urgent.test(g+' '+e),
    /\b(superseded|old|earlier|obsolete|already|duplicate|handled|automatically|stale|cancelled|prior)\b/i.test(all),
    /\b(summary|summari[sz]e|aggregate|totals|report|combine|compare|difference|both|all|wait for|after|together|overall|once all)\b/i.test(g),
    /\b(fix|repair|debug|retry|start|inspect|verify|acknowledge|index|approve|install|rerun|investigate|resolve|correct|run|submit|test|update|process)\b/i.test(g),
    /\b(each|independent\w*|parallel|any|next|first)\b/i.test(g),
    /\b(succeeded|success\w*|complete\w*|finish\w*|ok|passed)\b/i.test(e),
    /\b(ready|found|arrived|available|returned)\b/i.test(e)]
    .map(Number)
}
const sigmoid=x=>1/(1+Math.exp(-x))
const dot=(w,x)=>x.reduce((a,b,i)=>a+w[i]*b,0)
function train(){
  const X=training.map(([r,y])=>[features(r),y])
  const w=X[0][0].map(()=>0)
  for(let n=0;n<600;n++){
    const gradient=w.map((v,i)=>i?0.32*v:0)
    for(const [x,y] of X){
      const residual=sigmoid(dot(w,x))-y
      for(let i=0;i<w.length;i++)gradient[i]+=residual*x[i]
    }
    for(let i=0;i<w.length;i++)w[i]-=0.5*gradient[i]/X.length
  }
  return w
}
const weights=train()
export const score=r=>sigmoid(dot(weights,features(r)))
export const local=r=>score(r)>=0.5?'wake':'merge'
export const sampleCount=training.length
