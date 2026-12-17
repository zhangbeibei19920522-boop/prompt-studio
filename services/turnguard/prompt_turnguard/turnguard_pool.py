"""Bounded, session-fair admission to already warmed sequential model processes."""
from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass, field
from time import perf_counter as monotonic
from typing import Any, Callable


@dataclass
class Work:
    session: str
    payload: dict
    deadline: float
    enqueued: float
    result: asyncio.Future
    running: bool = False
    started: asyncio.Event = field(default_factory=asyncio.Event)


class InferencePool:
    def __init__(self, lane: str, factory: Callable, *, workers: int, queue_size: int,
                 observe: Callable | None = None):
        if not 1 <= workers <= 32 or not 1 <= queue_size <= 256:
            raise ValueError('invalid_pool_capacity')
        self.lane, self.factory = lane, factory
        self.capacity, self.queue_size = workers, queue_size
        self.observe = observe or (lambda *args: None)
        self.queue: deque[Work] = deque()
        self.sessions: set[str] = set()
        self.wakeup = asyncio.Event()
        self.tasks: list[asyncio.Task] = []
        self.models: list[Any] = []
        self.warmed = 0
        self.active = 0
        self.closed = False

    @property
    def ready(self):
        return (not self.closed and self.warmed == self.capacity
                and all(self._healthy(model) for model in self.models))

    @staticmethod
    def _healthy(model):
        if getattr(model, 'closed', False):
            return False
        if hasattr(model, 'process'):
            return model.process is not None and model.process.returncode is None
        return True

    async def start(self):
        if self.closed or self.models:
            raise RuntimeError('pool_already_started')
        self.models = [self.factory() for _ in range(self.capacity)]
        try:
            async with asyncio.TaskGroup() as group:
                for model in self.models:
                    group.create_task(self._warm(model))
        except BaseException:
            await self.close()
            raise
        self.warmed = self.capacity
        self.tasks = [asyncio.create_task(self._run(i)) for i in range(self.capacity)]

    async def _warm(self, model):
        began = monotonic()
        await model.start()
        self.observe(self.lane, 'load', monotonic() - began)

    async def submit(self, session: str, payload: dict, *, timeout: float):
        if not self.ready:
            return {'status': 'UNAVAILABLE'}
        if session in self.sessions or len(self.queue) >= self.queue_size:
            return {'status': 'BUSY'}
        if timeout <= 0:
            return {'status': 'TIMEOUT'}
        now = monotonic()
        work = Work(session, payload, now + timeout, now, asyncio.get_running_loop().create_future())
        self.sessions.add(session)
        self.queue.append(work)
        self.wakeup.set()
        try:
            # Small queues protect real-time utility, not just memory usage.
            max_queue_wait = .05 if self.lane == 'acoustic' else .1
            queue_budget = min(timeout, max_queue_wait)
            try:
                async with asyncio.timeout(queue_budget):
                    await work.started.wait()
            except TimeoutError:
                return {'status': 'TIMEOUT' if timeout <= max_queue_wait else 'BUSY'}
            async with asyncio.timeout(max(0, work.deadline - monotonic())):
                return await asyncio.shield(work.result)
        except TimeoutError:
            return {'status': 'TIMEOUT'}
        finally:
            if not work.result.done():
                work.result.cancel()
            if not work.running:
                # Cancellation frees queued bytes immediately. A running model
                # stays owned by its worker until completion or forced shutdown.
                try:
                    self.queue.remove(work)
                except ValueError:
                    pass
                self.sessions.discard(session)

    async def _replace(self, index):
        self.warmed -= 1
        await self.models[index].close()
        while not self.closed:
            model = self.factory()
            self.models[index] = model
            try:
                await self._warm(model)
                self.warmed += 1
                return
            except asyncio.CancelledError:
                raise
            except Exception:
                await model.close()
                await asyncio.sleep(2)

    async def _run(self, index):
        while not self.closed:
            if not self._healthy(self.models[index]):
                await self._replace(index)
            try:
                async with asyncio.timeout(.25):
                    await self.wakeup.wait()
            except TimeoutError:
                continue
            if not self.queue:
                self.wakeup.clear()
                continue
            work = self.queue.popleft()
            work.running = True
            work.started.set()
            if not self.queue:
                self.wakeup.clear()
            began = monotonic()
            failed = False
            self.active += 1
            try:
                if work.result.cancelled() or began >= work.deadline:
                    result = {'status': 'TIMEOUT'}
                else:
                    self.observe(self.lane, 'queue', began - work.enqueued)
                    try:
                        # Request expiry drops its result, not a healthy model.
                        # Keep ownership until IPC completes; only a separate
                        # hard execution timeout quarantines/replaces the process.
                        hard_timeout = 1.0 if self.lane == 'acoustic' else 2.0
                        async with asyncio.timeout(hard_timeout):
                            result = await self.models[index].score(work.payload, timeout=hard_timeout)
                        failed = not self._healthy(self.models[index])
                    except TimeoutError:
                        failed = True
                        result = {'status': 'TIMEOUT'}
                    except Exception:
                        failed = True
                        result = {'status': 'ERROR'}
                    self.observe(self.lane, 'inference', monotonic() - began)
                if not work.result.done():
                    work.result.set_result(result)
            finally:
                self.active -= 1
                self.sessions.discard(work.session)
                # Prevent a caller waiting forever if shutdown cancelled a worker.
                if not work.result.done():
                    work.result.set_result({'status': 'UNAVAILABLE'})
            if failed and not self.closed:
                await self._replace(index)

    async def close(self):
        if self.closed:
            return
        self.closed = True
        for work in self.queue:
            if not work.result.done():
                work.result.set_result({'status': 'UNAVAILABLE'})
            work.started.set()
        self.queue.clear()
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        await asyncio.gather(*(model.close() for model in self.models), return_exceptions=True)
        self.warmed = 0
