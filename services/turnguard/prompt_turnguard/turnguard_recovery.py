"""Genuine FINAL/EOT recovery, bound to one activity and one paused handle."""
from __future__ import annotations

import asyncio
from copy import copy
from dataclasses import dataclass
from types import MethodType

from . import turnguard_policy as policy
from . import turnguard_seam as seam


@dataclass
class Episode:
    handle: object
    pause: object
    output: object
    version: int
    epoch: int
    text_version: int
    final_text: str
    assistant_text: str
    boundary: float
    deadline: float
    decision: asyncio.Future
    eot_ready: asyncio.Event
    cancel_ready: asyncio.Event
    eot_text: str | None = None
    score: dict | None = None
    resumed: bool = False
    rule_kind: str = ""
    decision_reason: str = "recovery_not_ready"


class RecoveryController:
    def __init__(self, runtime, activity, methods):
        self.runtime, self.activity = runtime, activity
        self.final_version = self.epoch = 0
        self.episode = None
        self.tasks = set()
        final, self.native_resume, self.native_user_task, self.native_cancel = methods
        activity._turnguard_recovery = self
        activity.on_final_transcript = MethodType(final, activity)

    def invalidate(self, reason):
        self.epoch += 1
        episode = self.episode
        if episode is not None and not episode.decision.done():
            episode.decision.set_result(False)

    def observe_final(self, event):
        self.final_version += 1
        previous = self.episode
        if previous is not None and not previous.decision.done():
            previous.decision.set_result(False)
        activity = self.activity
        pause = activity._paused_speech
        handle = getattr(pause, 'handle', None)
        output = activity._session.output.audio
        receipt = self.runtime.consume_final(event)
        text, text_version = self.runtime.text_for(handle)
        if (not receipt or not event.alternatives or pause is None or not text
                or not self.runtime.active or handle is not activity._current_speech
                or handle.done() or handle.interrupted or not handle.allow_interruptions
                or output is None or not output.can_pause or not getattr(output, 'paused', True)):
            return None
        chunk = event.alternatives[0].text
        if not chunk.strip() or self.runtime.force_interrupt_text(chunk):
            return None
        existing = getattr(activity._audio_recognition, '_audio_transcript', '')
        loop = asyncio.get_running_loop()
        boundary = previous.boundary if previous and previous.pause is pause else loop.time()
        episode = Episode(handle, pause, output, self.final_version, self.epoch, text_version,
            f'{existing} {chunk}'.lstrip(), text, boundary, boundary + policy.GRACE_SECONDS,
            loop.create_future(), asyncio.Event(), asyncio.Event())
        self.episode = episode
        return episode

    def boundary_enter(self, episode):
        if episode is None:
            return
        self.activity._cancel_false_interruption_timer()
        task = asyncio.create_task(self.resolve(episode))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def resolve(self, episode):
        accepted = False
        try:
            remaining = episode.deadline - asyncio.get_running_loop().time()
            async with asyncio.timeout(max(0.001, remaining)):
                episode.rule_kind = self.runtime.contextual_backchannel_kind(
                    episode.final_text, episode.handle,
                )
                if episode.rule_kind != 'backchannel':
                    result = await self.runtime.semantic.score(
                        {'assistant_text': episode.assistant_text, 'user_text': episode.final_text},
                        timeout=max(0.001, remaining))
                    episode.score = {**result, 'final_version': episode.version, 'final_text': episode.final_text}
                    if result.get('status') != 'OK':
                        self.runtime.emit('livekit_agents.turnguard_semantic_unavailable',
                                          _semantic_unavailable_payload(result))
                await episode.eot_ready.wait()
                await self.activity._user_silence_event.wait()
                accepted = self.accepts(episode)
        except TimeoutError:
            episode.decision_reason = 'deadline_expired'
            if getattr(self.runtime.semantic, 'closed', False):
                self.runtime.fail('semantic_deadline')
        except asyncio.CancelledError:
            episode.decision_reason = 'recovery_cancelled'
        except Exception:
            episode.decision_reason = 'semantic_unavailable'
            self.runtime.fail('semantic_adapter')
        finally:
            if not episode.decision.done():
                episode.decision.set_result(accepted)

    def owns_pause(self, episode):
        activity = self.activity
        return bool(episode is not None and activity._current_speech is episode.handle
            and activity._paused_speech is episode.pause
            and activity._session.output.audio is episode.output)

    def accepts(self, episode):
        activity = self.activity
        _, text_version = self.runtime.text_for(episode.handle)
        state = {
            'activity_owned': activity._session._activity is activity,
            'session_owned': activity._session is self.runtime.session,
            'handle_owned': activity._current_speech is episode.handle,
            'pause_owned': activity._paused_speech is episode.pause,
            'output_owned': activity._session.output.audio is episode.output,
            'final_version_current': self.final_version == episode.version and text_version == episode.text_version,
            'speech_epoch_current': self.epoch == episode.epoch,
            'user_silent': activity._user_silence_event.is_set(),
            'genuine_final': True, 'final_provenance': 'native_final_callback',
            'nonempty_final': bool(episode.final_text.strip()),
            'canonical_eot_matches': episode.eot_text == episode.final_text,
            'interruptible': episode.handle.allow_interruptions,
            'done': episode.handle.done(), 'interrupted': episode.handle.interrupted,
            'can_pause': episode.output.can_pause,
            'shutting_down': not self.runtime.active or bool(activity._closed)
                or bool(activity._session._closing) or bool(activity._new_turns_blocked),
            'handoff': bool(activity._scheduling_paused),
            'boundary_at': episode.boundary, 'deadline_at': episode.deadline,
            'final_version': episode.version, 'final_text': episode.final_text,
            'contextual_backchannel': episode.rule_kind == 'backchannel'
                and self.runtime.contextual_backchannel_kind(episode.final_text, episode.handle) == 'backchannel',
        }
        decision = policy.decide(state, episode.score, now=asyncio.get_running_loop().time())
        episode.decision_reason = decision['reason']
        return decision['accept']

    async def decision(self, episode):
        if episode is None:
            return False
        try:
            return await asyncio.wait_for(asyncio.shield(episode.decision),
                max(0.001, episode.deadline - asyncio.get_running_loop().time()))
        except TimeoutError:
            return False

    async def final_cancel(self, episode, old_task):
        if old_task is not None:
            try:
                await old_task
            except Exception:
                pass
        if episode is not None:
            episode.cancel_ready.set()
        if await self.decision(episode) and self.accepts(episode):
            return
        if episode is not None:
            self.runtime.emit('livekit_agents.turnguard_recovery_declined', {
                'reason': episode.decision_reason,
                'decision_source': 'contextual_rule' if episode.rule_kind else 'semantic_model',
                'text': f'Paused speech recovery declined: {episode.decision_reason}.',
            })
        await self.fallback(episode)

    async def fallback(self, episode, old_task=None):
        if episode is None:
            return await seam.ORIGINAL_CANCEL(self.activity, old_task)
        return await self.native_cancel(self.activity, old_task, _turnguard_episode=episode)

    def capture_user_turn(self, old_task, info):
        episode = self.episode
        if (episode is None or episode.eot_text is not None or episode.final_text != info.new_transcript
                or episode.version != self.final_version or episode.epoch != self.epoch):
            return self.native_user_task(self.activity, old_task, info)
        episode.eot_text = info.new_transcript
        episode.eot_ready.set()
        return self.user_turn(episode, old_task, info)

    async def user_turn(self, episode, old_task, info):
        # The native skip branch still retains the user message in chat history.
        selected = copy(info)
        accepted = await self.decision(episode)
        if accepted and not info.skip_reply:
            try:
                await asyncio.wait_for(episode.cancel_ready.wait(),
                    max(0.001, episode.deadline - asyncio.get_running_loop().time()))
                selected.skip_reply = self.accepts(episode)
            except TimeoutError:
                accepted = False
        # Only our own proposed skip may be revoked; AMD/other SDK skips are untouched.
        selected._turnguard_skip = accepted and not info.skip_reply and selected.skip_reply
        await self.native_user_task(self.activity, old_task, selected, _turnguard_episode=episode)

    def validate_skip(self, episode, info):
        if not getattr(info, '_turnguard_skip', False):
            return
        # This runs AFTER the native task's awaits, directly before its skip branch.
        if episode.resumed or not self.accepts(episode):
            info.skip_reply = False
            return
        self.activity._cancel_false_interruption_timer()
        self.native_resume(self.activity, policy.GRACE_SECONDS)
        episode.resumed = True
        self.runtime.emit('livekit_agents.turnguard_recovery', {
            'resumed': True, 'reason': episode.decision_reason,
            'decision_source': 'contextual_rule' if episode.rule_kind else 'semantic_model',
            'text': f'Paused speech resumed: {episode.decision_reason}.',
        })

    def protect_foreign(self, episode, handle, info):
        return bool(episode and (handle is not episode.handle
            or self.activity._session.output.audio is not episode.output
            or (self.activity._paused_speech is not None and self.activity._paused_speech is not episode.pause)))

    async def close(self):
        self.invalidate('shutdown')
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*list(self.tasks), return_exceptions=True)


def _semantic_unavailable_payload(result):
    payload = {}
    if isinstance(result, dict):
        for key in ('status', 'reason', 'http_status', 'overloads'):
            value = result.get(key)
            if isinstance(value, (str, int, float, bool)):
                payload[key] = value
    return payload or {'status': 'UNKNOWN'}
