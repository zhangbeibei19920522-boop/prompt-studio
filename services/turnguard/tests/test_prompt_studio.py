"""Prompt Studio CLI and pinned source archive checks. No model downloads."""
import asyncio
import base64
import json
import os
from pathlib import Path
import sys

import pytest
from aiohttp.test_utils import TestServer

ROOT = Path(__file__).resolve().parents[1]


def test_extract_checks_source_and_contains_both_models(tmp_path):
    from provision import extract
    from prompt_turnguard.turnguard import SOURCE_COMMIT

    lock = json.loads((ROOT / 'upstream.lock.json').read_text())
    assert lock['commit'] == SOURCE_COMMIT
    source = ROOT / 'upstream.tar.gz'
    extract(source, lock, tmp_path)
    base = tmp_path / 'experiments/turnguard'
    assert (base / 'src/turnguard_lab/adaptive_detector.py').is_file()
    assert (base / 'src/turnguard_semantic_ack/model.py').is_file()
    assert (base / 'configs/adaptive-interruption-v0.1.yaml').is_file()
    with pytest.raises(ValueError, match='source_archive_mismatch'):
        extract(source, {**lock, 'archive_sha256': '0' * 64}, tmp_path)


def test_cli_scores_through_authenticated_http_and_handles_bad_input():
    from prompt_turnguard.turnguard_service import create_app

    seen = []

    class Worker:
        closed = False

        def __init__(self, kind):
            self.kind = kind

        async def start(self):
            pass

        async def score(self, payload, *, timeout):
            seen.append((self.kind, payload))
            if self.kind == 'semantic':
                return dict(status='OK', top_action='continue_speaking', unique_top=True,
                            probabilities={'continue_speaking': 0.95})
            return dict(status='OK', probability=0.1, nonverbal=False)

        async def close(self):
            self.closed = True

    async def scenario():
        app = create_app(factory=Worker, token='test-token')
        async with TestServer(app) as server:
            async def run(mode, data=b'', token='test-token', *, success=True):
                env = dict(os.environ, CDM_TURNGUARD_URL=str(server.make_url('/')),
                           CDM_TURNGUARD_SERVICE_TOKEN=token)
                process = await asyncio.create_subprocess_exec(
                    sys.executable, '-m', 'prompt_turnguard', mode, cwd=ROOT, env=env,
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE)
                stdout, stderr = await asyncio.wait_for(process.communicate(data), 8)
                assert token.encode() not in stdout + stderr
                assert b'Traceback' not in stderr
                if success:
                    assert process.returncode == 0, stderr
                    return json.loads(stdout)
                assert process.returncode != 0 and stderr

            assert (await run('ready'))['status'] == 'READY'
            words = {'assistant_text': '请打开菜单。', 'user_text': '嗯。'}
            data = json.dumps(words).encode()
            assert (await run('semantic', data))['top_action'] == 'continue_speaking'
            pcm = bytes(3200)
            assert (await run('acoustic', pcm))['probability'] == 0.1
            await run('acoustic', b'bad', success=False)
            await run('acoustic', bytes(96_032), success=False)
            await run('semantic', b'{}', success=False)
            await run('semantic', data, token='wrong-token', success=False)
            assert seen == [
                ('semantic', words),
                ('acoustic', dict(pcm16=base64.b64encode(pcm).decode(), end_ms=100, overlap=0)),
            ]

    asyncio.run(scenario())
