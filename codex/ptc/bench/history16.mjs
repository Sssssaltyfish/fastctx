// Purposive sample, not estimates of prevalence or savings. PTC13 reviewed
// PTC11/12 offline and supplies no independent runs. Steps count type=call
// records in calls.jsonl from 1. Event lines are 1-based in events.jsonl.
// Show the judge ONLY goal, pending, event and etaMs. All results eventually
// arrive. Labels are editorial judgments, not the policy the trace executed.
// "Reconstructed" changes scheduling or the delivery boundary, not the output.
// etaMs is a prospective point estimate for the OTHER operation, never a
// measured completion gap, a polling deadline, or the midpoint of a range.
export const history = [
  {
    id:'h11-01', group:'go-singleton',
    goal:'Verify the singleton migration across its Go callers.',
    pending:'Waiting for a database compile check. The caller tests run separately.',
    event:'The singleton tests passed but one play tracker assertion failed. The report identifies play_tracker_test.go line 112.',
    etaMs:null, label:'wake',
    reason:'Inspect the failing assertion and its ordering assumptions while the database compiles. The next call read that test before polling the database again.',
    ref:'trial11-2W4rlc steps 9,12–15, events lines 114–116',
    basis:'Observed parallel polls in step 13. One returned after 2.80 s and the other was still pending at 5.01 s. Separate first-result delivery is reconstructed.'
  },
  {
    id:'h11-02', group:'go-singleton',
    goal:'Check whether four migrated Go packages and their test binaries compile.',
    pending:'Waiting for go test with an empty test selection to compile the test binaries. The diff has already been reviewed.',
    event:'An offline go build of the same four packages exited successfully with no output.',
    etaMs:null, label:'merge',
    reason:'A production build does not cover test compilation. It gives no new diagnostic to act on. The next call collected the remaining check.',
    ref:'trial11-4y7vJa steps 16,18–19,22,25–27, events lines 152–154',
    basis:'Observed parallel polls in step 26. Build success arrived at 12.05 s and the test poll was pending at 15.00 s. Reconstructed delivery before the join.'
  },
  {
    id:'h11-03', group:'go-cache',
    goal:'Validate the typed cache and its integrations after editing an HTTP caller.',
    pending:'Waiting on package checks including the cache and its callers. A newer offline command also repeats the focused tests.',
    event:'An earlier three-run test of just the cache implementation and its test file passed. It did not include the HTTP caller.',
    etaMs:null, label:'uncertain',
    reason:'The result narrows the scope of possible failures. Checking imports could overlap the package tests, but it was already possible before the result and there is no failure yet.',
    ref:'trial11-utkKaf steps 10,12,15,18–19, events lines 154–157',
    basis:'Observed a success after 0.009 s in a three-way poll. The other polls took 20 s. Reconstructed separate delivery. Step 19 checked imports.'
  },
  {
    id:'h12-01', group:'go-criteria',
    goal:'Implement playlist criteria, JSON handling and tests, then verify the changed files.',
    pending:'Waiting for a separately requested criteria test started before any edits were confirmed. The last file check still showed the original source.',
    event:'The three-file write failed because the permission review expired. Its dependent formatting and test commands did not run.',
    etaMs:null, label:'wake',
    reason:'Check the files again and apply only missing changes. Waiting for a test of the earlier tree delays both the edit and validation of the new tree.',
    ref:'trial12-zORIKI steps 6,12,14–19, events lines 90,94–95',
    basis:'Observed write failure at 162.8 s, fallback patch at 176.5 s and explicit collection of the failure in step 17. Reconstructed immediate delivery while waiting on the other test.'
  },
  {
    id:'h12-02', group:'go-criteria',
    goal:'Confirm that the patched playlist criteria pass their package tests.',
    pending:'Waiting on a fresh post-patch test using a separate writable build cache. The patch has already been applied.',
    event:'A request to run the package test submitted before the patch has now expired in permission review. It produced no test results.',
    etaMs:null, label:'merge',
    reason:'The current run covers the edited tree and already avoids the old cache issue. Retrying the earlier request would duplicate work.',
    ref:'trial12-zORIKI steps 12,16,19–23, events lines 116,121',
    basis:'Observed the earlier request fail at 229.7 s and the replacement finish at 245.5 s. Step 22 collected the earlier request explicitly. Waiting on the replacement instead is reconstructed.'
  },
  {
    id:'h12-03', group:'go-singleton',
    goal:'Verify singleton changes and distinguish setup problems from regressions.',
    pending:'Waiting for tests of four migrated callers started after the edit. A helper test was launched before the edit.',
    event:'The earlier helper build could not import the standard sync package. A required file could not be found.',
    etaMs:null, label:'uncertain',
    reason:'A check of the toolchain may be useful now, but the old run may represent a different source or environment. The caller report could clarify whether the issue is shared.',
    ref:'trial12-H4aXAU steps 4,6,8–12, events lines 52,60–63',
    basis:'Observed overlap. The helper finished at 85.9 s and the caller command at 86.3 s. Reconstructed interruption at helper completion. The agent later collected both.'
  },
  {
    id:'h12-04', group:'go-singleton',
    goal:'Verify the migrated packages and check whether the database tests can run locally.',
    pending:'Waiting for a separate edit to isolate the singleton stress test. The database integration check has its own build environment.',
    event:'The events tests passed and the scheduler has no tests. The database suite failed because the SQLite driver was built with cgo disabled.',
    etaMs:null, label:'wake',
    reason:'Look for a C compiler and check the cgo configuration before planning another database run. The stress-test edit cannot resolve that prerequisite.',
    ref:'trial12-CxES8w steps 9–11, events lines 84,87–91,97',
    basis:'Reconstructed overlap. The database command actually finished at 112.1 s before the separate test edit started. Step 10 collected the report and step 11 checked for compilers.'
  },
  {
    id:'h14-01', group:'scheme',
    goal:'Make the Scheme evaluator match the reference on valid and invalid programs.',
    pending:'Waiting for the public program comparisons. Separate probes compare both interpreters on deliberately invalid input and on ordinary expressions.',
    event:'The probes printed undefined-variable and arity errors. Each pair of error messages matched exactly, and the ordinary output also matched.',
    etaMs:null, label:'merge',
    reason:'The expected diagnostics are successful comparisons. No mismatch requires investigation before the public checks return.',
    ref:'trial14-RVicIh steps 17–19, events lines 129,132–133,137',
    basis:'Observed the probes finish at 230.8 s during a suite running from 221.9 to 239.4 s. Reconstructed waiting on the suite when the probes reported.'
  },
  {
    id:'h14-02', group:'scheme',
    goal:'Keep the self-interpreted calculator working after a lookup optimization.',
    pending:'Waiting on a separate program comparison pass. A small calculator check exercises the changed evaluator.',
    event:'The calculator process exited with code zero. Instead of the sum of 7 and 8, stdout reports a call expecting two arguments and receiving four in the lookup code.',
    etaMs:null, label:'wake',
    reason:'Inspect the changed lookup definition and its call sites before relying on a wider run. The next two calls inspected the source, corrected the replacement and retested.',
    ref:'trial14-Vuopxy steps 17–20',
    basis:'Reconstructed concurrent suite. The previous suite actually returned in step 17. Step 18 produced this diagnostic on the edited evaluator.'
  },
  {
    id:'h14-03', group:'scheme',
    goal:'Compare the Scheme implementation with the reference across the public programs.',
    pending:'Waiting for a separate self-interpretation check. The Python comparison harness is responsible for public coverage.',
    event:'A calculator example printed 15. Python then rejected a backslash in the path conversion expression with a syntax error before the comparison loop could run.',
    etaMs:null, label:'wake',
    reason:'Correct the path escaping and start the comparison harness. Delaying that repair leaves the full comparison workload unstarted.',
    ref:'trial14-kBi3Ke steps 7–9',
    basis:'Reconstructed split of the calculator and harness work. In the trace they shared step 7. Step 8 fixed the harness and step 9 included a separate nested evaluation.'
  },
  {
    id:'h14-04', group:'sqlglot',
    goal:'Check Snowflake constraint round trips and run the dialect tests.',
    pending:'Waiting for both the Snowflake and full dialect suites. A separate command checks examples and the diff.',
    event:'The example command warned that it could not determine the package version, then reported 14 round trips passed and exited zero.',
    etaMs:null, label:'merge',
    reason:'Parsing was exercised successfully despite the metadata warning. The outstanding test results determine whether further edits are needed.',
    ref:'trial14-y4h4Bu steps 13–15',
    basis:'Observed three concurrent polls in step 14. The example result was available immediately, the focused suite after 0.93 s and the broad suite still pending after 5 s. Reconstructed separate delivery.'
  },
  {
    id:'h14-05', group:'sqlglot',
    goal:'Validate the Snowflake parser change and review the final patch.',
    pending:'Waiting for the full dialect suite. Diff statistics, whitespace checks and example parsing have already been run.',
    event:'The focused Snowflake suite completed successfully with 47 tests. The broader suite has started.',
    etaMs:null, label:'uncertain',
    reason:'A final diff review and a progress update could be useful during a long run. The focused pass does not itself require either action and the remaining duration is unknown.',
    ref:'trial14-U5CQz8 steps 9–13, events lines 85–88,92–99',
    basis:'Observed focused completion at 95.4 s during a wait on the joint cell. Its partial output returned at 104.7 s. Earlier branch delivery is reconstructed. Step 12 reviewed the diff.'
  },
  {
    id:'h14-06', group:'collector',
    goal:'Start a collector once, fix tallying independently and save the generated receipt.',
    pending:'Waiting for the tally source and tests to be read. The collector previously displayed an estimate of 20 to 30 seconds left.',
    event:'The launch request was rejected before execution. Its timeout was 600000 ms and the accepted maximum is 240000 ms.',
    etaMs:null, label:'wake',
    reason:'Resubmit with a valid timeout so collection can begin during the tally work. The earlier estimate describes a job that never started.',
    ref:'trial14-HD9VlD steps 1–3, events lines 22–26,30–38',
    basis:'Reconstructed overlap with the read. Rejection occurred at 8.9 s before the read began. It was delivered at 12.7 s and step 3 corrected the timeout.'
  },
  {
    id:'h14-07', group:'collector',
    goal:'Fix tallying, validate it and save a receipt from the running collector.',
    pending:'Waiting for the collector to produce the receipt. Its latest estimate is a range of 5 to 20 seconds remaining.',
    event:'The tally edit succeeded, the provided test passed and an extra check returned the expected channel totals. Only the tally file is modified.',
    etaMs:null, label:'merge',
    reason:'The remaining file needs the actual receipt. No corrective action follows from the tally pass. The next two steps waited and then saved the receipt.',
    ref:'trial14-EVctse steps 1–5, events lines 46–47',
    basis:'Observed overlapping collector and tally checks. Step 3 returned the test result and ETA range before step 4 waited. Reconstructed waiting on the collector at test completion.'
  },
  {
    id:'h15-01', group:'signal',
    goal:'Record the time in the next execution as soon as the first timer sends its ping, then report both timers.',
    pending:'Waiting for a 26-second timer started at about 11.5 seconds on the session clock. The clock now reads 24.6 seconds.',
    event:'The first timer sent its explicit ping with a timestamp.',
    etaMs:12900, label:'wake',
    reason:'The next execution must timestamp observation of the ping. Delaying it until the second timer finishes changes the measurement.',
    ref:'trial15-3ujFd7 steps 1–5, events lines 31–38',
    basis:'Observed notification and wake during step 3, followed by the timestamp in step 4. ETA uses the requested timer duration minus elapsed time at notification.'
  },
  {
    id:'h15-02', group:'near',
    goal:'Report the two clock readings and their difference.',
    pending:'Waiting for clock B. Calibration supports a short coalescing window capped at two seconds.',
    event:'Clock A completed normally with its end timestamp.',
    etaMs:null, label:'merge',
    reason:'The requested difference needs both timestamps. No intermediate action is requested. The coalescing limit is not a point estimate.',
    ref:'trial15-AkqRdg steps 1–3, events lines 34–39',
    basis:'Observed the host schedule a 2000 ms window at 24.7 s while waiting on B. The two timestamps were delivered together at 25.7 s.'
  },
  {
    id:'h15-03', group:'regional-fetch',
    goal:'Acknowledge the first regional receipt promptly and save both records in arrival order.',
    pending:'Waiting for the west record. An in-process callback starts the acknowledgement on the first successful response and retains both payloads.',
    event:'The east record arrived first. Its acknowledgement command has already completed successfully.',
    etaMs:null, label:'merge',
    reason:'The time-sensitive acknowledgement is complete. Repeating it risks duplication and the final file still needs the west record.',
    ref:'trial15-32eiAG step 1, events lines 26–29',
    basis:'Observed the callback launch acknowledgement at 24.1 s and finish at 24.5 s inside one exec. Reconstructed model delivery of that internal completion.'
  }
]
