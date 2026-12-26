"""Grouped retrieval with opposing examples, abstention and a separate ETA veto."""
import argparse
import json
import sys
from collections import Counter
from itertools import combinations
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from train import bridge  # initializes local LEARN17_LIB and thread limits
from dataset import clean, read

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.model_selection import GroupKFold

# Fixed before evaluating any data. These cutoffs are heuristics, not probabilities.
LEVELS = {"selective": (0.30, 0.075), "strict": (0.50, 0.15)}
LABELS = ("wake", "merge")
WEIGHTS = (0.5, 0.3, 0.2)  # event, goal, pending


def retrieve(rows, train, test, vectors):
    """Yield aligned cosine matrices [held row, training row]."""
    docs = [rows[i]["fields"] for i in train]
    lexical = []
    for field in range(3):
        # Separate vocabularies keep even the event-only IDF context-free.
        vec = TfidfVectorizer(analyzer="char", ngram_range=(3, 5), lowercase=False,
                              sublinear_tf=True, max_features=20000)
        if not any(len(f[field]) >= 3 for f in docs):
            vec.set_params(vocabulary={"<empty>": 0})
        indexed = vec.fit_transform([f[field] for f in docs])
        query = vec.transform([rows[i]["fields"][field] for i in test])
        lexical.append((query @ indexed.T).toarray())
    methods = {"char": np.stack(lexical)}
    if vectors is not None:
        # semantic.encode order: three unit vectors, two abs-differences, three scalars.
        width = (vectors.shape[1]-3)//5
        v = vectors[:, :3*width].reshape(len(rows), 3, width)
        methods["minilm"] = np.einsum("qfd,tfd->fqt", v[test], v[train])
        methods["hybrid"] = (methods["char"] + methods["minilm"])/2
    for name, fields in methods.items():
        yield name+"-event", fields[0]
        yield name+"-context", np.average(fields, axis=0, weights=WEIGHTS)


def decide(rows, train, similarity, short):
    # The runner-up must advocate the opposite label. Duplicates and large
    # families cannot inflate a vote count, but have more chances to be near.
    evidence = {}
    for label in LABELS:
        eligible = [j for j,i in enumerate(train) if rows[i]["label"] == label]
        if eligible:
            j = max(eligible, key=similarity.__getitem__)
            neighbor = rows[train[j]]
            evidence[label] = dict(id=neighbor["id"], group=neighbor["group"],
                                   similarity=float(similarity[j]))
    best = max(evidence, key=lambda k: (evidence[k]["similarity"], k == "merge"))
    support = evidence[best]["similarity"]
    gap = abs(evidence["wake"]["similarity"]-evidence["merge"]["similarity"]) if len(evidence)==2 else None
    out = dict(neighbors=evidence, raw=best, rawWithETA="merge" if short else best,
               support=support, gap=gap)
    for level, (minimum, margin) in LEVELS.items():
        reason = None
        if gap is None:
            reason = "single_training_class"
        elif support < minimum:
            reason = "weak_match"
        elif gap < margin:
            reason = "close_opposition"
        accepted = best if reason is None else None
        fallback = accepted or "merge"
        out[level] = dict(reason=reason, accepted=accepted, fallback=fallback,
                          withETA="merge" if short else fallback)
    return out


def confusion(pairs):
    # Maintain a defined count and undefined rates even at zero coverage.
    counts = Counter(pairs)
    tp, fp = counts["wake","wake"], counts["merge","wake"]
    fn, tn = counts["wake","merge"], counts["merge","merge"]
    n = tp+fp+fn+tn
    return dict(n=n, TP=tp, FP=fp, FN=fn, TN=tn,
                accuracy=(tp+tn)/n if n else None,
                recall=tp/(tp+fn) if tp+fn else None,
                precision=tp/(tp+fp) if tp+fp else None)


def contrasts(records):
    # Diagnostic only, after prediction. Exactly one scheduling field differs.
    pairs = {key: [] for key in ("event", "goal", "pending", "etaMs")}
    for i,j in combinations(range(len(records)), 2):
        a,b = records[i], records[j]
        if a["block"] != b["block"] or a["actual"] == b["actual"]:
            continue
        changed = [k for k,(x,y) in enumerate(zip(a["key"], b["key"])) if x != y]
        if len(changed) == 1:
            pairs[list(pairs)[changed[0]]].append((i,j))
    return pairs


def summarize(records):
    actual = [r["actual"] for r in records]
    pairs = contrasts(records)
    summary = {}
    for label in LABELS:
        summary["always-"+label] = confusion((y,label) for y in actual)
    for name in records[0]["models"]:
        model = [r["models"][name] for r in records]

        def scored(pred):
            result = confusion((y,p) for y,p in zip(actual, pred) if p is not None)
            result["coverage"] = result["n"]/len(actual)
            result["contrasts"] = {}
            for field, indices in pairs.items():
                both = [(i,j) for i,j in indices if pred[i] and pred[j]]
                result["contrasts"][field] = dict(
                    n=len(indices), bothCovered=len(both),
                    bothCorrect=sum(pred[i]==actual[i] and pred[j]==actual[j] for i,j in both))
            return result

        entry = {key: scored([m[key] for m in model]) for key in ("raw", "rawWithETA")}
        for level in LEVELS:
            policy = [m[level] for m in model]
            entry[level] = dict(
                rejected=Counter(p["reason"] for p in policy if p["reason"]),
                rejectedLabels=Counter(y for y,p in zip(actual,policy) if p["reason"]),
                etaVetoes=sum(p["fallback"] != p["withETA"] for p in policy),
                **{key: scored([p[key] for p in policy]) for key in ("accepted","fallback","withETA")})
        summary[name] = entry
    return summary, {key: [[records[i]["id"], records[j]["id"]] for i,j in links]
                     for key,links in pairs.items()}


def evaluate(rows, splits, vectors, short_ms):
    records, folds = [], []
    for fold, (train, test) in enumerate(splits):
        if {rows[i]["block"] for i in train} & {rows[i]["block"] for i in test}:
            raise ValueError("training and evaluation blocks overlap")
        held = []
        for i in test:
            r = rows[i]
            eta = r["x"]["etaMs"]
            held.append(dict(id=r["id"], group=r["group"], block=r["block"], fold=fold,
                             pool=r["pool"], key=r["key"], actual=r["label"], etaMs=eta,
                             short=eta is not None and eta<=short_ms, models={}))
        for name, similarities in retrieve(rows, train, test, vectors):
            for r, scores in zip(held, similarities, strict=True):
                r["models"][name] = decide(rows, train, scores, r["short"])
        records.extend(held)
        folds.append(dict(fold=fold, heldGroups=sorted({r["group"] for r in held}),
                          train=Counter(rows[i]["label"] for i in train),
                          test=Counter(r["actual"] for r in held)))
    aggregate, paired = summarize(records)
    for r in records:
        del r["key"]  # leave text in the original JSONL only
    return dict(folds=folds, aggregate=aggregate, contrasts=paired,
                etaKnown=sum(r["etaMs"] is not None for r in records),
                etaShort=sum(r["short"] for r in records)), records


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("train", type=Path)
    ap.add_argument("--test", type=Path)
    ap.add_argument("--aliases", type=Path)
    ap.add_argument("--encoder", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--folds", type=int, default=8)
    ap.add_argument("--short-ms", type=int, default=1500)
    args = ap.parse_args()
    if args.folds<2 or args.short_ms<0:
        ap.error("expected >=2 folds and a nonnegative ETA threshold")

    aliases = json.loads(args.aliases.read_text(encoding="utf-8-sig")) if args.aliases else {}
    audit = {}
    raw, audit["train"] = read(args.train, "train")
    if args.test:
        items, audit["test"] = read(args.test, "test")
        raw.extend(items)
    for r, f in zip(raw, bridge(raw), strict=True):
        r.update(f)
    rows = clean(raw, aliases, audit)
    # ETA is never indexed. Fail closed on repeated semantic triples split
    # over blocks even if differing ETA would bypass ordinary input dedup.
    seen = {}
    for r in rows:
        other = seen.setdefault(tuple(r["fields"]), r["block"])
        if other != r["block"]:
            ap.error(f"identical text across blocks {other} and {r['block']}, link them via --aliases")
    train = np.array([i for i,r in enumerate(rows) if r["pool"]=="train"])
    groups = [rows[i]["block"] for i in train]
    nfold = min(args.folds, len(set(groups)))
    if nfold<2 and not args.test:
        ap.error("need two training blocks for CV, or an independent test file")

    report = dict(data=audit, aliases=aliases, levels=LEVELS, fieldWeights=WEIGHTS,
                  shortMs=args.short_ms)
    vectors = None
    if args.encoder:
        from semantic import encode
        vectors, report["encoder"] = encode(args.encoder, rows)
    predictions = []
    if nfold>=2:
        indices = GroupKFold(n_splits=nfold).split(train, groups=groups)
        splits = [(train[a],train[b]) for a,b in indices]
        report["cv"], predictions = evaluate(rows, splits, vectors, args.short_ms)
    if args.test:
        test = np.array([i for i,r in enumerate(rows) if r["pool"]=="test"])
        report["external"], held = evaluate(rows, [(train,test)], vectors, args.short_ms)
        predictions.extend(held)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out/"report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf8")
    with (args.out/"predictions.jsonl").open("w", encoding="utf8") as f:
        for r in predictions:
            print(json.dumps(r, allow_nan=False), file=f)
    print(json.dumps(audit))


if __name__ == "__main__":
    main()
