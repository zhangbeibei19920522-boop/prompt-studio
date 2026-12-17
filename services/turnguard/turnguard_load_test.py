"""Open-loop HTTP load test. Synthetic results are never model-capacity evidence.

Real target: CDM_TURNGUARD_SERVICE_TOKEN=... python turnguard_load_test.py
  --url http://127.0.0.1:8090 --sessions 1,5,10,20 --seconds 30 --output report.json
Scheduler only: add --synthetic instead of --url. No production fake-model switch.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
from collections import Counter
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import platform
import time
from uuid import uuid4

import aiohttp

clock = time.perf_counter


def percentiles(values):
    values = sorted(values)
    return {f'p{p}_ms': round(values[max(0, math.ceil(len(values)*p/100)-1)]*1000, 3) if values else None
            for p in (50, 95, 99)}


async def load_level(url, token, sessions, seconds):
    lanes = {lane: {'status': Counter(), 'latency': [], 'lag': [], 'offered': 0, 'sent': 0}
             for lane in ('acoustic', 'semantic')}
    run_id = uuid4().hex
    payloads = {
        'acoustic': {'pcm16':base64.b64encode(b'\0' * 96_000).decode(), 'end_ms':3000, 'overlap':1},
        'semantic': {'assistant_text':'I can help you troubleshoot the device. Please check whether the power cable is connected and the indicator is on.',
                     'user_text':'Yes, I am listening. Please continue.'},
    }
    started = clock() + .1
    async with aiohttp.ClientSession(headers={'Authorization':'Bearer '+token},
            connector=aiohttp.TCPConnector(limit=sessions*2), trust_env=False) as client:
        async def send(lane, session, index):
            record = lanes[lane]
            before = clock()
            record['sent'] += 1
            budget = .25 if lane == 'acoustic' else .65
            try:
                async with client.post(url+'/v1/infer/'+lane,
                        json={'session_id':f'{run_id}-{session}', 'request_id':f'{lane}-{session}-{index}',
                              'timeout_ms':budget*1000, 'payload':payloads[lane]},
                        timeout=aiohttp.ClientTimeout(total=budget), allow_redirects=False) as response:
                    value = await response.json()
                    status = value.get('status', 'INVALID_RESPONSE')
                    if status not in {'OK','BUSY','ERROR','TIMEOUT','UNAVAILABLE'}:
                        status = 'INVALID_RESPONSE'
            except TimeoutError:
                status = 'CLIENT_TIMEOUT'
            except (aiohttp.ClientError, ValueError):
                status = 'TRANSPORT_ERROR'
            record['status'][status] += 1
            record['latency'].append(clock()-before)

        async def stream(session, lane):
            period = .1 if lane == 'acoustic' else 1.0
            pending = None
            record = lanes[lane]
            for index in range(int(seconds / period)):
                due = started + index*period + session/sessions*period
                await asyncio.sleep(max(0, due-clock()))
                lag = max(0, clock()-due)
                record['offered'] += 1
                record['lag'].append(lag)
                if lag >= period:
                    record['status']['GENERATOR_LATE'] += 1
                elif pending is not None and not pending.done():
                    record['status']['CLIENT_INFLIGHT_DROP'] += 1
                else:
                    pending = asyncio.create_task(send(lane, session, index))
            if pending is not None:
                await pending
        await asyncio.gather(*(stream(i,lane) for i in range(sessions) for lane in lanes))
        async with client.get(url+'/metrics', timeout=aiohttp.ClientTimeout(total=5)) as response:
            metrics = await response.text()
    result = {'sessions':sessions, 'duration_seconds':seconds, 'elapsed_seconds':round(clock()-started,3), 'lanes':{}}
    for lane, record in lanes.items():
        good = record['status']['OK']
        result['lanes'][lane] = {'offered':record['offered'], 'sent':record['sent'],
            'statuses':dict(record['status']), 'ok_per_second':round(good/seconds,3),
            'ok_percent_of_offered':round(100*good/max(1,record['offered']),3),
            'response_latency':percentiles(record['latency']), 'generator_lag':percentiles(record['lag'])}
    result['service_metrics'] = metrics
    return result


async def main(args):
    runner = None
    models = []
    token = os.environ.get('CDM_TURNGUARD_SERVICE_TOKEN', '')
    url = args.url
    if args.synthetic:
        from prompt_turnguard.turnguard_service import create_app
        from aiohttp import web
        class DelayModel:
            def __init__(self,lane): self.lane, self.starts, self.closed = lane, 0, False
            async def start(self): self.starts += 1
            async def close(self): self.closed = True
            async def score(self,payload,*,timeout):
                until = clock() + (args.acoustic_ms/1000 if self.lane=='acoustic' else args.semantic_ms/1000)
                # Some event loops use a coarser clock than perf_counter and may
                # wake early. Preserve the stated synthetic minimum duration.
                while (remaining := until-clock()) > 0:
                    await asyncio.sleep(remaining)
                return {'status':'OK', 'probability':.1, 'nonverbal':False, 'top_action':'continue_speaking',
                        'unique_top':True, 'probabilities':{'continue_speaking':.9}}
        def factory(lane):
            model=DelayModel(lane);models.append(model);return model
        token = uuid4().hex
        runner = web.AppRunner(create_app(factory=factory,token=token,acoustic_workers=args.acoustic_workers,
                              semantic_workers=args.semantic_workers,queue_size=args.queue_size), handler_cancellation=True)
        await runner.setup()
        site = web.TCPSite(runner,'127.0.0.1',0)
        await site.start()
        url='http://127.0.0.1:'+str(runner.addresses[0][1])
    if not token or not url:
        raise ValueError('provide --url and CDM_TURNGUARD_SERVICE_TOKEN, or --synthetic')
    try:
        async with aiohttp.ClientSession() as client:
            async with client.get(url+'/ready',timeout=aiohttp.ClientTimeout(total=5)) as response:
                if response.status != 200: raise RuntimeError('service_not_ready')
                identity=await response.json()
        report={'mode':'SYNTHETIC_SCHEDULER_ONLY' if args.synthetic else 'REAL_MODEL_HTTP_SYNTHETIC_INPUT',
                'created_at':datetime.now(timezone.utc).isoformat(), 'platform':platform.platform(),
                'service_identity':identity, 'audio':'3 seconds zero PCM16 16kHz; not conversation quality evidence',
                'cadence':{'acoustic_ms':100, 'semantic_ms':1000}, 'levels':[]}
        if args.synthetic:
            report['synthetic_delay_ms']={'acoustic':args.acoustic_ms, 'semantic':args.semantic_ms}
        for count in args.sessions:
            result=await load_level(url,token,count,args.seconds)
            report['levels'].append(result)
            print(json.dumps({k:v for k,v in result.items() if k!='service_metrics'}),flush=True)
        if args.synthetic: report['model_starts']=sum(m.starts for m in models)
        args.output.parent.mkdir(parents=True,exist_ok=True)
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    finally:
        if runner: await runner.cleanup()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url')
    parser.add_argument('--synthetic',action='store_true')
    parser.add_argument('--sessions',type=lambda x:[int(v) for v in x.split(',')],default=[1,5,10,20])
    parser.add_argument('--seconds',type=float,default=10)
    parser.add_argument('--acoustic-ms',type=float,default=8)
    parser.add_argument('--semantic-ms',type=float,default=80)
    parser.add_argument('--acoustic-workers',type=int,default=2)
    parser.add_argument('--semantic-workers',type=int,default=1)
    parser.add_argument('--queue-size',type=int,default=8)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    if not 1 <= args.seconds <= 600 or not args.sessions or any(not 1 <= n <= 200 for n in args.sessions):
        parser.error('duration must be 1..600 seconds and sessions 1..200')
    if args.synthetic and args.url: parser.error('--synthetic and --url are mutually exclusive')
    asyncio.run(main(args))
