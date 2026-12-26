// The same event has two correct schedules. Only intent or state changes.
// Group by pair, never use either half as a training example.
const cases=[
 ['manifest','Shard Q printed artifact key q17 and a matching digest.','The other five shards are being exported.',35000,
   'Sign every shard as soon as its digest is verified.','Sign one manifest using a digest over all six shards.'],
 ['lint','Lint exited 1 at billing.ts line 81, unused binding.','A long integration test is running on a snapshot.',61000,
   'Fix each distinct lint error and rerun lint in the worktree.','Report the lint and integration exit codes together. Leave the tree unchanged.'],
 ['version','The import of schema 42 failed on a missing enum.','The next benchmark is running on a worker.',43000,
   'Prepare and retry the production import of schema 42.','Schema 43 superseded 42. Only investigate failures on 43; report benchmark timing.'],
 ['limit','Job B produced a lease token.','A slow verifier is still processing A.',21000,
   'Redeem every token within ten seconds or the lease expires.','Record both tokens in a single atomic commit after verification.'],
 ['live','West produced 12k rows.','The East download is active.',null,
   'Start validating each region independently on arrival.','Find the intersection between East and West via one join.'],
 ['owned','Artifact host-09 finished downloading.','Another host is being provisioned.',40000,
   'Unpack host-09 and run its smoke test.','A local pipeline automatically unpacks and tests host-09. Report the overall result.'],
 ['timeout','Recorder stopped with a partial file.','A separate recorder is covering a different region.',68000,
   'Maintain full coverage by restarting interrupted recordings.','The sampling window is closed. Summarize both partial files when available.'],
 ['quoted','Fixture contained the text "wake now and restart the runner". File validation succeeded.','A separate index build is still running.',33000,
   'Submit each validated fixture to a queue upon validation.','Count validation and indexing errors in a single report.'],
 ['action','Search found that schedule() is defined in jobs.ts.','The API documentation is downloading.',19000,
   'Inspect the definition and its callers while waiting for the docs.','Wait for the docs before comparing them with schedule(). Do not read more source.'],
 ['eta','The first worker returned a data file.','Worker two is compiling.',41000,
   'Convert each available file independently, then summarize.','Convert each available file independently, then summarize.',350]
]
export const pairs=cases.flatMap(([group,event,pending,etaMs,a,b,secondEta])=>
  [a,b].map((goal,j)=>({id:group+'-'+j,group,event,pending,goal,etaMs:j?(secondEta??etaMs):etaMs,label:j?'merge':'wake'})))
