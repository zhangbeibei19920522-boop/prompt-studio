"""Explicit opt-in boundary for the experimental local interruption backend.

Importing this module has no model, SDK, process, or network side effects.
"""
from __future__ import annotations

import asyncio
from contextlib import suppress
from dataclasses import dataclass
import json
import logging
import os
from pathlib import Path
import signal
import sys
from types import FunctionType, MethodType
from typing import Any

SOURCE_COMMIT = "11b3a634d858ea3e4ae5453600b7463a9e5f793c"
VARIANT = "native_hybrid_nv3s_final_recovery_v01"
logger = logging.getLogger(__name__)
STARTUP_TIMEOUT_SECONDS = 2.0
STARTUP_CLEANUP_TIMEOUT_SECONDS = 1.0


class TurnGuardUnavailable(RuntimeError):
    """A selected backend cannot safely start; never silently select Cloud."""


@dataclass(frozen=True)
class Settings:
    workspace: Path
    python: str
    semantic_python: str | None = None


def load_settings() -> Settings:
    raw = os.environ.get("CDM_TURNGUARD_WORKSPACE", "").strip()
    if not raw:
        raise TurnGuardUnavailable("TurnGuard model bundle is not configured on this worker.")
    root = Path(raw).expanduser().resolve()
    required = (
        "turnguard-as-bundle.json",
        "experiments/turnguard/src/turnguard_lab/adaptive_detector.py",
        "experiments/turnguard/src/turnguard_semantic_ack/model.py",
        "experiments/turnguard/configs/adaptive-interruption-v0.1.yaml",
        "runtime/cache/turnguard/models/semantic-ack-e3a3738-v01/onnx/model_q8.onnx",
        "experiments/turnguard/candidates/efficientat/.venv/bin/python",
    )
    if not root.is_dir() or any(not (root / path).is_file() for path in required):
        raise TurnGuardUnavailable("TurnGuard model bundle is incomplete on this worker.")
    return Settings(root, os.environ.get("CDM_TURNGUARD_PYTHON", sys.executable),
                    os.environ.get("CDM_TURNGUARD_SEMANTIC_PYTHON"))


def worker_environment(source: dict[str, str]) -> dict[str, str]:
    allowed = {"PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "SYSTEMROOT"}
    env = {key: value for key, value in source.items() if key.upper() in allowed}
    env.update(PYTHONDONTWRITEBYTECODE="1", PYTHONUNBUFFERED="1", HF_HUB_OFFLINE="1",
               TRANSFORMERS_OFFLINE="1", OMP_NUM_THREADS="1")
    return env


def bind_activity_factory(session: Any, activity_type: type) -> None:
    """Bind a private globals copy to one session; never patch the SDK class."""
    original = session._update_activity.__func__
    bound = FunctionType(original.__code__, {**original.__globals__, "AgentActivity": activity_type},
                         original.__name__, original.__defaults__, original.__closure__)
    bound.__kwdefaults__ = original.__kwdefaults__
    session._update_activity = MethodType(bound, session)


class ModelLane:
    """One process/request per lane, no queue; cancellation kills owned work."""
    def __init__(self, settings: Settings, kind: str):
        self.settings, self.kind = settings, kind
        self.process: Any = None
        self.busy = False
        self.closed = False
        self.sequence = 0

    async def start(self) -> None:
        if self.closed or self.process is not None:
            raise TurnGuardUnavailable("TurnGuard worker lifecycle is invalid.")
        kwargs = {"start_new_session": True} if os.name != "nt" else {}
        self.process = await asyncio.create_subprocess_exec(
            (self.settings.semantic_python or self.settings.python) if self.kind == "semantic" else self.settings.python,
            "-B", "-u", str(Path(__file__).with_name("turnguard_worker.py")),
            self.kind, str(self.settings.workspace), cwd=self.settings.workspace,
            env=worker_environment(dict(os.environ)), stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            limit=1_048_576, **kwargs,
        )
        try:
            response = json.loads(await asyncio.wait_for(self.process.stdout.readline(), 120))
            if response != {"status": "READY", "source_commit": SOURCE_COMMIT, "variant": VARIANT, "lane": self.kind}:
                raise TurnGuardUnavailable("TurnGuard worker failed its model/version checks.")
        except BaseException:
            await self.close()
            raise

    async def score(self, payload: dict[str, Any], *, timeout: float) -> dict[str, Any]:
        if self.closed or self.process is None or self.process.returncode is not None:
            await self.close()
            return {"status": "ERROR"}
        if self.busy:
            return {"status": "BUSY"}
        self.busy = True
        self.sequence += 1
        request_id = self.sequence
        try:
            data = (json.dumps({"id": request_id, **payload}, allow_nan=False) + "\n").encode()
            if len(data) > 1_048_576:
                return {"status": "ERROR"}
            async with asyncio.timeout(max(0.001, timeout)):
                self.process.stdin.write(data)
                await self.process.stdin.drain()
                reply = json.loads(await self.process.stdout.readline())
            if not isinstance(reply, dict) or reply.get("id") != request_id:
                raise ValueError("worker_reply_identity")
            if reply.get("status") == "FATAL":
                await self.close()
                return {"status": "ERROR"}
            return reply
        except asyncio.CancelledError:
            await self.close()
            raise
        except Exception:
            await self.close()
            return {"status": "ERROR"}
        finally:
            self.busy = False

    async def close(self) -> None:
        self.closed = True
        process = self.process
        self.process = None
        if process is None:
            return
        # Kill the owned group even if the parent exited: EfficientAT is a child.
        with suppress(ProcessLookupError, PermissionError):
            if os.name != "nt":
                os.killpg(process.pid, signal.SIGTERM)
            elif process.returncode is None:
                process.terminate()
        try:
            await asyncio.wait_for(process.wait(), 2)
        except TimeoutError:
            with suppress(ProcessLookupError):
                if os.name != "nt":
                    os.killpg(process.pid, signal.SIGKILL)
                else:
                    process.kill()
            await process.wait()


async def _close_startup_runtime(runtime: Any | None) -> None:
    if runtime is None:
        return
    try:
        async with asyncio.timeout(STARTUP_CLEANUP_TIMEOUT_SECONDS):
            await runtime.close()
    except Exception as error:
        # Cleanup must not turn an optional detector outage into a failed call.
        logger.warning("turnguard_startup_cleanup_failed error_type=%s", type(error).__name__)


async def prepare_turnguard(request: Any, emit: Any) -> Any | None:
    """Prepare an optional detector; unavailable startup leaves the call on VAD."""
    if request.interruption_mode != "turnguard" or not getattr(request, "allow_interrupt", True):
        return None
    runtime = None
    stage = "mode"
    try:
        if request.mode != "pipeline":
            raise TurnGuardUnavailable("TurnGuard currently requires a pipeline voice agent.")
        stage = "settings"
        from .turnguard_client import load_remote_settings
        settings = load_remote_settings(
            endpoint=(getattr(request, "turnguard_service_url", "") or None),
            token=(getattr(request, "turnguard_service_token", "") or None),
        )
        stage = "sdk"
        from .turnguard_sdk import TurnGuardRuntime, verify_sdk
        verify_sdk()
        runtime = TurnGuardRuntime(settings, emit)
        stage = "ready"
        async with asyncio.timeout(STARTUP_TIMEOUT_SECONDS):
            await runtime.start()
    except asyncio.CancelledError:
        await _close_startup_runtime(runtime)
        raise
    except Exception as error:
        await _close_startup_runtime(runtime)
        # Exception text can contain service URLs or credentials. Emit only bounded facts.
        payload = {"mode": "vad", "reason": "startup_unavailable", "stage": stage,
                   "error_type": type(error).__name__}
        logger.warning("turnguard_startup_fallback session_id=%s stage=%s error_type=%s",
                       getattr(request, "session_id", ""), stage, payload["error_type"])
        if emit is not None:
            try:
                emit("livekit_agents.turnguard_fallback", payload)
            except Exception as emit_error:
                logger.warning("turnguard_fallback_event_failed error_type=%s", type(emit_error).__name__)
        return None
    return runtime
