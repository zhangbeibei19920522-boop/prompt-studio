"""Offline subprocess entry point using the separately provisioned TG bundle.

No ASR is constructed. Model imports occur only in this selected backend's
process, so its dependency set and socket guards cannot affect normal Agents.
"""
from __future__ import annotations

import base64
import hashlib
import json
from importlib import metadata
import os
from pathlib import Path
import sys
import time

SOURCE_COMMIT = "11b3a634d858ea3e4ae5453600b7463a9e5f793c"
VARIANT = "native_hybrid_nv3s_final_recovery_v01"
PROTOCOL_OUTPUT = sys.stdout


def main() -> None:
    lane, root_arg = sys.argv[1:]
    root = Path(root_arg).resolve()
    if lane not in {"acoustic", "semantic"} or sys.version_info < (3, 12) or os.name == "nt":
        raise ValueError("unsupported_worker_environment")
    manifest_path = root / "turnguard-as-bundle.json"
    manifest = json.loads(manifest_path.read_text())
    if manifest.get("source_commit") != SOURCE_COMMIT or manifest.get("variant") != VARIANT:
        raise ValueError("bundle_version_mismatch")
    versions = manifest.get("worker_dependencies", {}).get(lane, {})
    if not {"numpy", "onnxruntime"} <= set(versions):
        raise ValueError("worker_dependency_manifest_missing")
    if any(metadata.version(name) != version for name, version in versions.items()):
        raise ValueError("worker_dependency_mismatch")
    files = manifest.get("files", {})
    if not files:
        raise ValueError("bundle_manifest_empty")
    for relative, digest in files.items():
        path = (root / relative).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError("bundle_path_invalid")
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError("bundle_checksum_mismatch")
    source = root / "experiments/turnguard/src"
    # All Python source and configuration in the prepared bundle must be sealed.
    required = [*source.rglob("*.py"), *(root / "experiments/turnguard/configs").glob("*.yaml")]
    if any(path.relative_to(root).as_posix() not in files for path in required):
        raise ValueError("unsealed_bundle_source")
    sys.path.insert(0, str(source))
    os.chdir(root)
    nonverbal = None
    sys.stdout = sys.stderr  # Third-party model logs cannot corrupt the IPC protocol.
    if lane == "acoustic":
        import numpy as np
        from turnguard_lab.adaptive_config import load_adaptive_spec
        from turnguard_lab.adaptive_contracts import CausalWindowView
        from turnguard_lab.adaptive_detector import LiteGuardFastScorer
        from turnguard_realtime.models import EfficientATWorker
        spec = load_adaptive_spec(root / "experiments/turnguard/configs/adaptive-interruption-v0.1.yaml")
        fast = LiteGuardFastScorer.from_cache(spec, root / "runtime/cache/turnguard/models", time.perf_counter_ns)
        if spec.liteguard_threshold != 0.33895206451416016:
            raise ValueError("acoustic_threshold_mismatch")
        nonverbal = EfficientATWorker(root)
        warmup = np.zeros(48000, dtype=np.float32)
        warmup.setflags(write=False)
        warmup_point = fast.score(CausalWindowView(overlap_id="warmup", samples=warmup,
            sample_rate_hz=16000, first_sample_at_ms=0,
            audio_available_until_ms=3000, observed_at_ms=3000), 3000)
        if str(warmup_point.status) not in {"OK", "EvidenceStatus.OK"}:
            raise ValueError("acoustic_warmup_failed")
        nonverbal.score(warmup, 0, 3000)
    else:
        from turnguard_semantic_ack.model import SemanticModel, format_prompt, environment_identity, WARMUP_PROMPT
        environment_identity()
        semantic = SemanticModel(root / "runtime/cache/turnguard/models/semantic-ack-e3a3738-v01")
        semantic.score(WARMUP_PROMPT)
    print(json.dumps({"status": "READY", "source_commit": SOURCE_COMMIT, "variant": VARIANT, "lane": lane}), flush=True, file=PROTOCOL_OUTPUT)
    try:
        while raw := sys.stdin.buffer.readline(1_048_577):
            if len(raw) > 1_048_576 or not raw.endswith(b"\n"):
                raise ValueError("request_too_large")
            request = json.loads(raw)
            request_id = request["id"]
            try:
                if lane == "acoustic":
                    pcm = np.frombuffer(base64.b64decode(request["pcm16"], validate=True), dtype="<i2")
                    samples = pcm.astype(np.float32) / 32768.0
                    samples.setflags(write=False)
                    end = request["end_ms"]
                    start = end - len(samples) // 16
                    if not 0 < len(samples) <= 48_000 or len(samples) % 16:
                        raise ValueError("pcm_window_invalid")
                    window = CausalWindowView(overlap_id=str(request["overlap"]), samples=samples,
                        sample_rate_hz=16000, first_sample_at_ms=start,
                        audio_available_until_ms=end, observed_at_ms=end)
                    point = fast.score(window, end)
                    if str(point.status) not in {"OK", "EvidenceStatus.OK"}:
                        raise ValueError("acoustic_score_failed")
                    nv = nonverbal.score(samples, start, end)
                    reply = {"probability": point.probability, "nonverbal": nv["positive_nonverbal"]}
                else:
                    value = semantic.score(format_prompt(request["assistant_text"], request["user_text"]))
                    reply = {key: value[key] for key in ("probabilities", "top_action", "unique_top")}
                reply.update(id=request_id, status="OK")
            except Exception:
                fatal = nonverbal is not None and nonverbal.broken
                reply = {"id": request_id, "status": "FATAL" if fatal else "ERROR"}
            print(json.dumps(reply, allow_nan=False), flush=True, file=PROTOCOL_OUTPUT)
            if reply["status"] == "FATAL":
                break
    finally:
        if nonverbal is not None:
            nonverbal.close()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print(json.dumps({"status": "ERROR"}), flush=True, file=PROTOCOL_OUTPUT)
        raise SystemExit(1) from None
