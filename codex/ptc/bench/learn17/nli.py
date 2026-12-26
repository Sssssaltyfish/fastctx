"""Compare entailment of two possible actions. All hypotheses are fixed."""
from hashlib import sha256
from time import perf_counter

import numpy as np
from scipy.special import expit

# Xenova/DeBERTa-v3-xsmall-mnli-fever-anli-ling-binary
# 42dedb84d69d3a3b4ad75ce1c1475f7c9f3a8b61. Label zero is entailment.
FILES = {
    "tokenizer.json": "a86f883318afa11c8c10466f1bf4efaeb6ded28a52cbe57217a8fa0d0a2a87df",
    "model_quantized.onnx": "dbe3c623b9e8e860cc6fd60acd8bbe3a50b08501b40fb958400144624efc54c2",
}
ACTIONS = (
    "An action is needed now, before the other job finishes.",
    "The next action must wait for the other job to finish.",
    "The new result is already handled or obsolete.",
    "The new result shows an unexpected failure that needs attention.",
)


def encode(directory, rows):
    from tokenizers import Tokenizer
    import onnxruntime as ort

    for name, sha in FILES.items():
        if sha256((directory/name).read_bytes()).hexdigest() != sha:
            raise ValueError(f"unexpected NLI file {name}")
    start = perf_counter()
    tok = Tokenizer.from_file(str(directory/"tokenizer.json"))
    # Preserve the hypothesis. The premise puts the event and pending job
    # first, so a long task description will only lose its tail.
    tok.enable_truncation(max_length=512, strategy="only_first")
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = opts.inter_op_num_threads = 1
    model = ort.InferenceSession(str(directory/"model_quantized.onnx"), opts,
                                 providers=["CPUExecutionProvider"])
    loaded = perf_counter()

    def margins(premise):
        out = []
        for action in ACTIONS:
            t = tok.encode(premise, action)
            scores = model.run(None, {
                "input_ids": np.asarray([t.ids], dtype=np.int64),
                "attention_mask": np.asarray([t.attention_mask], dtype=np.int64),
            })[0][0]
            out.append(float(scores[0] - scores[1]))
        return out

    def context(x):
        return ("New result: " + x["event"] + "\nOther job still running: "
                + x["pending"] + "\nInstructions: " + x["goal"])

    def features(f):
        times, vals, cached = [], [], {}
        for r in rows:
            key = f(r["x"])
            if key not in cached:
                before = perf_counter()
                cached[key] = margins(key)
                times.append(1000*(perf_counter()-before))
            vals.append(cached[key])
        warm = times[1:] or times
        a = np.asarray(vals)
        return (np.column_stack((a, a[:, 0]-a[:, 1], a[:, 3]-a[:, 2])),
                dict(distinct=len(times), firstMs=times[0],
                     p50Ms=float(np.median(warm)), p95Ms=float(np.percentile(warm, 95))))

    event, event_time = features(lambda x: "New result: "+x["event"])
    contextual, context_time = features(context)
    # These scores express relative preference, not calibrated probabilities.
    zero = {"nli-event-zero": expit(event[:, 4]), "nli-context-zero": expit(contextual[:, 4])}
    return (zero, np.hstack((event, contextual)), dict(
        bytes=sum((directory/name).stat().st_size for name in FILES), ort=ort.__version__,
        loadMs=1000*(loaded-start), hypotheses=ACTIONS, event=event_time, context=context_time))
