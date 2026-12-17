"""TurnGuard opt-in and process boundary tests; no model assets required."""
import asyncio
import importlib
import importlib.util
import sys
from types import SimpleNamespace

import pytest


def implementation():
    assert importlib.util.find_spec("prompt_turnguard.turnguard") is not None, "TurnGuard adapter missing"
    return importlib.import_module("prompt_turnguard.turnguard")


@pytest.mark.parametrize("mode", ["auto", "adaptive", "vad", ""])
def test_existing_modes_never_inspect_assets_or_load_backend(mode, monkeypatch):
    module = implementation()
    def forbidden(*args, **kwargs):
        pytest.fail("an unselected TurnGuard backend was accessed")
    monkeypatch.setattr(module, "load_settings", forbidden)
    request = SimpleNamespace(interruption_mode=mode)
    assert asyncio.run(module.prepare_turnguard(request, lambda *args: None)) is None


def test_missing_service_falls_back_without_reading_model_bundle(monkeypatch):
    module = implementation()
    monkeypatch.delenv("CDM_TURNGUARD_URL", raising=False)
    monkeypatch.setattr(module, 'load_settings', lambda: pytest.fail('voice worker inspected model bundle'))
    request = SimpleNamespace(interruption_mode="turnguard", mode="pipeline", stt=SimpleNamespace(language="en"))
    events = []
    assert asyncio.run(module.prepare_turnguard(request, lambda *args: events.append(args))) is None
    assert events == [("livekit_agents.turnguard_fallback", {
        "mode": "vad", "reason": "startup_unavailable", "stage": "settings",
        "error_type": "TurnGuardUnavailable",
    })]


@pytest.mark.parametrize(("mode", "language"), [("realtime", "en"), ("realtime", "zh")])
def test_unsupported_sessions_do_not_start_workers(mode, language, monkeypatch):
    module = implementation()
    monkeypatch.setattr(module, "load_settings", lambda: pytest.fail("must reject before asset access"))
    request = SimpleNamespace(interruption_mode="turnguard", mode=mode, stt=SimpleNamespace(language=language))
    events = []
    assert asyncio.run(module.prepare_turnguard(request, lambda *args: events.append(args))) is None
    assert events[0][1]["stage"] == "mode"


@pytest.mark.parametrize("language", ["en", "zh", "zh-CN", "ja", "es", "multi", ""])
def test_pipeline_languages_start_selected_remote_backend(language, monkeypatch):
    module = implementation()
    settings = object()
    class Runtime:
        def __init__(self, configured, emit):
            assert configured is settings
            self.started = False
        async def start(self):
            self.started = True
    monkeypatch.setitem(sys.modules, 'prompt_turnguard.turnguard_client',
                        SimpleNamespace(load_remote_settings=lambda **kwargs: settings))
    monkeypatch.setitem(sys.modules, 'prompt_turnguard.turnguard_sdk',
                        SimpleNamespace(TurnGuardRuntime=Runtime, verify_sdk=lambda: None))
    request = SimpleNamespace(interruption_mode="turnguard", mode="pipeline",
                              stt=SimpleNamespace(language=language))
    runtime = asyncio.run(module.prepare_turnguard(request, lambda *args: None))
    assert runtime.started


def test_selected_mode_uses_request_scoped_remote_service_settings(monkeypatch):
    module = implementation()
    monkeypatch.delenv("CDM_TURNGUARD_URL", raising=False)
    monkeypatch.delenv("CDM_TURNGUARD_SERVICE_TOKEN", raising=False)
    settings = object()
    seen: dict[str, object] = {}

    def load_remote_settings(**kwargs):
        seen.update(kwargs)
        return settings

    class Runtime:
        def __init__(self, configured, emit):
            assert configured is settings
            self.started = False

        async def start(self):
            self.started = True

    monkeypatch.setitem(sys.modules, 'prompt_turnguard.turnguard_client',
                        SimpleNamespace(load_remote_settings=load_remote_settings))
    monkeypatch.setitem(sys.modules, 'prompt_turnguard.turnguard_sdk',
                        SimpleNamespace(TurnGuardRuntime=Runtime, verify_sdk=lambda: None))
    request = SimpleNamespace(
        interruption_mode="turnguard",
        mode="pipeline",
        stt=SimpleNamespace(language="en"),
        turnguard_service_url="http://turnguard:8090",
        turnguard_service_token="request-token",
    )

    runtime = asyncio.run(module.prepare_turnguard(request, lambda *args: None))

    assert runtime.started
    assert seen == {
        "endpoint": "http://turnguard:8090",
        "token": "request-token",
    }


def test_worker_environment_does_not_inherit_service_secrets():
    module = implementation()
    env = module.worker_environment({"PATH": "tools", "SYSTEMROOT": "system", "OPENAI_API_KEY": "private", "LIVEKIT_API_SECRET": "private", "DATABASE_URL": "private"})
    assert env["PATH"] == "tools"
    assert not any(key in env for key in ("OPENAI_API_KEY", "LIVEKIT_API_SECRET", "DATABASE_URL"))
    assert env["HF_HUB_OFFLINE"] == "1"


def test_bound_activity_factory_does_not_mutate_original_globals():
    module = implementation()
    class Native:
        pass
    class Custom:
        pass
    scope = {"AgentActivity": Native}
    exec("async def update(self):\n    return AgentActivity()", scope)
    first, second = SimpleNamespace(), SimpleNamespace()
    first._update_activity = scope["update"].__get__(first)
    second._update_activity = scope["update"].__get__(second)
    module.bind_activity_factory(first, Custom)
    assert isinstance(asyncio.run(first._update_activity()), Custom)
    assert isinstance(asyncio.run(second._update_activity()), Native)
    assert scope["AgentActivity"] is Native


def test_disabled_interruptions_never_load_turnguard(monkeypatch):
    module = implementation()
    monkeypatch.setattr(module, 'load_settings', lambda: pytest.fail('disabled interruptions must not load assets'))
    assert asyncio.run(module.prepare_turnguard(SimpleNamespace(interruption_mode='turnguard', allow_interrupt=False), None)) is None
