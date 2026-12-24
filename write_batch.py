"""Coalesce simultaneous completions on the single ASGI event loop."""
import asyncio

from history_store import HistoryChanged


class WriteBatch:
    def __init__(self, store, metrics):
        self.store = store
        self.metrics = metrics
        self.queue = []
        self.timer = None
        self.tasks = set()

    async def submit(self, args, writers):
        if writers <= 1 and not self.queue and not self.tasks:
            return await asyncio.to_thread(self.store.save, *args)
        loop = asyncio.get_running_loop()
        done = loop.create_future()
        self.queue.append((args, done))
        if not self.tasks:
            if len(self.queue) >= writers:
                self.flush()
            elif self.timer is None:
                self.timer = loop.call_later(0.016, self.flush)
        row_id = await done
        if row_id is None:
            raise HistoryChanged
        return row_id

    def flush(self):
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        batch = [(args, done) for args, done in self.queue if not done.cancelled()]
        self.queue.clear()
        if batch:
            task = asyncio.create_task(self._commit(batch))
            self.tasks.add(task)
            task.add_done_callback(self._next)

    def _next(self, task):
        self.tasks.discard(task)
        if self.queue:
            self.flush()

    async def _commit(self, batch):
        try:
            rows = await asyncio.to_thread(self.store.save_many, [args for args, _ in batch])
            if len(batch) > 1:
                self.metrics.counts['group_commits'] += 1
                self.metrics.counts['group_entries'] += len(batch)
        except Exception as exc:
            for _, done in batch:
                if not done.done():
                    done.set_exception(exc)
            return
        for (_, done), row in zip(batch, rows, strict=True):
            if not done.done():
                done.set_result(row)

    async def drain(self):
        if not self.tasks:
            self.flush()
        while self.tasks:
            await asyncio.gather(*self.tasks)
