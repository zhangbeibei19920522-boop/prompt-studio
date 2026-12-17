"""Finish an accepted pipeline user turn's takeover of older queued replies."""

from __future__ import annotations

import ast
import asyncio
from contextvars import ContextVar
from functools import lru_cache
import hashlib
from pathlib import Path
from typing import Any

_PRIOR_QUEUED_REPLIES: ContextVar[tuple[Any, ...]] = ContextVar(
    "prior_queued_replies", default=(),
)


async def cancel_superseded_replies(activity: Any) -> None:
    # A callback from an older user task must never cancel its successor.
    if activity._user_turn_completed_atask is not asyncio.current_task():
        return

    # Capture at EOT, not after native awaits: the scheduler may have promoted
    # an old queued reply by now. Conversely a newly created/foreign current
    # speech must retain the native SDK and TurnGuard ownership protections.
    handles = dict.fromkeys(_PRIOR_QUEUED_REPLIES.get())
    interrupted = []
    for handle in handles:
        if handle is None or handle.done() or handle.interrupted or not handle.allow_interruptions:
            continue
        # Fixed say() messages and fillers have separate interruption policies.
        if not any(task.get_name() == "AgentActivity.pipeline_reply" for task in handle._tasks):
            continue
        handle.interrupt()
        interrupted.append(handle)

    if interrupted:
        emit = getattr(activity._session, "_cdm_turn_takeover_event", None)
        if emit is not None:
            emit("livekit_agents.queued_replies_superseded", {
                "speech_ids": [handle.id for handle in interrupted],
                "reason": "accepted_user_turn",
            })
        # Let native cancellation settle spoken history and completed tool
        # results before the new turn copies its authoritative chat context.
        await asyncio.gather(*(handle.wait_for_playout() for handle in interrupted))


def add_queue_takeover(user_task: ast.AsyncFunctionDef) -> None:
    boundaries = [node for node in user_task.body if isinstance(node, ast.Assign)
                  and any(isinstance(target, ast.Name) and target.id == "temp_mutable_chat_ctx"
                          for target in node.targets)]
    if len(boundaries) != 1:
        raise ValueError("SDK_user_turn_context_boundary_changed")
    user_task.body.insert(user_task.body.index(boundaries[0]), ast.parse(
        "await _cdm_cancel_superseded_replies(self)"
    ).body[0])


@lru_cache(maxsize=1)
def _native_user_turn_task():
    from .turnguard_seam import ACTIVITY_SHA256, ORIGINAL_FINAL

    path = Path(ORIGINAL_FINAL.__code__.co_filename)
    source = path.read_bytes()
    if path.is_symlink() or hashlib.sha256(source).hexdigest() != ACTIVITY_SHA256:
        raise ValueError("SDK_activity_source_changed")
    tree = ast.parse(source)
    activity = next(node for node in tree.body
                    if isinstance(node, ast.ClassDef) and node.name == "AgentActivity")
    user_task = next(node for node in activity.body if isinstance(node, ast.AsyncFunctionDef)
                     and node.name == "_user_turn_completed_task")
    add_queue_takeover(user_task)
    module = ast.fix_missing_locations(ast.Module(body=[user_task], type_ignores=[]))
    namespace = {**ORIGINAL_FINAL.__globals__,
                 "_cdm_cancel_superseded_replies": cancel_superseded_replies}
    exec(compile(module, str(path), "exec"), namespace)
    return namespace["_user_turn_completed_task"]


def attach_user_turn_takeover(session: Any, *, enqueue_event: Any = None) -> None:
    """Compose a private activity factory with the phrase and TurnGuard adapters."""
    if getattr(session, "_cdm_turn_takeover_installed", False):
        return
    from .turnguard import bind_activity_factory

    native_task = _native_user_turn_task()
    base = session._update_activity.__func__.__globals__["AgentActivity"]

    class TurnTakeoverActivity(base):
        def _user_turn_completed_task(self, old_task, info):
            prior = tuple(entry[2] for entry in self._speech_q)

            async def complete_turn():
                token = _PRIOR_QUEUED_REPLIES.set(prior)
                try:
                    if getattr(self, "_turnguard_recovery", None) is not None:
                        await super(TurnTakeoverActivity, self)._user_turn_completed_task(old_task, info)
                    else:
                        await native_task(self, old_task, info)
                finally:
                    _PRIOR_QUEUED_REPLIES.reset(token)

            return complete_turn()

    bind_activity_factory(session, TurnTakeoverActivity)
    session._cdm_turn_takeover_event = enqueue_event
    session._cdm_turn_takeover_installed = True
