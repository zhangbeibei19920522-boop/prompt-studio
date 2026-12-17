"""Opt-in HTTP lanes; model processes are owned exclusively by the service."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import math
import os
from urllib.parse import urlsplit
from uuid import uuid4

import aiohttp

from .turnguard import SOURCE_COMMIT, VARIANT, TurnGuardUnavailable


@dataclass(frozen=True)
class RemoteSettings:
    endpoint: str
    token: str


def load_remote_settings(endpoint: str | None = None, token: str | None = None):
    raw_endpoint = endpoint if endpoint is not None else os.environ.get('CDM_TURNGUARD_URL', '')
    endpoint = str(raw_endpoint or '').strip().rstrip('/')
    token = token if token is not None else os.environ.get('CDM_TURNGUARD_SERVICE_TOKEN', '')
    parsed = urlsplit(endpoint)
    if (parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username
            or parsed.password or parsed.query or parsed.fragment or parsed.path):
        raise TurnGuardUnavailable('TurnGuard inference service URL is not configured correctly.')
    if not token:
        raise TurnGuardUnavailable('TurnGuard inference service token is not configured.')
    return RemoteSettings(endpoint, token)


def verified(value):
    return (isinstance(value, dict) and value.get('protocol') == 1
            and value.get('source_commit') == SOURCE_COMMIT and value.get('variant') == VARIANT)


class RemoteLane:
    def __init__(self, settings, kind, *, session_id):
        self.settings, self.kind, self.session_id = settings, kind, session_id
        self.client = None
        self.closed = self.busy = False
        self.overloads = 0

    async def start(self):
        if self.closed or self.client is not None:
            raise TurnGuardUnavailable('TurnGuard client lifecycle is invalid.')
        self.client = aiohttp.ClientSession(
            headers={'Authorization': 'Bearer ' + self.settings.token},
            connector=aiohttp.TCPConnector(limit=1), trust_env=False)
        try:
            async with self.client.get(self.settings.endpoint + '/ready',
                                       timeout=aiohttp.ClientTimeout(total=2), allow_redirects=False) as response:
                value = await response.json()
                if response.status != 200 or not verified(value) or value.get('status') != 'READY':
                    raise TurnGuardUnavailable('TurnGuard inference service is not ready or has an incompatible model.')
        except BaseException:
            await self.close()
            raise

    async def score(self, payload, *, timeout):
        if self.closed or self.client is None:
            return {'status': 'ERROR'}
        if self.busy:
            return {'status': 'BUSY'}
        if not math.isfinite(timeout) or timeout <= 0:
            return {'status': 'ERROR'}
        self.busy = True
        budget = min(timeout, .25 if self.kind == 'acoustic' else .65)
        request_id = uuid4().hex
        try:
            async with self.client.post(self.settings.endpoint + '/v1/infer/' + self.kind,
                    json={'session_id': self.session_id, 'request_id': request_id,
                          'timeout_ms': budget * 1000, 'payload': payload},
                    timeout=aiohttp.ClientTimeout(total=budget), allow_redirects=False) as response:
                # Model results are small; never accept an unbounded error page.
                try:
                    raw = await response.content.readexactly(32_769)
                except asyncio.IncompleteReadError as error:
                    raw = error.partial
                if len(raw) > 32_768:
                    return {'status': 'ERROR', 'reason': 'response_too_large', 'http_status': response.status}
                import json
                try:
                    value = json.loads(raw)
                except ValueError:
                    return {'status': 'ERROR', 'reason': 'invalid_response', 'http_status': response.status}
                if response.status == 429 and isinstance(value, dict) and value.get('status') == 'BUSY':
                    self.overloads += 1
                    return {
                        'status': 'BUSY',
                        'reason': 'remote_busy',
                        'http_status': response.status,
                        'overloads': self.overloads,
                    }
                self.overloads = 0
                if (response.status == 504 and isinstance(value, dict) and verified(value)
                        and value.get('request_id') == request_id and value.get('status') == 'TIMEOUT'):
                    return {'status': 'TIMEOUT', 'reason': 'remote_timeout', 'http_status': response.status}
                if (response.status == 503 and isinstance(value, dict) and verified(value)
                        and value.get('request_id') == request_id
                        and value.get('status') in {'ERROR', 'UNAVAILABLE'}):
                    status = value.get('status')
                    return {'status': status, 'reason': 'remote_' + status.lower(), 'http_status': response.status}
                if (response.status != 200 or not verified(value)
                        or value.get('request_id') != request_id or value.get('status') != 'OK'):
                    return {'status': 'ERROR', 'reason': 'remote_error', 'http_status': response.status}
                return value
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            return {'status': 'TIMEOUT', 'reason': 'client_timeout'}
        except (aiohttp.ClientError, ValueError):
            return {'status': 'ERROR', 'reason': 'client_error'}
        finally:
            self.busy = False

    async def close(self):
        self.closed = True
        if self.client is not None:
            await self.client.close()
