"""Optional TG startup must leave a working, session-local VAD voice path."""
import asyncio
from types import SimpleNamespace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from prompt_turnguard import turnguard, turnguard_sdk


def request(**overrides):
    return SimpleNamespace(**{
        "mode": "pipeline", "interruption_mode": "turnguard", "allow_interrupt": True,
        "turnguard_service_token": "test", **overrides,
    })


@pytest.fixture
def runtimes(monkeypatch):
    created = []
    original = turnguard_sdk.TurnGuardRuntime

    class TrackedRuntime(original):
        def __init__(self, *args):
            super().__init__(*args)
            created.append(self)

    monkeypatch.setattr(turnguard_sdk, "TurnGuardRuntime", TrackedRuntime)
    return created


def assert_clients_closed(runtime):
    assert runtime.closed
    assert runtime.acoustic.closed and runtime.semantic.closed
    assert runtime.acoustic.client is None or runtime.acoustic.client.closed
    assert runtime.semantic.client is None or runtime.semantic.client.closed


@pytest.mark.parametrize("response", ["unready", "wrong_model", "invalid_json"])
def test_unavailable_http_backend_falls_back_and_closes_partial_clients(response, runtimes):
    async def scenario():
        async def ready(_):
            if response == "invalid_json":
                return web.Response(text="private provider content")
            return web.json_response({
                "status": "UNAVAILABLE" if response == "unready" else "READY", "protocol": 1,
                "source_commit": turnguard.SOURCE_COMMIT, "variant": "wrong-model",
            }, status=503 if response == "unready" else 200)

        app = web.Application()
        app.router.add_get("/ready", ready)
        events = []
        async with TestServer(app) as server:
            original = request(turnguard_service_url=str(server.make_url("")).rstrip("/"))
            runtime = await turnguard.prepare_turnguard(original, lambda *e: events.append(e))
        assert runtime is None
        assert original.interruption_mode == "turnguard"
        assert events[0][0] == "livekit_agents.turnguard_fallback"
        assert events[0][1]["stage"] == "ready"
        assert len(runtimes) == 1
        assert_clients_closed(runtimes[0])
    asyncio.run(scenario())


def test_startup_deadline_and_cancellation_close_both_clients(monkeypatch, runtimes):
    async def scenario(cancel):
        entered, release = asyncio.Event(), asyncio.Event()

        async def ready(_):
            entered.set()
            await release.wait()
            return web.json_response({})

        app = web.Application()
        app.router.add_get("/ready", ready)
        events = []
        monkeypatch.setattr(turnguard, "STARTUP_TIMEOUT_SECONDS", 60.0 if cancel else .03)
        async with TestServer(app) as server:
            original = request(turnguard_service_url=str(server.make_url("")).rstrip("/"))
            task = asyncio.create_task(turnguard.prepare_turnguard(original, lambda *e: events.append(e)))
            try:
                await asyncio.wait_for(entered.wait(), 1)
                if cancel:
                    task.cancel()
                    with pytest.raises(asyncio.CancelledError):
                        await task
                    assert events == []
                else:
                    runtime = await asyncio.wait_for(task, 1)
                    assert runtime is None
                    assert events[0][1]["error_type"] == "TimeoutError"
            finally:
                release.set()
        assert_clients_closed(runtimes[-1])
    asyncio.run(scenario(False))
    asyncio.run(scenario(True))


def test_healthy_next_session_uses_tg_without_changing_degraded_call(runtimes):
    async def scenario():
        healthy = False

        async def ready(_):
            return web.json_response({
                "status": "READY" if healthy else "UNAVAILABLE", "protocol": 1,
                "source_commit": turnguard.SOURCE_COMMIT, "variant": turnguard.VARIANT,
            }, status=200 if healthy else 503)

        app = web.Application()
        app.router.add_get("/ready", ready)
        async with TestServer(app) as server:
            original = request(turnguard_service_url=str(server.make_url("")).rstrip("/"))
            first = await turnguard.prepare_turnguard(original, lambda *e: None)
            healthy = True
            second = await turnguard.prepare_turnguard(original, lambda *e: None)
            try:
                assert first is None
                assert second.active
                assert original.interruption_mode == "turnguard"
            finally:
                await second.close()
        assert all(r.closed for r in runtimes)
    asyncio.run(scenario())


@pytest.mark.parametrize("cleanup", ["error", "timeout"])
def test_sdk_and_cleanup_errors_do_not_block_fallback_or_expose_credentials(monkeypatch, caplog, cleanup):
    async def scenario():
        cleanup_cancelled = []

        class BrokenRuntime:
            def __init__(self, *_):
                pass

            async def start(self):
                raise RuntimeError("https://private.invalid/?token=secret")

            async def close(self):
                if cleanup == "error":
                    raise RuntimeError("private cleanup secret")
                try:
                    await asyncio.Future()
                finally:
                    cleanup_cancelled.append(True)

        monkeypatch.setattr(turnguard_sdk, "TurnGuardRuntime", BrokenRuntime)
        monkeypatch.setattr(turnguard, "STARTUP_CLEANUP_TIMEOUT_SECONDS", .01)
        events = []
        runtime = await asyncio.wait_for(turnguard.prepare_turnguard(
            request(turnguard_service_url="http://unused.invalid"), lambda *e: events.append(e)), 1)
        assert runtime is None
        assert events[0][1] == {"mode": "vad", "reason": "startup_unavailable",
                               "stage": "ready", "error_type": "RuntimeError"}
        if cleanup == "timeout":
            assert cleanup_cancelled == [True]
    asyncio.run(scenario())
    assert "turnguard_startup_fallback" in caplog.text
    assert "private.invalid" not in caplog.text and "secret" not in caplog.text


def test_sdk_mismatch_is_optional_and_diagnostic_failure_does_not_abort_call(monkeypatch, caplog):
    def incompatible():
        raise turnguard.TurnGuardUnavailable("private mismatch details")

    def broken_emit(*_):
        raise RuntimeError("private transport credential")

    monkeypatch.setattr(turnguard_sdk, "verify_sdk", incompatible)
    runtime = asyncio.run(turnguard.prepare_turnguard(
        request(turnguard_service_url="http://unused.invalid"), broken_emit))
    assert runtime is None
    assert "stage=sdk" in caplog.text
    assert "private" not in caplog.text
