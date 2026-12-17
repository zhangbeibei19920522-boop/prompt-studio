"""Lazy, source-pinned SDK 1.6.8 integration for an explicitly selected session."""
from __future__ import annotations

import asyncio
from collections import deque
import hashlib
from importlib import metadata
from pathlib import Path
from weakref import WeakKeyDictionary
from uuid import uuid4

from livekit.agents import stt
from livekit.agents.voice.agent_activity import AgentActivity
from livekit.agents.voice import agent_activity, agent_session, audio_recognition
from livekit.agents.inference import interruption

from .turnguard import TurnGuardUnavailable, bind_activity_factory
from .turnguard_client import RemoteLane
from .turnguard_detector import LocalDetector
from .turnguard_recovery import RecoveryController
from .turnguard_seam import load_source_pinned_methods

FINGERPRINTS = {
    agent_activity: 'ffedec155613bfd830d09432fe549f37f23003d6e6d26b1e9a8ee04146c685ef',
    audio_recognition: '3e08a1696e24dd5158d909c22b990ffc659dfe33a254598a5809ba08ec859e11',
    agent_session: '35fd56c182d44e522601310a5361d3ca52c9e366ae5692e45a81b04e6aa5fc8f',
    interruption: 'dd4b75baaa2305c0dad86037b3a6bf2540a0c48a0b6408d7439f9e390a7f34f3',
}


def verify_sdk():
    if metadata.version('livekit-agents') != '1.6.8':
        raise TurnGuardUnavailable('TurnGuard requires the verified voice SDK 1.6.8 adapter.')
    for module, expected in FINGERPRINTS.items():
        if hashlib.sha256(Path(module.__file__).read_bytes()).hexdigest() != expected:
            raise TurnGuardUnavailable('TurnGuard voice SDK source verification failed.')


class TurnGuardRuntime:
    def __init__(self, settings, emit):
        session_id = uuid4().hex
        self.acoustic = RemoteLane(settings, 'acoustic', session_id=session_id)
        self.semantic = RemoteLane(settings, 'semantic', session_id=session_id)
        self.emit = emit
        self.session = None
        self.active = False
        self.closed = False
        self.failure_cleanup = None
        self.force_interrupt_text = lambda text: False
        self.contextual_backchannel_kind = lambda text, handle: ""
        self.controllers = []
        self.detectors = []
        self.finals = deque(maxlen=64)
        self.texts = WeakKeyDictionary()
        self.methods = load_source_pinned_methods()

    async def start(self):
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(self.acoustic.start())
            tasks.create_task(self.semantic.start())
        self.active = True

    def attach(self, session, *, flow_interruption_capability=False):
        if self.session is not None:
            raise TurnGuardUnavailable('TurnGuard is already attached to a session.')
        self.session = session
        runtime = self

        class TurnGuardActivity(AgentActivity):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, **kwargs)
                controller = RecoveryController(runtime, self, runtime.methods)
                runtime.controllers.append(controller)
                if self._interruption_detector is not None:
                    self._interruption_detector.on('overlapping_speech', self._on_overlap_speech_ended)

            def _resolve_interruption_detection(self):
                # Flow can reuse an activity while changing node policy. Keep
                # its detector ready; SpeechHandle.allow_interruptions still
                # protects non-interruptible greetings and fixed handoffs.
                if not runtime.active or not (self.allow_interruptions or flow_interruption_capability):
                    return None
                capabilities = getattr(self.stt, 'capabilities', None)
                if (not getattr(capabilities, 'streaming', False)
                        or not getattr(capabilities, 'aligned_transcript', False)
                        or self.vad is None or self._turn_detection in ('manual', 'realtime_llm')):
                    raise TurnGuardUnavailable('TurnGuard requires streaming aligned STT, VAD and automatic turns.')
                detector = LocalDetector(runtime)
                runtime.detectors.append(detector)
                return detector

            def on_interim_transcript(self, ev, *, speaking):
                self._turnguard_recovery.invalidate('interim')
                return super().on_interim_transcript(ev, speaking=speaking)

            def on_start_of_speech(self, ev, speech_start_time):
                self._turnguard_recovery.invalidate('new_speech')
                return super().on_start_of_speech(ev, speech_start_time)

            def _user_turn_completed_task(self, old_task, info):
                return self._turnguard_recovery.capture_user_turn(old_task, info)

        bind_activity_factory(session, TurnGuardActivity)

    def validate_started(self):
        output = self.session.output.audio
        activity = self.session._activity
        if (not self.active or output is None or not output.can_pause
                or activity is None or not activity._pause_enabled()):
            raise TurnGuardUnavailable('TurnGuard requires a pausable audio output and false interruption recovery.')
        self.emit('livekit_agents.turnguard_ready', {'variant': 'native_hybrid_nv3s_final_recovery_v01', 'sdk_version': '1.6.8'})

    async def observe_stt(self, events):
        async for event in events:
            if self.active and event.type == stt.SpeechEventType.FINAL_TRANSCRIPT:
                self.finals.append(event)
                if event.alternatives and self.force_interrupt_text(event.alternatives[0].text):
                    self.invalidate('explicit_control')
                    await self.override_control(event)
            yield event

    async def override_control(self, event):
        """A late explicit FINAL supersedes even a negative verdict after VAD EOS."""
        import time
        activity = self.session._activity
        handle = activity._current_speech if activity is not None else None
        recognition = activity._audio_recognition if activity is not None else None
        if (recognition is None or handle is None or not handle.allow_interruptions
                or activity._closed or activity._scheduling_paused):
            return
        detector = activity._interruption_detector
        if isinstance(detector, LocalDetector):
            for stream in detector.streams:
                stream.generation += 1
                stream.overlap = None
                stream.previous_positive = None
                # Supersede queued negative verdicts as well as in-flight acoustic jobs.
                while not stream.queue.empty():
                    queued = stream.queue.get_nowait()
                    if queued is None:
                        stream.queue.put_nowait(None)
                        break
        now = time.time()
        started = getattr(recognition, '_agent_speech_started_at', None) or now
        offset = getattr(recognition, '_input_started_at', None)
        if isinstance(offset, (int, float)) and event.alternatives[0].start_time > 0:
            started = min(started, offset + event.alternatives[0].start_time)
        await recognition._on_overlap_speech_event(interruption.OverlappingSpeechEvent(
            created_at=now, detected_at=now, is_interruption=True, agent_ended=False,
            overlap_started_at=started, num_requests=0, probability=1.0))
        self.emit('livekit_agents.turnguard_control_override', {'source': 'configured_voice_control'})

    def consume_final(self, event):
        for index, candidate in enumerate(self.finals):
            if candidate is event:
                del self.finals[index]
                return True
        return False

    def remember_text(self, handle, chunk):
        if handle is None or not chunk or not self.active:
            return
        text, version = self.texts.get(handle, ('', 0))
        # Oversized input abstains from recovery rather than silently truncating context.
        self.texts[handle] = (text + chunk if text is not None and len(text) + len(chunk) <= 16000 else None, version + 1)

    def text_for(self, handle):
        text, version = self.texts.get(handle, ('', 0)) if handle is not None else ('', 0)
        return text or '', version

    def invalidate(self, reason):
        for controller in self.controllers:
            controller.invalidate(reason)

    def fail(self, reason):
        if not self.active:
            return
        self.active = False
        self.invalidate(reason)
        # The SDK releases held transcripts and restores VAD for this session only.
        for controller in self.controllers:
            controller.activity._fallback_to_vad_interruption()
        self.emit('livekit_agents.turnguard_fallback', {'mode': 'vad', 'reason': reason})
        self.failure_cleanup = asyncio.create_task(self.close_workers())

    async def close_workers(self):
        await asyncio.gather(self.acoustic.close(), self.semantic.close())

    async def close(self):
        if self.closed:
            return
        self.closed = True
        self.active = False
        self.invalidate('shutdown')
        await asyncio.gather(*(controller.close() for controller in self.controllers))
        if self.failure_cleanup is not None:
            await self.failure_cleanup
        await self.close_workers()
        await asyncio.gather(*(detector.aclose() for detector in self.detectors))
        self.finals.clear()
        self.texts.clear()
