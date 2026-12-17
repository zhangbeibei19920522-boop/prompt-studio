"""Check the configured TurnGuard service or score one sample from stdin."""
import argparse
import asyncio
import base64
import json
import sys
from uuid import uuid4

import aiohttp

from .turnguard import TurnGuardUnavailable
from .turnguard_client import RemoteLane, load_remote_settings
from .turnguard_service import DEADLINES, MAX_BODY, validate_request


def read_payload(kind):
    if kind == 'acoustic':
        pcm = sys.stdin.buffer.read(96_001)
        payload = dict(pcm16=base64.b64encode(pcm).decode(), end_ms=len(pcm) // 32, overlap=0)
    else:
        data = sys.stdin.buffer.read(MAX_BODY + 1)
        if len(data) > MAX_BODY:
            raise ValueError('input_too_large')
        payload = json.loads(data)
    # Keep CLI input limits in sync with the HTTP service.
    validate_request(dict(session_id='cli', request_id='input', timeout_ms=DEADLINES[kind],
                          payload=payload), kind)
    return payload


async def run(command):
    settings = load_remote_settings()
    kind = 'semantic' if command == 'ready' else command
    payload = None if command == 'ready' else read_payload(kind)
    lane = RemoteLane(settings, kind, session_id=uuid4().hex)
    try:
        await lane.start()
        if command == 'ready':
            return {'status': 'READY'}
        return await lane.score(payload, timeout=DEADLINES[kind] / 1000)
    finally:
        await lane.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('ready', 'semantic', 'acoustic'),
                        help='semantic reads UTF-8 JSON, acoustic reads mono PCM16LE at 16 kHz')
    args = parser.parse_args()
    try:
        result = asyncio.run(run(args.command))
    except TurnGuardUnavailable as error:
        parser.error(str(error))
    except (ValueError, TypeError, RecursionError, OSError, aiohttp.ClientError):
        parser.error('Invalid input or service unavailable. Check stdin and TurnGuard settings.')
    success = result.get('status') in {'OK', 'READY'}
    print(json.dumps(result, ensure_ascii=False), file=sys.stdout if success else sys.stderr)
    return 0 if success else 1


if __name__ == '__main__':
    raise SystemExit(main())
