"""PCM adapter for the pinned LiteGuard + NV3S experiment (no Cloud client)."""
from __future__ import annotations

import asyncio
import audioop
import base64
import math
import time

from livekit import rtc
from livekit.agents.inference import interruption as sdk

RATE, CADENCE, BUFFER, THRESHOLD = 16000, 1600, 48000, 0.33895206451416016


class LocalDetector(rtc.EventEmitter):
    def __init__(self, runtime):
        super().__init__()
        self.runtime = runtime
        self.streams = []

    label = "turnguard.nv3s"
    sample_rate = RATE

    def stream(self, **kwargs):
        stream = LocalStream(self)
        self.streams.append(stream)
        return stream

    async def aclose(self):
        await asyncio.gather(*(stream.aclose() for stream in self.streams))


class LocalStream:
    def __init__(self, detector):
        self.detector = detector
        self.queue = asyncio.Queue()
        self.pending = None
        self.closed = False
        self.cursor = self.generation = self.overlaps = 0
        self.buffer = b""
        self.resample_state = None
        self.resample_format = None
        self.agent_active = False
        self.overlap = None
        self.next_boundary = 0
        self.previous_positive = None
        self.latest_drop = -1

    def __aiter__(self):
        return self

    async def __anext__(self):
        event = await self.queue.get()
        if event is None:
            self.queue.put_nowait(None)
            raise StopAsyncIteration
        return event

    def push_frame(self, frame):
        if self.closed or not self.detector.runtime.active:
            return
        if isinstance(frame, rtc.AudioFrame):
            pcm = self._frame_pcm16_mono(frame)
            if pcm is None:
                return
            self.cursor += len(pcm) // 2
            if not self.agent_active:
                return
            self.buffer = (self.buffer + pcm)[-BUFFER * 2:]
            if not self.overlap or self.overlap["positive"]:
                return
            while self.next_boundary <= self.cursor:
                end = self.next_boundary
                self.next_boundary += CADENCE
                if self.pending is not None and not self.pending.done():
                    self.previous_positive = None
                    self.latest_drop = end
                    continue
                start = max(self.cursor - len(self.buffer) // 2, end - BUFFER)
                start = ((start + 15) // 16) * 16
                offset = self.cursor - len(self.buffer) // 2
                window = self.buffer[(start - offset) * 2:(end - offset) * 2]
                if not window:
                    self.previous_positive = None
                    continue
                self.overlap["requests"] += 1
                self.pending = asyncio.create_task(self._score(window, end, self.generation))
        elif isinstance(frame, (sdk._AgentSpeechStartedSentinel, sdk._AgentSpeechEndedSentinel)):
            self.generation += 1
            self.agent_active = isinstance(frame, sdk._AgentSpeechStartedSentinel)
            self.buffer = b""
            self.overlap = None
            self.overlaps = 0
            self.previous_positive = None
        elif isinstance(frame, sdk._OverlapSpeechStartedSentinel):
            if not self.agent_active:
                return
            self.generation += 1
            self.overlaps += 1
            self.previous_positive = None
            self.overlap = {"started": frame._started_at, "positive": False, "requests": 0}
            if self.overlaps == 1:
                self.buffer = self.buffer[-(RATE + int(frame._speech_duration * RATE)) * 2:]
            self.next_boundary = (self.cursor // CADENCE + 1) * CADENCE
        elif isinstance(frame, sdk._OverlapSpeechEndedSentinel):
            if self.overlap and not self.overlap["positive"]:
                self._publish(False, 0.0, frame._ended_at, frame._agent_ended)
            self.overlap = None
            self.generation += 1
            self.previous_positive = None
        elif not isinstance(frame, sdk._FlushSentinel):
            self.detector.runtime.fail("unsupported_sdk_frame")

    async def _score(self, window, end, generation):
        try:
            result = await self.detector.runtime.acoustic.score(
                {"pcm16": base64.b64encode(window).decode("ascii"),
                 "end_ms": end // 16, "overlap": generation}, timeout=1.0)
            if result.get("status") == "BUSY":
                self.previous_positive = None
                return
            probability = result.get("probability")
            if (result.get("status") != "OK" or type(probability) not in (int, float)
                    or not math.isfinite(probability) or not 0 <= probability <= 1
                    or type(result.get("nonverbal")) is not bool):
                self.detector.runtime.fail("acoustic_worker")
                return
            if self.closed or generation != self.generation or not self.overlap:
                return
            positive = probability >= THRESHOLD and not result["nonverbal"] and end > self.latest_drop
            if positive and self.previous_positive == end - CADENCE:
                self._publish(True, probability, time.time(), False)
            self.previous_positive = end if positive else None
        except asyncio.CancelledError:
            raise
        except Exception:
            self.detector.runtime.fail("acoustic_adapter")

    def _publish(self, positive, probability, detected_at, agent_ended):
        if not self.detector.runtime.active:
            return
        event = sdk.OverlappingSpeechEvent(created_at=time.time(), detected_at=detected_at,
            is_interruption=positive, agent_ended=agent_ended,
            overlap_started_at=self.overlap["started"], num_requests=self.overlap["requests"],
            probability=probability)
        self.overlap["positive"] = positive
        self.queue.put_nowait(event)
        self.detector.emit("overlapping_speech", event)

    async def aclose(self):
        self.closed = True
        self.generation += 1
        self.queue.put_nowait(None)
        if self.pending is not None:
            await asyncio.gather(self.pending, return_exceptions=True)

    def _frame_pcm16_mono(self, frame):
        try:
            sample_rate = int(frame.sample_rate)
            channels = int(frame.num_channels)
            samples = int(frame.samples_per_channel)
            pcm = bytes(frame.data)
        except Exception:
            self.detector.runtime.fail("pcm_format")
            return None
        expected = samples * channels * 2
        if sample_rate <= 0 or channels <= 0 or samples <= 0 or len(pcm) != expected:
            self.detector.runtime.fail("pcm_length")
            return None
        try:
            if channels == 2:
                pcm = audioop.tomono(pcm, 2, 0.5, 0.5)
            elif channels != 1:
                self.detector.runtime.fail("pcm_channels")
                return None
            if sample_rate != RATE:
                source_format = (sample_rate, channels)
                state = self.resample_state if self.resample_format == source_format else None
                pcm, self.resample_state = audioop.ratecv(
                    pcm, 2, 1, sample_rate, RATE, state)
                self.resample_format = source_format
            else:
                self.resample_state = None
                self.resample_format = (sample_rate, channels)
        except audioop.error:
            self.detector.runtime.fail("pcm_format")
            return None
        if not pcm:
            return None
        return pcm
