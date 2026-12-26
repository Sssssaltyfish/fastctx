# Grouped completion diagnostics

This is a local, offline experiment. The scheduling module uses built-in Node APIs. The optional English embedding and entailment comparisons use frozen pretrained models. The [study guide](../reproduce17.md) supplies a public, deidentified subset and exact run names.

## Reproduce

Use Node 22+ and Python 3.13 in an isolated environment. Install the pinned packages from `requirements.txt` there. With an embedded interpreter, set `LEARN17_LIB` to the absolute package directory or a platform-separated list of directories. Set `LEARN17_NODE` for a specific Node executable. Run from this folder, substituting your own input and output paths.

```sh
python -I -B train.py train.jsonl --out local-run
python -I -B train.py train.jsonl --test unseen.jsonl --out external-run --aliases aliases.json
```

Every input line has this shape. Additional metadata and outcome fields are ignored for prediction.

```json
{"id":"e1","trial":"run1","group":"compile","observation":"observed","input":{"goal":"Fix broken builds","event":"Compile failed","pending":"Running package checks","etaMs":null},"outcome":{"label":"wake"}}
```

Use stable independent task-family names in `group`. Optional `--aliases` maps names to their canonical family in a JSON object. Group aliases, identical trial IDs, identical record IDs and duplicate projected inputs link rows transitively. Use distinct global IDs. Empty or omitted trial IDs do not create links. The external test takes precedence over entire overlapping training components, even for uncertain observations. Fix the split before looking at results and keep all primary traces out of the first deployed training file.

Only `wake` and `merge` supply training or test targets. After excluding uncertain records, drop conflicting labels for the same normalized event, goal, pending text and ETA, then retain the first record of each remaining duplicate set. This conservative projection matches deployment, including when the offline extended-context variant would see differences. The report records counts at each step. Preserve raw JSONL separately to audit evidence.

## Comparisons

- The positive class is wake. A false positive interrupts a merge. A false negative defers a wake. Report both counts against the constant policies and the training majority (`prior`, ties wake).
- Compare event-only and goal + pending + event using word unigram/bigram TF-IDF with L2 logistic regression, and character 3–5 gram TF-IDF with a linear SVM. Word features encode their source field. `extended-word-lr` adds optional `input.previous` and `input.others`. Without extra text this duplicates the context baseline.
- Structure includes field lengths, lexical cues, token overlap, ETA presence, log duration and a short-wait indicator. Compare logistic regression and Extra Trees on structure alone, then compare ordinary and class-balanced logistic regression on words plus structure. Text is NFC-normalized, camel-case split, lowercased and whitespace folded. Strings longer than 8192 UTF-16 units retain both ends.
- Use up to eight GroupKFold partitions by default. Increase `--folds` to the block count for leave-one-block-out. Fit vocabularies, document frequencies and classifiers on each training partition alone. Single-class training folds fall back to that class and stay in aggregate counts. Single-class test folds have undefined balanced accuracy, represented as null. The final training pool must include both classes to export. A sole training block requires an external test.
- `combined` is the prespecified deployable model. It uses the three text fields plus ETA at a default threshold of 0.5. The optional positive `--fp-cost` and `--fn-cost` shift the threshold on `combined-cost` and on export. For predicted wake probability p, wake if p/(1−p) ≥ FP cost / FN cost. If `--target-prior` is specified, first multiply predicted odds by the ratio of target to training wake odds. These are sensitivity analyses assuming approximate calibration and stable class conditionals. The independent `combined-fp2` and `combined-fn2` comparisons fix the cut at 2/3 and 1/3. They never set the export threshold.
- SVM scores are signed margins. Other learned scores are uncalibrated estimates. Accuracy on retrospective labels does not estimate causal time savings.

### Optional CPU semantic comparison

Install `onnxruntime==1.22.1` and `tokenizers==0.21.4` in the same environment. Download [tokenizer.json](https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9/tokenizer.json) and [model_quantized.onnx](https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9/onnx/model_quantized.onnx) into one directory and pass `--encoder PATH`. File digests are checked locally. Keep downloaded assets outside Git.

Encode each normalized field separately with frozen MiniLM, truncated at 256 tokens. Use normalized mean-pooled embeddings, absolute event-to-context differences and pairwise cosine similarities with a logistic head, with or without structure. The fixed encoder has no access to target labels or other inputs. This variant does not change the exported model.

For `--nli PATH`, place [tokenizer.json](https://huggingface.co/Xenova/DeBERTa-v3-xsmall-mnli-fever-anli-ling-binary/resolve/42dedb84d69d3a3b4ad75ce1c1475f7c9f3a8b61/tokenizer.json) and [model_quantized.onnx](https://huggingface.co/Xenova/DeBERTa-v3-xsmall-mnli-fever-anli-ling-binary/resolve/42dedb84d69d3a3b4ad75ce1c1475f7c9f3a8b61/onnx/model_quantized.onnx) in a different directory. [nli.py](nli.py) checks both digests and compares entailment of four fixed statements for the event and for its surrounding context. The two zero-shot predictors use relative margins. The logistic heads fit the margins and differences only on training folds.

[relational.py](relational.py) uses the same held-out split for nearest-neighbor retrieval with character features, embeddings and a hybrid. Report the fraction answered alongside selective accuracy. The [retrieval diagnostic](README-relational.md) includes an offline merge-on-rejection baseline. The online link and schema experiments preserve immediate delivery when they abstain. Masking the prior after deduplication tests what a representation has lost while retaining both members of opposing pairs.

## Outputs and inference

```js
import {loadModel} from './infer.mjs'
const predict = loadModel('local-run/model.json')
const {label, score, threshold} = predict({goal, pending, event, etaMs})
```

Load once per process. `model.json` contains fitted vocabulary and weights, so keep it local. Every run compares Node labels and scores with the Python classifier over all retained inputs, with a maximum absolute score error of 1e-10. An external test is never part of the final fit. Without an external test, only held-out CV predictions are reported.

- `report.json` includes input hashes, cleaning counts, held groups, fold-level confusion matrices, pooled scores, mean accuracy per independent block, and evidence-specific counts. Cost columns report totals in the specified units and under 2:1 and 1:2 ratios.
- `predictions.jsonl` gives one held-out prediction per eligible row and model. Train rows are out of fold. Test rows use the final training model. The field `equivalentIds` lists matching IDs including the retained record. The secondary metric `withDuplicates` counts predictions once per original resolved occurrence to show the effect of skew. It is omitted for extended context, where extra fields may differ.
- `node` measures JSON loading and initialization, first prediction and 500 warm predictions following 50 warmups, including text preprocessing. It excludes process startup and module import. `latency` measures size and in-memory deserialization of the fitted Python estimator and vectorizer, then single-row scoring of precomputed features. Encoder weights, load time and three-field embedding times appear separately under `encoder`. Python classifier timings exclude feature construction. These timings are machine-dependent.
