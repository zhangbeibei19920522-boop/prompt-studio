"""SDK contract and lifecycle tests with synthetic verdicts, never model scores."""
import asyncio
import base64
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from prompt_turnguard.turnguard import Settings
from prompt_turnguard.turnguard_client import RemoteSettings


def sdk():
    from prompt_turnguard import turnguard_sdk
    turnguard_sdk.verify_sdk()
    return turnguard_sdk


def runtime():
    result = sdk().TurnGuardRuntime(RemoteSettings('http://unused.invalid', 'test'), lambda *args: None)
    result.active = True
    return result


def test_pinned_methods_load_without_changing_sdk_classes():
    module = sdk()
    original = module.AgentActivity.on_final_transcript
    first, second = runtime(), runtime()
    assert first.methods[0] is not second.methods[0]
    assert module.AgentActivity.on_final_transcript is original


def test_actual_session_factories_are_isolated_and_do_not_construct_cloud(monkeypatch):
    from livekit.agents import Agent, AgentSession
    from livekit.agents.inference import interruption
    async def scenario():
        module = sdk()
        def forbidden(*args, **kwargs):
            pytest.fail('Cloud detector constructor called')
        monkeypatch.setattr(interruption.AdaptiveInterruptionDetector, '__init__', forbidden)
        caps = NS(streaming=True, aligned_transcript=True)
        first = AgentSession(stt=NS(capabilities=caps), vad=NS(), turn_detection='vad')
        second = AgentSession(stt=NS(capabilities=caps), vad=NS(), turn_detection='vad')
        original_factory = second._update_activity.__func__
        tg = runtime()
        tg.attach(first)
        factory = first._update_activity.__func__.__globals__['AgentActivity']
        activity = factory(Agent(instructions='Test'), first)
        assert activity._interruption_detector.__class__.__name__ == 'LocalDetector'
        assert second._update_activity.__func__ is original_factory
        assert original_factory.__globals__['AgentActivity'] is module.AgentActivity
        await tg.close()
    asyncio.run(scenario())


class Lane:
    def __init__(self, *, nonverbal=False, blocked=False, status='OK'):
        self.release = asyncio.Event()
        if not blocked:
            self.release.set()
        self.calls = []
        self.nonverbal, self.status = nonverbal, status
    async def score(self, payload, *, timeout):
        self.calls.append(payload)
        await self.release.wait()
        return {'status': self.status, 'probability': .9, 'nonverbal': self.nonverbal,
                'top_action': 'continue_speaking', 'unique_top': True,
                'probabilities': {'continue_speaking': .95}}
    async def close(self):
        self.release.set()


def frame(*, sample_rate=16000, num_channels=1, samples_per_channel=1600):
    from livekit import rtc
    return rtc.AudioFrame(
        b'\0' * samples_per_channel * num_channels * 2,
        sample_rate=sample_rate,
        num_channels=num_channels,
        samples_per_channel=samples_per_channel,
    )


def open_stream(lane):
    from prompt_turnguard.turnguard_detector import LocalDetector
    from livekit.agents.inference import interruption as it
    owner = NS(active=True, acoustic=lane, failures=[])
    owner.fail = owner.failures.append
    stream = LocalDetector(owner).stream()
    stream.push_frame(it._AgentSpeechStartedSentinel())
    stream.push_frame(it._OverlapSpeechStartedSentinel(.5, 100.0))
    return stream, owner


@pytest.mark.parametrize('nonverbal', [False, True])
def test_two_adjacent_windows_and_nonverbal_veto(nonverbal):
    async def scenario():
        lane = Lane(nonverbal=nonverbal)
        stream, owner = open_stream(lane)
        stream.push_frame(frame())
        await stream.pending
        assert stream.queue.empty()
        stream.push_frame(frame())
        await stream.pending
        assert stream.queue.empty() is nonverbal
        if not nonverbal:
            assert stream.queue.get_nowait().is_interruption
        assert not owner.failures
        await stream.aclose()
    asyncio.run(scenario())


@pytest.mark.parametrize('num_channels', [1, 2])
def test_common_livekit_48k_pcm_formats_are_resampled_without_fallback(num_channels):
    async def scenario():
        lane = Lane()
        stream, owner = open_stream(lane)
        for _ in range(5):
            stream.push_frame(
                frame(
                    sample_rate=48000,
                    num_channels=num_channels,
                    samples_per_channel=960,
                )
            )
        await stream.pending
        assert not owner.failures
        assert len(lane.calls) == 1
        assert len(base64.b64decode(lane.calls[0]['pcm16'])) == 3200
        await stream.aclose()
    asyncio.run(scenario())


def test_dropped_window_breaks_streak_and_old_generation_cannot_publish():
    from livekit.agents.inference import interruption as it
    async def scenario():
        lane = Lane(blocked=True)
        stream, owner = open_stream(lane)
        stream.push_frame(frame())
        await asyncio.sleep(0)
        stream.push_frame(frame())
        lane.release.set()
        await stream.pending
        stream.push_frame(frame())
        await stream.pending
        assert stream.queue.empty()  # no pair across the dropped 200 ms window
        lane.release.clear()
        stream.push_frame(frame())
        await asyncio.sleep(0)
        stream.push_frame(it._AgentSpeechEndedSentinel())
        lane.release.set()
        await stream.pending
        assert stream.queue.empty()
        assert not owner.failures
        await stream.aclose()
    asyncio.run(scenario())


class Handle:
    allow_interruptions = True
    interrupted = False
    _agent_turn_context = None
    _generations = []
    def done(self):
        return False
    def interrupt(self):
        self.interrupted = True


def setup_recovery():
    from prompt_turnguard.turnguard_recovery import RecoveryController
    from livekit.agents import stt
    tg = runtime()
    tg.semantic = Lane()
    handle = Handle()
    tg.remember_text(handle, 'Let me explain the available appointment times.')
    output = NS(can_pause=True, paused=True, resumes=0)
    def resume():
        output.resumes += 1
        output.paused = False
    output.resume = resume
    session = NS(output=NS(audio=output), _closing=False,
        options=NS(interruption={'resume_false_interruption': True}),
        _update_agent_state=lambda *args, **kwargs: None, emit=lambda *args: None)
    silence = asyncio.Event(); silence.set()
    pause = NS(handle=handle, agent_state='speaking')
    activity = NS(_session=session, _current_speech=handle, _paused_speech=pause,
        _audio_recognition=None, _user_silence_event=silence, _closed=False,
        _new_turns_blocked=False, _scheduling_paused=False,
        interruption_enabled=False, _cancel_false_interruption_timer=lambda: None)
    session._activity = activity
    tg.session = session
    controller = RecoveryController(tg, activity, tg.methods)
    tg.controllers.append(controller)
    event = stt.SpeechEvent(type=stt.SpeechEventType.FINAL_TRANSCRIPT,
        alternatives=[stt.SpeechData(language='en', text='Okay, I understand.')])
    tg.finals.append(event)
    return tg, controller, activity, event, output


def test_genuine_final_required_and_deadline_does_not_extend():
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        episode = controller.observe_final(event)
        assert episode is not None
        assert controller.observe_final(event) is None  # same event cannot authenticate twice
        tg.finals.append(event)
        revised = controller.observe_final(event)
        assert revised.deadline == episode.deadline
        await tg.close()
    asyncio.run(scenario())


@pytest.mark.parametrize('change', ['none', 'speech', 'output', 'text', 'stop', 'closed', 'mismatch', 'late'])
@pytest.mark.parametrize('rule', [False, True])
def test_recovery_revalidates_at_native_skip_boundary(change, rule):
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        if rule:
            tg.contextual_backchannel_kind = lambda text, handle: 'backchannel'
        episode = controller.observe_final(event)
        episode.eot_text = episode.final_text
        episode.eot_ready.set()
        controller.boundary_enter(episode)
        await asyncio.gather(*controller.tasks)
        assert episode.decision.result()
        if change == 'speech': controller.invalidate('speech')
        if change == 'output': activity._session.output.audio = NS(can_pause=True)
        if change == 'text': tg.remember_text(episode.handle, ' The next detail.')
        if change == 'stop': episode.handle.interrupted = True
        if change == 'closed': tg.active = False
        if change == 'mismatch': episode.eot_text = 'Yes, change my address.'
        if change == 'late': episode.boundary -= 1; episode.deadline -= 1
        info = NS(skip_reply=True, _turnguard_skip=True)
        controller.validate_skip(episode, info)
        assert info.skip_reply is (change == 'none')
        assert output.resumes == (1 if change == 'none' else 0)
        controller.validate_skip(episode, info)
        assert output.resumes <= 1
        await tg.close()
    asyncio.run(scenario())


def test_contextual_okay_resumes_original_audio_without_semantic_or_main_llm():
    from livekit.agents.voice.audio_recognition import _EndOfTurnInfo, _EndOfTurnMetrics

    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        event.alternatives[0].text = 'Okay.'
        handle = activity._current_speech
        handle.id = 'instruction-speech'
        # Contextual acknowledgement classification is provided by the host agent.
        tg.contextual_backchannel_kind = lambda text, speech: (
            'backchannel' if speech is handle and text == 'Okay.' else ''
        )
        tg.semantic = Lane(blocked=True)
        history = []
        activity._agent = NS(_chat_ctx=NS(items=history))
        activity._session._conversation_item_added = lambda message: None
        activity._interrupt_background_speeches = lambda force: []
        activity._init_metrics_from_end_of_turn = lambda info: {}
        activity.llm = None
        episode = controller.observe_final(event)
        controller.boundary_enter(episode)
        cancel = asyncio.create_task(controller.final_cancel(episode, None))
        info = _EndOfTurnInfo(skip_reply=False, new_transcript='Okay.',
            transcript_confidence=1.0, metrics=_EndOfTurnMetrics(None, None, None, None))
        await controller.capture_user_turn(None, info)
        await cancel
        assert tg.semantic.calls == []
        assert episode.decision_reason == 'contextual_backchannel'
        assert not handle.interrupted
        assert activity._current_speech is handle
        assert output.resumes == 1
        assert [item.text_content for item in history] == ['Okay.']
        await tg.close()
    asyncio.run(scenario())


def test_semantic_timeout_uses_native_cancel_and_releases_own_pause():
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        tg.semantic = Lane(blocked=True)
        episode = controller.observe_final(event)
        episode.boundary -= .74; episode.deadline -= .74
        controller.boundary_enter(episode)
        await controller.final_cancel(episode, None)
        assert episode.handle.interrupted
        assert activity._paused_speech is None
        assert output.resumes == 1  # release the output, never revive the handle
        await tg.close()
    asyncio.run(scenario())


def test_native_cancel_does_not_clear_a_replacement_pause_after_await():
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        episode = controller.observe_final(event)
        gate = asyncio.get_running_loop().create_future()
        task = asyncio.create_task(controller.fallback(episode, gate))
        await asyncio.sleep(0)
        replacement = NS(handle=Handle())
        activity._paused_speech = replacement
        activity._current_speech = replacement.handle
        gate.set_result(None)
        await task
        assert activity._paused_speech is replacement
        assert not replacement.handle.interrupted
        assert output.resumes == 0
        await tg.close()
    asyncio.run(scenario())


def test_native_user_task_keeps_acknowledgement_and_resumes_same_handle():
    from livekit.agents.voice.audio_recognition import _EndOfTurnInfo, _EndOfTurnMetrics
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        history = []
        activity._agent = NS(_chat_ctx=NS(items=history))
        activity._session._conversation_item_added = lambda message: None
        activity._interrupt_background_speeches = lambda force: []
        activity._init_metrics_from_end_of_turn = lambda info: {}
        activity.llm = None
        episode = controller.observe_final(event)
        controller.boundary_enter(episode)
        cancel = asyncio.create_task(controller.final_cancel(episode, None))
        info = _EndOfTurnInfo(skip_reply=False, new_transcript=episode.final_text,
            transcript_confidence=1.0, metrics=_EndOfTurnMetrics(None, None, None, None))
        await controller.capture_user_turn(None, info)
        await cancel
        assert [item.text_content for item in history] == [episode.final_text]
        assert not episode.handle.interrupted
        assert activity._current_speech is episode.handle
        assert output.resumes == 1
        await tg.close()
    asyncio.run(scenario())


def test_model_lane_real_child_timeout_and_secret_isolation(tmp_path, monkeypatch):
    import sys
    from prompt_turnguard.turnguard import ModelLane, SOURCE_COMMIT, VARIANT
    script = tmp_path / 'worker.py'
    script.write_text('''import json, os, sys, time
print(json.dumps({'status':'READY','source_commit':sys.argv[1],'variant':sys.argv[2],'lane':'acoustic'}),flush=True)
for line in sys.stdin:
    value=json.loads(line)
    if value.get('slow'): time.sleep(10)
    print(json.dumps({'id':value['id'],'status':'OK','secret_present':'OPENAI_API_KEY' in os.environ}),flush=True)
''', encoding='utf-8')
    original = asyncio.create_subprocess_exec
    async def spawn(*args, **kwargs):
        return await original(sys.executable, '-u', str(script), SOURCE_COMMIT, VARIANT, **kwargs)
    monkeypatch.setenv('OPENAI_API_KEY', 'should-never-reach-worker')
    monkeypatch.setattr(asyncio, 'create_subprocess_exec', spawn)
    async def scenario():
        lane = ModelLane(Settings(tmp_path, sys.executable), 'acoustic')
        await lane.start()
        process = lane.process
        result = await lane.score({}, timeout=2)
        assert result['secret_present'] is False
        result = await lane.score({'slow':True}, timeout=.02)
        assert result['status'] == 'ERROR'
        assert process.returncode is not None
        await lane.close()
    asyncio.run(scenario())


@pytest.mark.parametrize('failure', ['FATAL', 'EXIT'])
def test_model_lane_closes_after_fatal_reply_or_idle_exit(tmp_path, monkeypatch, failure):
    import sys
    from prompt_turnguard.turnguard import ModelLane, SOURCE_COMMIT, VARIANT
    script = tmp_path / 'fatal_worker.py'
    script.write_text('''import json, sys
print(json.dumps({'status':'READY','source_commit':sys.argv[1],'variant':sys.argv[2],'lane':'acoustic'}),flush=True)
if sys.argv[3] == 'EXIT': sys.exit(1)
value=json.loads(sys.stdin.readline())
print(json.dumps({'id':value['id'],'status':'FATAL'}),flush=True)
''', encoding='utf-8')
    original = asyncio.create_subprocess_exec
    async def spawn(*args, **kwargs):
        return await original(sys.executable, '-u', str(script), SOURCE_COMMIT, VARIANT, failure, **kwargs)
    monkeypatch.setattr(asyncio, 'create_subprocess_exec', spawn)
    async def check():
        lane = ModelLane(Settings(tmp_path, sys.executable), 'acoustic')
        await lane.start()
        process = lane.process
        if failure == 'EXIT': await asyncio.wait_for(process.wait(), 2)
        assert (await lane.score({}, timeout=2))['status'] == 'ERROR'
        assert lane.closed and lane.process is None
        assert process.returncode is not None
    asyncio.run(check())


def test_explicit_control_is_never_a_recovery_candidate():
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        tg.force_interrupt_text = lambda text: True
        assert controller.observe_final(event) is None
        assert output.resumes == 0
        await tg.close()
    asyncio.run(scenario())


def test_oversized_assistant_context_cannot_turn_into_a_truncated_recovery_prompt():
    async def scenario():
        tg = runtime()
        handle = Handle()
        tg.remember_text(handle, 'x' * 16001)
        tg.remember_text(handle, 'tail')
        assert tg.text_for(handle)[0] == ''
        await tg.close()
    asyncio.run(scenario())


def test_late_explicit_final_supersedes_negative_eos_before_stt_gating():
    from livekit.agents.voice.audio_recognition import AudioRecognition
    from livekit.agents.inference import interruption as it
    from livekit.agents import stt
    from prompt_turnguard.turnguard_detector import LocalDetector
    async def scenario():
        tg = runtime()
        detector = LocalDetector(tg)
        stream = detector.stream()
        stream.push_frame(it._AgentSpeechStartedSentinel())
        stream.push_frame(it._OverlapSpeechStartedSentinel(.1, 100.0))
        stream.push_frame(it._OverlapSpeechEndedSentinel(100.1))
        assert stream.overlap is None
        assert not stream.queue.empty()
        recognition = object.__new__(AudioRecognition)
        recognition._interruption_enabled = True
        recognition._agent_speaking = True
        recognition._agent_speech_started_at = 99.0
        recognition._stt_pipeline = NS(input_started_at=90.0)
        recognition._backchannel_boundary_timer = None
        recognition._overlap_in_current_turn = True
        recognition._turn_backchannel_over_agent = True
        delivered = []
        def interrupt(event):
            delivered.append(event)
            recognition._agent_speaking = False
            recognition._ignore_user_transcript_until = event.overlap_started_at
        recognition._hooks = NS(on_interruption=interrupt)
        tg.session = NS(_activity=NS(_current_speech=Handle(), _audio_recognition=recognition,
            _interruption_detector=detector, _closed=False, _scheduling_paused=False))
        event = stt.SpeechEvent(type=stt.SpeechEventType.FINAL_TRANSCRIPT,
            alternatives=[stt.SpeechData(language='en', text='stop', start_time=10.0, end_time=10.1)])
        assert recognition._should_hold_stt_event(event)
        await tg.override_control(event)
        assert len(delivered) == 1
        assert not recognition._should_hold_stt_event(event)
        assert not recognition._turn_backchannel_over_agent
        assert stream.queue.empty()
        await stream.aclose()
        await tg.close()
    asyncio.run(scenario())


def test_semantic_error_is_reported_without_disabling_turnguard():
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        tg.semantic = Lane(status='ERROR')
        failures = []
        telemetry = []
        tg.fail = failures.append
        tg.emit = lambda event, payload: telemetry.append((event, payload))
        episode = controller.observe_final(event)
        episode.eot_text = episode.final_text
        episode.eot_ready.set()
        controller.boundary_enter(episode)
        await asyncio.gather(*controller.tasks)
        assert episode.decision.result() is False
        assert failures == []
        assert telemetry == [('livekit_agents.turnguard_semantic_unavailable', {'status': 'ERROR'})]
        assert tg.active is True
        await tg.close()
    asyncio.run(scenario())

def test_semantic_deadline_that_closes_lane_immediately_reports_vad_fallback():
    async def scenario():
        tg, controller, activity, event, output = setup_recovery()
        class ClosingLane(Lane):
            closed = False
            async def score(self, *args, **kwargs):
                try:
                    await asyncio.Future()
                except asyncio.CancelledError:
                    self.closed = True
                    raise
        tg.semantic = ClosingLane()
        reasons = []
        tg.fail = reasons.append
        episode = controller.observe_final(event)
        episode.boundary -= .74; episode.deadline -= .74
        controller.boundary_enter(episode)
        await asyncio.gather(*controller.tasks)
        assert reasons == ['semantic_deadline']
        assert episode.decision.result() is False
        await tg.close()
    asyncio.run(scenario())
