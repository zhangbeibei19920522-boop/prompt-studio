"""Shared model admission and lifecycle tests, with controlled inference delays."""
import asyncio
import importlib
import importlib.util

import pytest


def pool_type():
    assert importlib.util.find_spec('prompt_turnguard.turnguard_pool'), 'shared inference pool is missing'
    return importlib.import_module('prompt_turnguard.turnguard_pool').InferencePool


class Model:
    def __init__(self, delay=0.005, gate=None):
        self.delay, self.gate = delay, gate
        self.starts = self.calls = self.closes = 0
        self.active = self.peak = 0
        self.closed = False

    async def start(self):
        self.starts += 1

    async def score(self, payload, *, timeout):
        self.active += 1
        self.peak = max(self.active, self.peak)
        self.calls += 1
        try:
            if self.gate:
                await self.gate.wait()
            await asyncio.sleep(self.delay)
            return {'status': 'OK', 'value': payload['value']}
        finally:
            self.active -= 1

    async def close(self):
        self.closes += 1
        self.closed = True


def test_pool_warms_once_and_reuses_workers_for_distinct_sessions():
    async def check():
        models = []
        def factory():
            model = Model(); models.append(model); return model
        pool = pool_type()('acoustic', factory, workers=2, queue_size=8)
        assert not pool.ready
        await pool.start()
        assert pool.ready
        for _ in range(2):
            results = await asyncio.gather(*(pool.submit(str(i), {'value': i}, timeout=.5) for i in range(6)))
            assert [r['value'] for r in results] == list(range(6))
        assert len(models) == 2 and sum(m.calls for m in models) == 12
        assert all(m.starts == 1 and m.peak == 1 for m in models)
        await pool.close()
        assert not pool.ready and all(m.closed for m in models)
    asyncio.run(check())


def test_pool_bounds_queue_and_prevents_one_session_filling_it():
    async def check():
        gate = asyncio.Event()
        model = Model(gate=gate)
        pool = pool_type()('acoustic', lambda: model, workers=1, queue_size=1)
        await pool.start()
        first = asyncio.create_task(pool.submit('a', {'value': 1}, timeout=.5))
        await asyncio.sleep(.01)
        duplicate = await pool.submit('a', {'value': 2}, timeout=.1)
        assert duplicate['status'] == 'BUSY'
        second = asyncio.create_task(pool.submit('b', {'value': 3}, timeout=.5))
        await asyncio.sleep(.005)
        overflow = await pool.submit('c', {'value': 4}, timeout=.1)
        assert overflow['status'] == 'BUSY'
        gate.set()
        assert [r['value'] for r in await asyncio.gather(first, second)] == [1, 3]
        await pool.close()
    asyncio.run(check())


def test_cancellation_does_not_reassign_active_model_or_mix_results():
    async def check():
        gate = asyncio.Event()
        model = Model(gate=gate)
        pool = pool_type()('semantic', lambda: model, workers=1, queue_size=2)
        await pool.start()
        first = asyncio.create_task(pool.submit('a', {'value': 'old'}, timeout=.5))
        await asyncio.sleep(.01)
        first.cancel()
        with pytest.raises(asyncio.CancelledError): await first
        second = asyncio.create_task(pool.submit('b', {'value': 'new'}, timeout=.5))
        await asyncio.sleep(.01)
        assert model.calls == 1
        gate.set()
        assert (await second)['value'] == 'new'
        assert model.peak == 1
        await pool.close()
    asyncio.run(check())


def test_queued_deadline_expires_without_consuming_model_compute():
    async def check():
        model = Model(delay=.08)
        pool = pool_type()('acoustic', lambda: model, workers=1, queue_size=2)
        await pool.start()
        first = asyncio.create_task(pool.submit('a', {'value': 1}, timeout=.3))
        await asyncio.sleep(.005)
        assert (await pool.submit('b', {'value': 2}, timeout=.01))['status'] == 'TIMEOUT'
        assert (await first)['value'] == 1
        await asyncio.sleep(.01)
        assert model.calls == 1
        await pool.close()
    asyncio.run(check())


def test_worker_failure_replaces_and_warms_before_reuse():
    async def check():
        models = []
        class Broken(Model):
            async def score(self, payload, *, timeout):
                self.closed = True
                return {'status': 'ERROR'}
        def factory():
            model = Broken() if not models else Model()
            models.append(model); return model
        pool = pool_type()('acoustic', factory, workers=1, queue_size=2)
        await pool.start()
        assert (await pool.submit('a', {'value': 1}, timeout=.2))['status'] == 'ERROR'
        for _ in range(100):
            if len(models) > 1 and pool.ready: break
            await asyncio.sleep(.005)
        assert len(models) == 2 and models[1].starts == 1
        assert (await pool.submit('b', {'value': 2}, timeout=.2))['value'] == 2
        await pool.close()
    asyncio.run(check())


def test_idle_process_death_removes_readiness_and_recovers_without_traffic():
    async def check():
        from types import SimpleNamespace
        models = []
        def factory():
            model = Model()
            model.process = SimpleNamespace(returncode=None)
            models.append(model)
            return model
        pool = pool_type()('acoustic', factory, workers=1, queue_size=2)
        await pool.start()
        try:
            models[0].process.returncode = -9
            assert not pool.ready
            async with asyncio.timeout(1):
                while len(models) < 2 or not pool.ready:
                    await asyncio.sleep(.01)
            assert models[0].closed and models[1].starts == 1
            assert (await pool.submit('new', {'value': 3}, timeout=.3))['value'] == 3
        finally:
            await pool.close()
    asyncio.run(check())


def service_module():
    assert importlib.util.find_spec('prompt_turnguard.turnguard_service'), 'HTTP inference service is missing'
    return importlib.import_module('prompt_turnguard.turnguard_service')


def test_http_auth_identity_payload_limits_and_ready_lifecycle():
    async def check():
        import base64
        from aiohttp.test_utils import TestClient, TestServer
        module = service_module()
        class Scorer(Model):
            async def score(self, payload, *, timeout):
                self.calls += 1
                return {'status': 'OK', 'probability': .6, 'nonverbal': False}
        models = []
        def factory(lane):
            model = Scorer(); models.append(model); return model
        app = module.create_app(factory=factory, token='test-secret', acoustic_workers=1, semantic_workers=1)
        async with TestClient(TestServer(app)) as client:
            ready = await client.get('/ready')
            assert ready.status == 200 and (await ready.json())['variant'] == module.VARIANT
            request = {'session_id': 'session-a', 'request_id': 'req-1', 'timeout_ms': 100,
                       'payload': {'pcm16': base64.b64encode(b'\0'*3200).decode(), 'end_ms': 100, 'overlap': 1}}
            assert (await client.post('/v1/infer/acoustic', json=request)).status == 401
            headers = {'Authorization': 'Bearer test-secret'}
            response = await client.post('/v1/infer/acoustic', json=request, headers=headers)
            result = await response.json()
            assert response.status == 200 and result['request_id'] == 'req-1'
            assert result['status'] == 'OK' and result['probability'] == .6
            request['payload']['pcm16'] = 'not base64'
            assert (await client.post('/v1/infer/acoustic', json=request, headers=headers)).status == 400
            assert (await client.post('/v1/infer/acoustic', data='x'*160000, headers=headers)).status == 413
            metrics = await client.get('/metrics')
            assert 'turnguard_requests_total' in await metrics.text()
            assert len(models) == 2 and sum(m.calls for m in models) == 1
        assert all(m.closed for m in models)
    asyncio.run(check())


def test_remote_client_reuses_service_and_does_not_load_local_models(monkeypatch):
    async def check():
        from aiohttp.test_utils import TestServer
        module = service_module()
        assert importlib.util.find_spec('prompt_turnguard.turnguard_client'), 'remote client is missing'
        client_module = importlib.import_module('prompt_turnguard.turnguard_client')
        class Scorer(Model):
            async def score(self, payload, *, timeout):
                self.calls += 1
                return {'status':'OK', 'top_action':'continue_speaking', 'unique_top': True,
                        'probabilities': {'continue_speaking': .9}}
        app = module.create_app(factory=lambda lane: Scorer(), token='test-secret', acoustic_workers=1, semantic_workers=1)
        async with TestServer(app) as server:
            settings = client_module.RemoteSettings(str(server.make_url('')).rstrip('/'), 'test-secret')
            lane = client_module.RemoteLane(settings, 'semantic', session_id='session-a')
            monkeypatch.setattr(implementation_module(), 'ModelLane', lambda *a: pytest.fail('local process loaded'))
            await lane.start()
            for _ in range(2):
                result = await lane.score({'assistant_text':'Hello', 'user_text':'uh huh'}, timeout=.5)
                assert result['status'] == 'OK' and result['top_action'] == 'continue_speaking'
            await lane.close()
            assert (await lane.score({}, timeout=.1))['status'] == 'ERROR'
    asyncio.run(check())


def implementation_module():
    return importlib.import_module('prompt_turnguard.turnguard')


def test_client_deadline_does_not_reload_healthy_slow_model():
    async def check():
        models = []
        gate = asyncio.Event()
        def factory():
            model = Model(delay=0, gate=gate); models.append(model); return model
        pool = pool_type()('acoustic', factory, workers=1, queue_size=2)
        await pool.start()
        assert (await pool.submit('a', {'value':1}, timeout=.05))['status'] == 'TIMEOUT'
        assert (await pool.submit('a', {'value':2}, timeout=.2))['status'] == 'BUSY'
        gate.set()
        assert (await pool.submit('b', {'value':3}, timeout=.2))['value'] == 3
        assert len(models) == 1 and models[0].calls == 2
        await pool.close()
    asyncio.run(check())


def test_semantic_load_does_not_occupy_acoustic_pool():
    async def check():
        acoustic = pool_type()('acoustic', lambda: Model(.001), workers=1, queue_size=2)
        semantic = pool_type()('semantic', lambda: Model(.1), workers=1, queue_size=2)
        await asyncio.gather(acoustic.start(), semantic.start())
        slow = asyncio.create_task(semantic.submit('a', {'value':'slow'}, timeout=.3))
        quick = await acoustic.submit('a', {'value':'fast'}, timeout=.05)
        assert quick['value'] == 'fast' and not slow.done()
        await slow
        await asyncio.gather(acoustic.close(), semantic.close())
    asyncio.run(check())


def test_wrong_service_identity_and_sustained_overload_stays_busy():
    async def check():
        from aiohttp import web
        from aiohttp.test_utils import TestServer
        from prompt_turnguard.turnguard_client import RemoteLane, RemoteSettings
        from prompt_turnguard.turnguard import TurnGuardUnavailable, SOURCE_COMMIT, VARIANT
        good = {'status':'READY', 'protocol':1, 'source_commit':SOURCE_COMMIT, 'variant':VARIANT}
        identity = {**good, 'variant':'wrong'}
        async def ready(request): return web.json_response(identity)
        async def busy(request): return web.json_response({'status':'BUSY'}, status=429)
        app = web.Application()
        app.router.add_get('/ready', ready)
        app.router.add_post('/v1/infer/acoustic', busy)
        async with TestServer(app) as server:
            settings = RemoteSettings(str(server.make_url('')).rstrip('/'), 'test')
            lane = RemoteLane(settings, 'acoustic', session_id='a')
            with pytest.raises(TurnGuardUnavailable): await lane.start()
            assert lane.closed
            identity.update(good)
            lane = RemoteLane(settings, 'acoustic', session_id='a')
            await lane.start()
            results = [await lane.score({}, timeout=.1) for _ in range(3)]
            assert [result['status'] for result in results] == ['BUSY', 'BUSY', 'BUSY']
            assert all(result.get('reason') == 'remote_busy' for result in results)
            await lane.close()
    asyncio.run(check())


def test_overload_does_not_spend_entire_semantic_deadline_in_queue():
    async def check():
        model = Model(delay=.2)
        pool = pool_type()('semantic', lambda:model, workers=1, queue_size=8)
        await pool.start()
        first=asyncio.create_task(pool.submit('a', {'value':1}, timeout=.65))
        await asyncio.sleep(.005)
        result=await pool.submit('b', {'value':2}, timeout=.65)
        assert result['status']=='BUSY'
        assert not first.done()
        assert (await first)['value']==1
        assert model.calls==1
        await pool.close()
    asyncio.run(check())


def test_model_rejecting_an_input_does_not_reload_healthy_process():
    async def check():
        models=[]
        class Rejecting(Model):
            async def score(self,payload,*,timeout): return {'status':'ERROR'}
        def factory():
            model=Rejecting();models.append(model);return model
        pool=pool_type()('semantic',factory,workers=1,queue_size=2)
        await pool.start()
        await pool.submit('a',{'value':1},timeout=.2)
        await pool.submit('b',{'value':2},timeout=.2)
        assert len(models)==1
        await pool.close()
    asyncio.run(check())
