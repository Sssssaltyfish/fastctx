# Study 17 · Async-RBench public evidence

[Async-RBench](https://arxiv.org/abs/2610.32429) published six reviewed
[website excerpts](https://github.com/pope8zdt/Async-RBench/blob/56c25554768a7eeb9b493361f4243ef330dbff8b/docs/site/published/data/trajectories.public.json).
These contain 38 events from six async episodes whose reported source counts
sum to 3,971. The missing records, including many starts and presentations,
prevent reconstructing the full histories. The published website file has
its own SHA-256. The hashes of the underlying runs are author-provided and
cannot be independently checked from excerpts.

## Reproduce

From this directory on Windows with Node 26, run `node async17.mjs prepare`
once online. This caches the website file and six small public task contracts.
Use `node async17.mjs` to analyze the cached files offline. Both commands
verify each digest before use, then write `ptc17-async/report.json` under
the experiment directory outside the source checkout. Neither command
executes quoted shell commands, launches a model or sends a prompt.

The [repository notice](https://github.com/pope8zdt/Async-RBench/blob/56c25554768a7eeb9b493361f4243ef330dbff8b/NOTICE)
attributes framework code and benchmark-authored metadata to Async-RBench
contributors under Apache-2.0. Task materials retain their
[upstream terms](https://github.com/pope8zdt/Async-RBench/blob/56c25554768a7eeb9b493361f4243ef330dbff8b/THIRD_PARTY_LICENSES.md).
Only this reader and interpretation belong in the source checkout.

## What the records support

Sequence numbers below are local to an episode. Follow sequence order even
when two events have equal elapsed times. Match action and completion IDs
within each episode. Missing references stay empty.

| Excerpt | Observable facts |
|---|---|
| release | Two delivery-to-presentation intervals were 3,906 and 14,016 ms. The comparison in #289 refers to both revisions reported in #165 and #195. The unrelated action ID at #303 has success true and exit 128. The matching action pair #315–316 exited 0. |
| replay | One completion was shown at #317 and #754. #722 explicitly identifies a replay. The decisions at #432, #720 and #800 were reject, use and use. #720 precedes #722 even though their timestamps match. First delivery to first presentation took 10,485 ms. |
| early-stop | Child 2 started at #10 and was cancelled at #428. Child 1's delivery #229 and main actions #264, #319 and #367 lie inside that 167,219 ms interval. A failed promotion #265 preceded the successful promotion #300. #319 references the promoted path. |
| reconsider | #382 and #684 reject then use the same completion. The presentation record is missing. |
| defer | #146 and #150 share a timestamp. The decision changed from defer to use at #316, 232,875 ms after #150. |
| continue | Infrastructure cancelled one child with HTTP 429. Another child completed at #476 and its output was acknowledged at #505. |

The six current public case contracts declare 35 prerequisite edges.
`task.edges` lists these as prerequisite then dependent. Their milestone IDs
are distinct from workstream IDs. The replay and defer excerpts have child
lane names that differ from the current contracts, so the reader flags
them and makes no positional substitution. A name match alone cannot prove
that archived runs used exactly the current task.

Only early-stop bounds a child's lifetime around another child's delivery
and subsequent main actions. This provides evidence of concurrent work.
The records leave the counterfactual benefit of waking sooner unresolved.
Exclude these examples from training, classifier accuracy and timing
estimates for the controlled trials. The three delivery-to-presentation
intervals measure the published system, with no attribution to any single
component. Formal DRS and success require a
[separate judge](https://github.com/pope8zdt/Async-RBench/blob/56c25554768a7eeb9b493361f4243ef330dbff8b/docs/judge-bundle.md).
