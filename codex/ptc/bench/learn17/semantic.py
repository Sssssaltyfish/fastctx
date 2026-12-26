"""Optional frozen English encoder. No network or fitting during evaluation."""
import hashlib
import time
from pathlib import Path

import numpy as np

# Xenova/all-MiniLM-L6-v2, commit 751bff37182d3f1213fa05d7196b954e230abad9
FILES = {
    "tokenizer.json": "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
    "model_quantized.onnx": "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
}


def encode(directory: Path, rows):
    import onnxruntime as ort
    from tokenizers import Tokenizer

    for name, sha in FILES.items():
        if hashlib.sha256((directory / name).read_bytes()).hexdigest() != sha:
            raise ValueError(f"unexpected encoder file {name}")
    start = time.perf_counter()
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=256)
    opts = ort.SessionOptions()
    opts.inter_op_num_threads = opts.intra_op_num_threads = 1
    session = ort.InferenceSession(str(directory / "model_quantized.onnx"), opts,
                                   providers=["CPUExecutionProvider"])
    loaded = time.perf_counter()

    def embedding(text):
        # One sequence at a time. No padding or cross-example quantization.
        t = tokenizer.encode(text)
        vectors = session.run(None, {"input_ids": np.array([t.ids], dtype=np.int64),
                                    "attention_mask": np.array([t.attention_mask], dtype=np.int64),
                                    "token_type_ids": np.array([t.type_ids], dtype=np.int64)})[0][0]
        v = vectors.mean(axis=0)
        return v / max(np.linalg.norm(v), 1e-9)

    def triple(fields):
        event, goal, pending = map(embedding, fields)
        return np.concatenate([event, goal, pending, abs(event-goal), abs(event-pending),
                               [event @ goal, event @ pending, goal @ pending]])

    times, encoded = [], []
    for r in rows:
        t = time.perf_counter()
        encoded.append(triple(r["fields"]))
        times.append(1000*(time.perf_counter()-t))
    # This fixed representation is independent of labels, vocabulary and split.
    return np.stack(encoded), dict(bytes=sum((directory/n).stat().st_size for n in FILES),
                                   loadMs=1000*(loaded-start), firstMs=times[0],
                                   p50Ms=float(np.median(times[1:])), p95Ms=float(np.percentile(times[1:], 95)),
                                   ort=ort.__version__)
