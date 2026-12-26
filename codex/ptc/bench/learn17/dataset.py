"""Build split boundaries before deduplication. Labels never resolve split collisions."""
import hashlib
import json
import math
from collections import Counter, defaultdict


def read(path, pool):
    rows = []
    raw = path.read_bytes()
    for line, text in enumerate(raw.decode("utf-8-sig").split("\n"), 1):
        if not text.strip():
            continue
        try:
            r = json.loads(text)
            fields = r["input"]
            x = {k: fields[k] for k in ("event", "goal", "pending", "etaMs")}
            if fields.get("previous"):
                x["previous"] = fields["previous"]
            if fields.get("others"):
                x["others"] = fields["others"]
            eta = x["etaMs"]
            if not all(isinstance(s, str) for s in (x["goal"], x["pending"], x["event"])):
                raise ValueError("expected string fields")
            if eta is not None and (type(eta) not in (int, float) or not math.isfinite(eta) or eta < 0):
                raise ValueError("invalid etaMs")
            if not all(isinstance(v, str) and v.strip() for v in (r["id"], r["group"])):
                raise ValueError("empty or invalid id/group")
            label = r["outcome"]["label"]
            if label not in ("wake", "merge", "uncertain"):
                raise ValueError("invalid label")
            rows.append(dict(id=r["id"], group=r["group"], trial=r.get("trial"),
                             observation=r.get("observation", "unspecified"),
                             pool=pool, label=label, x=x))
        except (KeyError, TypeError, ValueError) as error:
            raise ValueError(f"{path}:{line}: {error}") from error
    return rows, dict(sha256=hashlib.sha256(raw).hexdigest(), raw=len(rows),
                      observations=Counter(r["observation"] for r in rows),
                      labels=Counter(r["label"] for r in rows))


def clean(rows, aliases, audit):
    # Edges come from group, trial, id and identical *decision* inputs.
    # Preserve edges even when one row is later removed (uncertain/conflict).
    parent = {}

    def root(x):
        parent.setdefault(x, x)
        while x != parent[x]:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def join(a, b):
        a, b = root(a), root(b)
        parent[max(a, b)] = min(a, b)

    for alias, canonical in aliases.items():
        join(alias, canonical)
    seen = {}
    for r in rows:
        key = (*r["fields"], r["x"]["etaMs"])
        r["key"] = key
        for tag, value in (("input", key), ("id", r["id"]), ("trial", r["trial"])):
            if value is not None and value != "":
                join(r["group"], seen.setdefault((tag, value), r["group"]))
    for r in rows:
        r["block"] = root(r["group"])
    held = {r["block"] for r in rows if r["pool"] == "test"}
    kept = []
    for pool, stats in audit.items():
        same = defaultdict(list)
        removed = Counter()
        blocked = set()
        for r in rows:
            if r["pool"] != pool:
                continue
            if pool == "train" and r["block"] in held:
                removed["externalOverlap"] += 1
                blocked.add(r["group"])
            elif r["label"] == "uncertain":
                removed["uncertain"] += 1
            else:
                same[r["key"]].append(r)
        for values in same.values():
            if len({r["label"] for r in values}) != 1:
                removed["conflictingInput"] += len(values)
            else:
                removed["duplicate"] += len(values)-1
                values[0]["copies"] = [v["id"] for v in values]
                kept.append(values[0])
        left = [r for r in kept if r["pool"] == pool]
        stats.update(removed=removed, excludedGroups=sorted(blocked), kept=len(left),
                     keptLabels=Counter(r["label"] for r in left),
                     groups=len({r["group"] for r in left}), blocks=len({r["block"] for r in left}))
        if not left:
            raise ValueError(f"no eligible {pool} rows after cleaning: {stats}")
    return kept
