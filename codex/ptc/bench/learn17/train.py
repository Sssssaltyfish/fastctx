"""Grouped offline evaluation and export. See README.md for assumptions."""
import argparse
import json
import math
import os
import pickle
import subprocess
import sys
from pathlib import Path
from time import perf_counter

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # Also supports isolated, embedded CPython.
if os.environ.get("LEARN17_LIB"):
    sys.path[1:1] = os.environ["LEARN17_LIB"].split(os.pathsep)
for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[name] = "1"

import numpy as np
import scipy
import sklearn
from scipy.sparse import csr_matrix, hstack
from scipy.special import expit
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold
from sklearn.svm import LinearSVC

from dataset import clean, read


def bridge(rows, *args):
    return json.loads(subprocess.run(
        [os.environ.get("LEARN17_NODE", "node"), HERE / "bridge.mjs", *args],
        input=json.dumps([r["x"] for r in rows]).encode(), stdout=subprocess.PIPE, check=True
    ).stdout)


def identity(x):
    return x


def fit_words(rows, fit, view):
    docs = [r["terms"][0] if view == "event" else
            sum(r["terms"], []) + (r.get("extra", []) if view == "extended" else [])
            for r in rows]
    vec = TfidfVectorizer(analyzer=identity, sublinear_tf=True, max_features=8192)
    if not any(docs[i] for i in fit):
        vec.set_params(vocabulary={"<empty>": 0})
    vec.fit([docs[i] for i in fit])
    return vec, vec.transform(docs)


def matrices(rows, train, semantic):
    structure = csr_matrix([r["structure"] for r in rows])
    event_vec, event = fit_words(rows, train, "event")
    vec, text = fit_words(rows, train, "context")
    yield "event-word-lr", event, event_vec, LogisticRegression()
    yield "context-word-lr", text, vec, LogisticRegression()
    ext_vec, extended = fit_words(rows, train, "extended")
    yield "extended-word-lr", extended, ext_vec, LogisticRegression()
    for prefix, n in [("event", 1), ("context", 3)]:
        docs = ["\n".join(r["fields"][:n]) for r in rows]
        chars = TfidfVectorizer(analyzer="char", ngram_range=(3, 5), lowercase=False,
                               sublinear_tf=True, max_features=20000)
        if not any(len(docs[i]) >= 3 for i in train):
            chars.set_params(vocabulary={"<empty>": 0})
        chars.fit([docs[i] for i in train])
        yield prefix+"-char-svm", chars.transform(docs), chars, LinearSVC(random_state=17)
    yield "structure-lr", structure, None, LogisticRegression()
    yield "structure-trees", structure, None, ExtraTreesClassifier(
        n_estimators=96, min_samples_leaf=2, random_state=17, n_jobs=1)
    for name, values in semantic["vectors"].items():
        yield name+"-lr", values, None, LogisticRegression()
        yield name+"-structure-lr", hstack([values, structure], format="csr"), None, LogisticRegression()
    combined = hstack([text, structure], format="csr")
    yield "combined-balanced", combined, vec, LogisticRegression(class_weight="balanced")
    yield "combined", combined, vec, LogisticRegression()


def metric(y, pred, args):
    tn, fp, fn, tp = map(int, np.bincount(y*2 + pred.astype(int), minlength=4))
    def ratio(a, b):
        return a/b if b else None
    return dict(n=len(y), TP=tp, FP=fp, FN=fn, TN=tn, accuracy=(tp+tn)/len(y),
                precision=ratio(tp, tp+fp), recall=ratio(tp, tp+fn), fpr=ratio(fp, fp+tn),
                balancedAccuracy=((tp/(tp+fn)+tn/(tn+fp))/2 if tp+fn and tn+fp else None),
                cost=fp*args.fp_cost + fn*args.fn_cost, costFP2=2*fp+fn, costFN2=fp+2*fn)


def measure(clf, x, vec):
    # Compare fitted estimator states. Input transformation and encoder excluded.
    payload = pickle.dumps((vec, clf), protocol=5)
    t = perf_counter()
    model = pickle.loads(payload)[1]  # Only the in-memory bytes just produced here.
    load_ms = 1000*(perf_counter()-t)
    inputs = [x[i:i+1] for i in range(min(x.shape[0], 32))]
    samples = []
    for i in range(65):
        one = inputs[i % len(inputs)]
        start = perf_counter()
        score(model, one)
        samples.append(1000*(perf_counter()-start))
    return dict(stateBytes=len(payload), loadMs=load_ms, firstMs=samples[0],
                warmP50Ms=float(np.median(samples[1:])), warmP95Ms=float(np.percentile(samples[1:], 95)))


def score(model, x):
    if isinstance(model, LinearSVC):
        return model.decision_function(x)  # Signed margin, not a probability.
    return model.predict_proba(x)[:, 1]


def threshold(args, prior):
    # Approximate label-shift adjustment. No test frequencies or outcomes used.
    p = args.target_prior if args.target_prior is not None else prior
    return float(expit(math.log(args.fp_cost/args.fn_cost) +
                       math.log(prior/(1-prior)) - math.log(p/(1-p))))


def export(out, vec, clf, limit, rows, matrix):
    w = clf.coef_[0]
    idf = vec.idf_
    model = dict(version="learn17/word-structure-1", bias=float(clf.intercept_[0]), threshold=limit,
                 vocab={token: [idf[i], w[i]] for token, i in vec.vocabulary_.items()},
                 structure=w[len(idf):].tolist())
    path = out / "model.json"
    path.write_text(json.dumps(model, separators=(",", ":"), sort_keys=True), encoding="utf8")
    check = bridge(rows, path)
    actual = check.pop("results")
    expected = score(clf, matrix)
    error = float(np.max(abs(expected - [r["score"] for r in actual])))
    if error > 1e-10 or any((v >= limit) != (r["label"] == "wake")
                             for v, r in zip(expected, actual)):
        raise ValueError(f"Node parity failed, max score error {error}")
    return dict(**check, bytes=path.stat().st_size, threshold=limit,
                parityRows=len(rows), maxScoreError=error)


def evaluate(rows, y, blocks, splits, semantic, args, final, outputs):
    folds = []
    predictions = {}
    for k, (train, test) in enumerate(splits):
        export_only = test is None
        if export_only:
            limit = threshold(args, float(np.mean(y[train])))
            for name, x, vec, clf in matrices(rows, train, semantic):
                clf.fit(x[train], y[train])
                final["latency"][name] = measure(clf, x[train], vec)
                if name == "combined":
                    final["node"] = export(args.out, vec, clf, limit, rows, x)
            return
        if set(blocks[train]) & set(blocks[test]):
            raise ValueError("group leakage")
        prior = float(np.mean(y[train]))
        limit = threshold(args, prior) if 0 < prior < 1 else 0.5
        fold = dict(fold=k, train=len(train), trainWake=int(y[train].sum()),
                    test=len(test), testWake=int(y[test].sum()), threshold=limit,
                    singleClassTrain=prior in (0, 1), singleClassTest=len(set(y[test]))==1,
                    heldGroups=sorted({rows[i]["group"] for i in test}), models={})
        folds.append(fold)

        def record(name, scores, cut=0.5):
            pred = scores >= cut
            fold["models"][name] = metric(y[test], pred, args)
            predictions.setdefault(name, []).append((test, pred))
            for i, val, decision in zip(test, scores, pred):
                outputs[i]["fold"] = k
                outputs[i]["models"][name] = dict(score=float(val), threshold=cut,
                                                   label="wake" if decision else "merge")

        record("always-merge", np.zeros(len(test)))
        record("always-wake", np.ones(len(test)))
        record("prior", np.full(len(test), prior))
        for name, values in semantic["zero"].items():
            record(name, values[test])
        for name, x, vec, clf in matrices(rows, train, semantic):
            cut = 0. if isinstance(clf, LinearSVC) else 0.5
            if fold["singleClassTrain"]:
                # Include every held row in totals, clearly mark prior fallback.
                values = np.full(len(test), 2*prior-1 if cut == 0 else prior)
            else:
                clf.fit(x[train], y[train])
                values = score(clf, x[test])
                if final is not None:
                    final["latency"][name] = measure(clf, x[test], vec)
                    if name == "combined":
                        final["node"] = export(args.out, vec, clf, limit, rows, x)
            record(name, values, cut)
            if name == "combined":
                record("combined-cost", values, limit)
                record("combined-fp2", values, 2/3)
                record("combined-fn2", values, 1/3)

    aggregate = {}
    for name, chunks in predictions.items():
        idx = np.concatenate([i for i, _ in chunks])
        pred = np.concatenate([p for _, p in chunks])
        counts = metric(y[idx], pred, args)
        # Restore the observed frequency of equivalent inputs for sensitivity
        # analysis without multiplying their weight during training.
        repeats = [len(rows[i]["copies"]) for i in idx]
        if name != "extended-word-lr":
            counts["withDuplicates"] = metric(np.repeat(y[idx], repeats), np.repeat(pred, repeats), args)
        counts["macroBlockAccuracy"] = float(np.mean([
            np.mean((y[idx] == pred)[blocks[idx] == b]) for b in set(blocks[idx])
        ]))
        counts["byObservation"] = {}
        evidence = np.array([rows[i]["observation"] for i in idx])
        for level in np.unique(evidence):
            mask = evidence == level
            counts["byObservation"][str(level)] = metric(y[idx][mask], pred[mask], args)
        aggregate[name] = counts
    return dict(folds=folds, aggregate=aggregate)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("train", type=Path)
    ap.add_argument("--test", type=Path)
    ap.add_argument("--aliases", type=Path, help="JSON map of group alias to canonical group")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--encoder", type=Path, help="local directory for optional MiniLM")
    ap.add_argument("--nli", type=Path, help="local directory for optional entailment model")
    ap.add_argument("--hide-test-state", action="store_true",
                    help="mask prior tool result after defining paired test rows")
    ap.add_argument("--folds", type=int, default=8)
    ap.add_argument("--fp-cost", type=float, default=1.)
    ap.add_argument("--fn-cost", type=float, default=1.)
    ap.add_argument("--target-prior", type=float, help="assumed deployment wake rate")
    args = ap.parse_args()
    if args.folds < 2 or not all(math.isfinite(c) and c > 0 for c in [args.fp_cost, args.fn_cost]):
        ap.error("need >=2 folds and positive finite costs")
    if args.target_prior is not None and not 0 < args.target_prior < 1:
        ap.error("target prior must lie strictly between 0 and 1")

    aliases = json.loads(args.aliases.read_text(encoding="utf-8-sig")) if args.aliases else {}
    audit = {}
    raw, audit["train"] = read(args.train, "train")
    if args.test:
        extra, audit["test"] = read(args.test, "test")
        raw.extend(extra)
    for r, f in zip(raw, bridge(raw), strict=True):
        r.update(f)
    rows = clean(raw, aliases, audit)
    if args.hide_test_state:
        # Preserve both sides of a status reversal in the external test. If
        # masked before cleaning, they would disappear as conflicting labels.
        # Recompute all test features. Do not alter any training features.
        changed = [r for r in rows if r["pool"] == "test" and "\nPrevious tool result: " in r["x"]["goal"]]
        if not changed:
            ap.error("--hide-test-state requires a test pool with public state")
        for r in changed:
            r["x"]["goal"] = r["x"]["goal"].split("\nPrevious tool result: ", 1)[0]
        training_keys = {r["key"] for r in rows if r["pool"] == "train"}
        for r, f in zip(changed, bridge(changed), strict=True):
            r.update(f)
            if (*r["fields"], r["x"]["etaMs"]) in training_keys:
                raise ValueError("masked test input overlaps training")
        audit["test"]["stateMasked"] = len(changed)
    blocks = np.array([r["block"] for r in rows])
    y = np.array([int(r["label"] == "wake") for r in rows])
    train = np.array([i for i,r in enumerate(rows) if r["pool"] == "train"], dtype=int)
    test = np.array([i for i,r in enumerate(rows) if r["pool"] == "test"], dtype=int)
    if len(set(y[train])) < 2:
        raise ValueError(f"cannot export from one class: {audit}")
    nfold = min(args.folds, len(set(blocks[train])))
    if nfold < 2 and not args.test:
        raise ValueError("need two independent training groups for CV, or supply an external test")
    args.out.mkdir(parents=True, exist_ok=True)
    report = dict(data=audit, aliases=aliases, fpCost=args.fp_cost, fnCost=args.fn_cost,
                  targetPrior=args.target_prior, python=sys.version, numpy=np.__version__,
                  scipy=scipy.__version__, sklearn=sklearn.__version__, latency={})
    semantic = {"zero": {}, "vectors": {}}
    if args.encoder:
        from semantic import encode
        semantic["vectors"]["minilm"], report["encoder"] = encode(args.encoder, rows)
    if args.nli:
        from nli import encode as entail
        semantic["zero"], semantic["vectors"]["nli"], report["nli"] = entail(args.nli, rows)
    results = [dict(id=r["id"], group=r["group"], block=r["block"], pool=r["pool"],
                    observation=r["observation"], equivalentIds=r["copies"],
                    actual=r["label"], models={}) for r in rows]
    if nfold >= 2:
        split = GroupKFold(n_splits=nfold).split(train, groups=blocks[train])
        cv = [(train[a], train[b]) for a,b in split]
        report["cv"] = evaluate(rows, y, blocks, cv, semantic, args, None, results)
    # Fit the export only on the retained training pool. Without an external
    # test, exercise timing and parity on training inputs and discard scores.
    final = evaluate(rows, y, blocks, [(train, test if args.test else None)],
                     semantic, args, report, results)
    if args.test:
        report["external"] = final
    with (args.out/"predictions.jsonl").open("w", encoding="utf8") as f:
        for r in results:
            if r["models"]:
                print(json.dumps(r), file=f)
    (args.out/"report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf8")
    print(json.dumps(dict(data=audit, node=report["node"]), ensure_ascii=True))


if __name__ == "__main__":
    main()
