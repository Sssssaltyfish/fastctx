# Opposing-neighbor experiment

Use the same isolated Python, Node executable, JSONL schema and optional encoder as [train.py](README.md). From the project root, supply an independent test file if available. Omitting `--test` runs only grouped cross-validation. Omitting `--encoder` runs only character retrieval.

```sh
python -I -B repo/codex/ptc/bench/learn17/relational.py ptc17-train.jsonl --folds 128 --encoder ptc17-ml/minilm --test ptc17-ml/rel/challenge.jsonl --out ptc17-ml/rel/full
```

The default is up to eight grouped folds. A cap above the block count gives leave-one-block-out. The shared `dataset.clean` removes uncertain and conflicting targets, collapses duplicates and blocks external overlap by group, aliases, trial, ID and normalized input. As retrieval ignores ETA, identical text triples in distinct blocks also require an explicit alias via `--aliases`. The program stops if these triples cross blocks. Provide task-family aliases independently of the labels. This is a group holdout, not a chronological split.

## Reading the report

Each query retrieves one training example per class. Compare cosine similarities from separate field-specific character TF-IDF indexes (3–5 grams), frozen MiniLM or their arithmetic mean. Fit each vocabulary and IDF solely inside the training partition. Event-only retrieval sees just the event. Context retrieval uses the aligned event, goal and pending similarities with weights 0.5, 0.3 and 0.2. The parent task, evidence, previous calls and future outcomes supply no features. Larger classes still have more chances to contain a close neighbor.

- In `report.json`, `cv` and optional `external` contain `aggregate`, fold counts and matched pair IDs. Positive means wake. `raw` picks the closer label, breaking ties in favor of merge. `rawWithETA` vetoes wake for a known ETA at or below `--short-ms` (default 1500). Missing ETA has no effect.
- `selective` requires a best similarity of at least 0.30 and a gap of at least 0.075 to the opposing label. `strict` requires 0.50 and 0.15. Both abstain for a single training class. These fixed cutoffs are heuristics. Similarity scales vary by method and none of these numbers estimates a probability.
- `accepted` scores only non-abstentions and reports coverage. `fallback` assigns merge to every abstention. `withETA` applies the same independent short-wait veto after fallback. Check the rejected true labels and total false negatives alongside accepted accuracy. Zero coverage gives a null accuracy.
- `contrasts` counts opposite-label pairs within one held block that change exactly one of event, goal, pending or ETA. Pair selection happens after prediction. Both members must be right to score `bothCorrect`. The pair counts need not be independent.
- `predictions.jsonl` includes fold, held group, opposing neighbor IDs, similarities, gap, rejection reasons and decisions. Source text stays in the input files.

## Diagnostic sample

The local challenge contains the ten pairs from `pairs16.mjs`, held out together with five additional synthetic pairs. Four keep the goal fixed and change only the event (converter failure versus pass, usable signature versus missing signature, digest mismatch versus match, new snapshot versus no change). The last varies whether a worker has already started a repair. These examples test sensitivity to changing conditions. They cannot establish deployment prevalence or whether waking caused an improvement.

On the 31 distinct historical decisions in 11 held-out task families, raw character retrieval with context had TP/FP/FN/TN of 9/5/5/12. Its event-only counterpart had 4/7/10/10. The selective context policy accepted just one decision and missed every wake after fallback. The sample contained no controlled pairs, two known ETAs and no short ETAs. On the separate 15-pair challenge, context character retrieval got both labels right in 3/4 event contrasts and 1/9 goal contrasts. The conservative policy accepted none. These figures describe the local input snapshot with SHA-256 prefix `26728e2da938` and the challenge with prefix `25bd31523097`. No policy was chosen or deployed from these results.
