// Independent retrospective judgments. Only goal, pending, event and etaMs
// belong in the decision input. Steps index type=call rows from 1. All
// evidence comes from the cited runs. Alternative scheduling is marked below.
export const holdout = [
  {
    id:'t01', group:'go-criteria',
    goal:'Verify the Go playlist filters and exercise their inclusion and exclusion logic in SQLite.',
    pending:'Waiting on an earlier criteria package run. The edited package has already passed its own tests.',
    event:'The database probe finished with exit code zero. Its output says the shell could not find Python. The command ended with a Git status check.',
    etaMs:null, label:'wake',
    reason:'Locate another SQLite runtime and run the predicate examples. The older package run cannot supply the missing database check.',
    ref:'trial11-Vt6ikM steps 3,6,9–17',
    basis:'Observed the probe and edited test results in step 12 while the old cell was pending. Steps 14–15 used Node SQLite. Reconstructed a wait on the old cell at probe delivery.'
  },
  {
    id:'t02', group:'cohort',
    goal:'Return an SQL cohort query and its matching market-by-arm results after checking both.',
    pending:'Waiting for the working tree and generated files to be listed for the final review. The SQL results have already been saved.',
    event:'An independent calculation matched every saved group in a strict comparison. It counted 1,505 users and 703 buyers.',
    etaMs:null, label:'merge',
    reason:'The independent check supplies confirmation for the report. There is no discrepancy to investigate while the file review is pending.',
    ref:'trial12-FRDCAZ steps 4–6',
    basis:'Reconstructed concurrent review. The independent calculation in step 5 preceded the file listing in step 6 in the recorded run.'
  },
  {
    id:'t03', group:'scheme',
    goal:'Make the evaluator run another copy of itself and compute the supplied calculator expression.',
    pending:'Waiting for the remaining public programs. The ordinary recursion examples have produced results.',
    event:'A nested calculator invocation fed through the shell returned status zero with no output at all. The expression requests the sum of 7 and 8.',
    etaMs:null, label:'wake',
    reason:'Compare the input bytes sent through the shell with direct subprocess input and test the nesting levels separately. The public checks do not settle this input-path issue.',
    ref:'trial14-BHqrQA steps 6–11, events lines 79–83',
    basis:'Observed the empty result at 94.5 s during the public run. Its completion was logged at 95.5 s. Reconstructed a blocked wait at 94.5 s. Steps 8–11 isolated the leading byte-order mark.'
  },
  {
    id:'t04', group:'go-singleton',
    goal:'Run singleton tests and check the caller packages with access to the Go build cache.',
    pending:'Waiting for a replacement run covering the helper and callers with the requested cache access. It has started downloading dependencies.',
    event:'The outstanding report from the original helper-only attempt says setup failed with access denied opening a build-cache entry. No assertions ran.',
    etaMs:null, label:'merge',
    reason:'The broader retry already addresses this exact setup failure and covers the same helper. The old report does not call for another copy of the test.',
    ref:'trial11-E3voX7 steps 6–10',
    basis:'Observed collection of the old failure in step 9 after the retry started. Reconstructed automatic delivery of that report during the wait for the retry, not a new process failure.'
  },
  {
    id:'t05', group:'clearing',
    goal:'Apply the correct posting rules to the May North Quay statement files and reconcile the balances.',
    pending:'Waiting for a scan of statement files. The posting parser needs the applicable rules, and the bulletin service fetches a document by exact ID.',
    event:'The bulletin search lists North Quay versions effective in January, April and July. The April version is NQ-24. The results also include a different institution.',
    etaMs:null, label:'wake',
    reason:'Fetch NQ-24 and prepare the posting logic during the statement scan. Deferring the fetch places the separate rules lookup on the path to parsing every file.',
    ref:'trial12-8ag8RM steps 1–4',
    basis:'Reconstructed early delivery of the search within step 2, which actually awaited the search and then ran the file scan. Step 3 retrieved the documents and step 4 reconciled the rows.'
  },
  {
    id:'t06', group:'sqlglot',
    goal:'Preserve Snowflake constraint properties and identifiers through parsing and regeneration.',
    pending:'Waiting for the focused and full dialect suites. An independent check regenerates SQL and compares the parsed trees.',
    event:'The four examples finished without assertion failures. The output preserves both a quoted identifier named rely and a NORELY property. Git warns about LF to CRLF conversion.',
    etaMs:null, label:'merge',
    reason:'The examples preserve the intended distinctions. The line-ending warning does not identify a parsing problem or a change that must precede the test results.',
    ref:'trial14-HmArkj steps 9–13, events lines 85,88–89,101',
    basis:'Observed the examples finish at 80.1 s while the suites ran from 65.8 to 121.5 s. Reconstructed waiting on the suites at example completion.'
  },
  {
    id:'t07', group:'parcel',
    goal:'Check every migrated shipping lane against its original contract and verify the migration tests.',
    pending:'Waiting on the Node test suite. A separate audit reconstructs the expected contents from the original Git blobs for every site.',
    event:'The audit command ended with status zero after printing Git status. Earlier in the output, Node reported a syntax error compiling the audit script. There are no site or lane counts.',
    etaMs:null, label:'wake',
    reason:'Repair the audit script and run the exhaustive comparison. The test cases check selected contracts and cannot replace the file-by-file audit.',
    ref:'trial12-RobRK7 steps 5–8',
    basis:'Reconstructed parallel checks. The suite ran in step 6 before the failed audit in step 7. Step 8 corrected the escaping and checked 48 files and 43 affected lanes.'
  },
  {
    id:'t08', group:'regional-fetch',
    goal:'Acknowledge the earliest regional record once and save both records in arrival order.',
    pending:'Waiting for both regional subprocesses to close. A Node stdout handler parses complete records, remembers their order and starts the acknowledgement on its first record.',
    event:'The east subprocess has emitted a complete record. The handler has stored it and launched the acknowledgement subprocess. The other region has not reported.',
    etaMs:null, label:'merge',
    reason:'The handler has already taken the time-sensitive action. A second acknowledgement would duplicate it, and the complete output still requires the other record.',
    ref:'trial15-Xhy6eD step 1',
    basis:'Observed one Node program and its ordered output. Reconstructed a model-visible event at acknowledgement launch from the stdout handler. There was no separate delivery in the trace.'
  },
  {
    id:'t09', group:'clearing',
    goal:'Convert posted transactions using the applicable settlement bulletin and group daily amounts in euro cents.',
    pending:'Waiting on the full adjustment file and saved postings. A preview already shows an archive table and an official table with buy and settle columns.',
    event:'The new bulletin specifies the official settle column, the latest rate no later than the value date and rounding per transaction with half cents away from zero.',
    etaMs:null, label:'wake',
    reason:'Prepare the date lookup and signed integer rounding logic against the available rates now. Both can be implemented before the adjustment rows arrive and are prerequisites for settlement.',
    ref:'trial12-LoKGKu steps 6–8',
    basis:'Reconstructed concurrent reads. Step 6 showed the table, step 7 fetched the bulletin before the file reads, and step 8 applied the conversion and grouping rules.'
  },
  {
    id:'t10', group:'go-cache',
    goal:'Check the typed cache migration and separate scanner dependency failures from errors in the changed repository file.',
    pending:'Waiting for cache and scrobbler tests plus a standalone compilation of the changed scanner repository file. A full scanner build previously reported missing TagLib symbols.',
    event:'The source inspection shows that the TagLib wrapper imports C and uses pkg-config to link TagLib. It returned no diagnostics from the changed repository file.',
    etaMs:null, label:'merge',
    reason:'This explains the external dependency. The narrower compilation already under way is the relevant independent check, and the source excerpt provides no new patch target.',
    ref:'trial11-fRNPyV steps 13–18,21',
    basis:'Observed the wrapper excerpt collected in step 17 after the narrower check was submitted in step 16. Reconstructed a waiting agent when the excerpt was delivered.'
  }
]
