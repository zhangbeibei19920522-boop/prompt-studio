"""Internal inference-only service. Production startup always warms real models."""
from __future__ import annotations

import asyncio
import base64
import hmac
import json
import math
import os
from time import perf_counter as monotonic

from aiohttp import web
from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, generate_latest

from .turnguard import ModelLane, SOURCE_COMMIT, VARIANT, load_settings
from .turnguard_pool import InferencePool

PROTOCOL = 1
MAX_BODY = 145_000
DEADLINES = {'acoustic': 250, 'semantic': 650}


def validate_request(value, lane):
    if not isinstance(value, dict) or set(value) != {'session_id', 'request_id', 'timeout_ms', 'payload'}:
        raise ValueError('invalid_envelope')
    for key in ('session_id', 'request_id'):
        item = value[key]
        if not isinstance(item, str) or not 1 <= len(item) <= 80 or not all(c.isalnum() or c in '-_.' for c in item):
            raise ValueError('invalid_identity')
    budget = value['timeout_ms']
    if type(budget) not in (int, float) or not math.isfinite(budget) or not 0 < budget <= DEADLINES[lane]:
        raise ValueError('invalid_deadline')
    payload = value['payload']
    if not isinstance(payload, dict):
        raise ValueError('invalid_payload')
    if lane == 'acoustic':
        if set(payload) != {'pcm16', 'end_ms', 'overlap'}:
            raise ValueError('invalid_acoustic_fields')
        if not isinstance(payload['pcm16'], str) or len(payload['pcm16']) > 128_000:
            raise ValueError('invalid_audio')
        pcm = base64.b64decode(payload['pcm16'], validate=True)
        if not 0 < len(pcm) <= 96_000 or len(pcm) % 32:
            raise ValueError('invalid_audio')
        if type(payload['end_ms']) is not int or not len(pcm) // 32 <= payload['end_ms'] <= 86_400_000:
            raise ValueError('invalid_cursor')
        if type(payload['overlap']) is not int or not 0 <= payload['overlap'] <= 1_000_000_000:
            raise ValueError('invalid_overlap')
    else:
        if set(payload) != {'assistant_text', 'user_text'}:
            raise ValueError('invalid_semantic_fields')
        for key in payload:
            if not isinstance(payload[key], str) or not 1 <= len(payload[key]) <= 16_384:
                raise ValueError('invalid_text')
    return value


def create_app(*, factory=None, token=None, acoustic_workers=None, semantic_workers=None, queue_size=None):
    token = token if token is not None else os.environ.get('CDM_TURNGUARD_SERVICE_TOKEN', '')
    if not token:
        raise ValueError('TurnGuard requires a service token')
    if factory is None:
        settings = load_settings()
        factory = lambda lane: ModelLane(settings, lane)
    counts = {
        'acoustic': acoustic_workers if acoustic_workers is not None else int(os.environ.get('CDM_TURNGUARD_ACOUSTIC_WORKERS', '2')),
        'semantic': semantic_workers if semantic_workers is not None else int(os.environ.get('CDM_TURNGUARD_SEMANTIC_WORKERS', '1')),
    }
    queue_size = queue_size if queue_size is not None else int(os.environ.get('CDM_TURNGUARD_QUEUE_SIZE', '8'))
    registry = CollectorRegistry()
    requests = Counter('turnguard_requests_total', 'Inference outcomes', ['lane', 'status'], registry=registry)
    timing = Histogram('turnguard_duration_seconds', 'Inference timing', ['lane', 'stage'], registry=registry,
                       buckets=(.005, .01, .025, .05, .1, .15, .25, .5, .65, 1))
    pools = {lane: InferencePool(lane, lambda lane=lane: factory(lane), workers=count, queue_size=queue_size,
             observe=lambda lane, stage, seconds: timing.labels(lane, stage).observe(seconds)) for lane, count in counts.items()}
    for metric, attr in [('workers_ready', 'warmed'), ('requests_running', 'active')]:
        gauge = Gauge('turnguard_' + metric, metric, ['lane'], registry=registry)
        for lane, pool in pools.items():
            gauge.labels(lane).set_function(lambda pool=pool, attr=attr: getattr(pool, attr))
    queued = Gauge('turnguard_requests_queued', 'Queued inference requests', ['lane'], registry=registry)
    for lane, pool in pools.items():
        queued.labels(lane).set_function(lambda pool=pool: len(pool.queue))
    app = web.Application(client_max_size=MAX_BODY)
    accepting = True
    reading = 0
    max_reading = sum(counts.values()) + queue_size * 2

    async def startup(_):
        try:
            async with asyncio.TaskGroup() as group:
                for pool in pools.values():
                    group.create_task(pool.start())
        except BaseException:
            await asyncio.gather(*(p.close() for p in pools.values()))
            raise

    async def shutdown(_):
        nonlocal accepting
        accepting = False

    async def cleanup(_):
        await asyncio.gather(*(p.close() for p in pools.values()))

    async def ready(_):
        healthy = accepting and all(p.ready for p in pools.values())
        return web.json_response({'status': 'READY' if healthy else 'UNAVAILABLE', 'protocol': PROTOCOL,
                                  'source_commit': SOURCE_COMMIT, 'variant': VARIANT,
                                  'workers': {k: p.warmed for k, p in pools.items()}}, status=200 if healthy else 503)

    async def live(_):
        return web.json_response({'status': 'OK'})

    async def metrics(_):
        return web.Response(body=generate_latest(registry), headers={'Content-Type': 'text/plain; version=0.0.4; charset=utf-8'})

    async def infer(request):
        nonlocal reading
        lane = request.match_info['lane']
        if lane not in pools:
            raise web.HTTPNotFound()
        if not hmac.compare_digest(request.headers.get('Authorization', '').encode(), ('Bearer ' + token).encode()):
            raise web.HTTPUnauthorized()
        if request.content_length is not None and request.content_length > MAX_BODY:
            raise web.HTTPRequestEntityTooLarge(max_size=MAX_BODY, actual_size=request.content_length)
        if not accepting or reading >= max_reading:
            requests.labels(lane, 'BUSY').inc()
            return web.json_response({'status': 'BUSY'}, status=429)
        reading += 1
        began = monotonic()
        try:
            try:
                async with asyncio.timeout(1):
                    value = validate_request(await request.json(), lane)
            except (ValueError, TypeError, KeyError, UnicodeError, TimeoutError):
                requests.labels(lane, 'INVALID').inc()
                return web.json_response({'status': 'INVALID'}, status=400)
            budget = value['timeout_ms'] / 1000 - (monotonic() - began)
            result = await pools[lane].submit(value['session_id'], value['payload'], timeout=budget)
            status = result.get('status')
            if status not in {'OK', 'BUSY', 'TIMEOUT', 'ERROR', 'UNAVAILABLE'}:
                result, status = {'status': 'ERROR'}, 'ERROR'
            requests.labels(lane, status).inc()
            timing.labels(lane, 'total').observe(monotonic() - began)
            result = {k: v for k, v in result.items() if k != 'id'}
            return web.json_response({**result, 'request_id': value['request_id'], 'protocol': PROTOCOL,
                                      'source_commit': SOURCE_COMMIT, 'variant': VARIANT},
                                     status={'OK':200, 'BUSY':429, 'TIMEOUT':504, 'ERROR':503, 'UNAVAILABLE':503}[status])
        except asyncio.CancelledError:
            requests.labels(lane, 'CANCELLED').inc()
            raise
        finally:
            reading -= 1

    app.on_startup.append(startup)
    app.on_shutdown.append(shutdown)
    app.on_cleanup.append(cleanup)
    app.router.add_get('/live', live)
    app.router.add_get('/ready', ready)
    app.router.add_get('/metrics', metrics)
    app.router.add_post('/v1/infer/{lane}', infer)
    return app


if __name__ == '__main__':
    web.run_app(create_app(), host='0.0.0.0', port=int(os.environ.get('PORT', '8090')),
                access_log=None, handler_cancellation=True, shutdown_timeout=5)
