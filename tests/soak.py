"""Offline soak: python tests/soak.py [--seconds 60]. Requires Python 3.11+."""
import argparse
import asyncio
import gc
import json
import math
import os
import sqlite3
import sys
import tempfile
import tracemalloc
from contextlib import aclosing, closing
from pathlib import Path
from time import monotonic
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from model_client import ModelClient


def check(condition, detail):
    if not condition:
        raise AssertionError(detail)


class MockStream(httpx.AsyncByteStream):
    def __init__(self, provider, text, mode):
        self.provider, self.text, self.mode = provider, text, mode
        provider.opened += 1

    async def __aiter__(self):
        for content in ('reply:', self.text):
            event = {'choices': [{'delta': {'content': content}}]}
            yield f'data: {json.dumps(event)}\n\n'.encode()
            if self.mode == 'cancel':
                # Cancel during the next read, after a partial delta was delivered.
                asyncio.current_task().cancel()
            await asyncio.sleep(0)
            if self.mode == 'fail':
                raise httpx.ReadError('injected disconnect')
        yield b'data: [DONE]\n\n'

    async def aclose(self):
        self.provider.closed += 1


class Provider:
    opened = closed = 0
    mode = 'normal'

    async def __call__(self, request):
        messages = json.loads(request.content)['messages']
        text = messages[-1]['content'].rsplit('本次问题\n', 1)[-1]
        owner = text.partition('/')[0] + '/'
        for message in messages[:-1]:
            if message['role'] in ('user', 'assistant'):
                check(message['content'].removeprefix('reply:').startswith(owner), 'mixed model context')
        return httpx.Response(200, headers={'content-type': 'text/event-stream'},
                              stream=MockStream(self, text, self.mode))


async def send(session, item, replay=False):
    async with aclosing(app.exchange(session, item, True)) as stream:
        events = [event async for event in stream]
    answer = 'reply:' + item.text
    check(events and events[-1]['saved'] and events[-1]['answer'] == answer, f'wrong result: {events[-1:]}, metrics={session.metrics.counts}')
    check(''.join(e['delta'] for e in events[:-1]) == ('' if replay else answer), 'wrong deltas')
    return events[-1]['id']


def clean(session, provider):
    check(not session.writing and not session.active and not session.pending and not session.expiry, 'leaked session state')
    check(provider.opened == provider.closed, 'unclosed model response')
    check(not session.batch.queue and session.batch.timer is None, 'unflushed writes')


def verify(session, db_path, ids, rounds):
    for cid in ids:
        rows = session.store.history(cid)
        check(rows, 'empty history')
        for row in rows:
            check(row['question'].startswith(f'c{cid}/') and row['answer'] == 'reply:' + row['question'],
                  'mixed contact history')
    with closing(sqlite3.connect(db_path)) as db:
        check(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)], 'integrity check failed')
        check(not db.execute('PRAGMA foreign_key_check').fetchall(), 'foreign key check failed')
        # history() exposes only the latest 50 rows. Check every persisted round too.
        for cid, question, answer in db.execute('SELECT contact_id, question, answer FROM exchanges'):
            check(cid in ids and question.startswith(f'c{cid}/') and answer == 'reply:' + question,
                  'mixed persisted row')
        counts = db.execute('SELECT count(*), count(DISTINCT request_id) FROM exchanges').fetchone()
        check(counts == (rounds * 6, rounds * 6), f'unexpected row/request totals {counts}')
        links = db.execute('''SELECT l.contact_id,e.contact_id,s.contact_id,m.contact_id
                              FROM source_links l
                              LEFT JOIN exchanges e ON e.id=l.target_id
                              LEFT JOIN contact_sources s ON s.id=l.source_id
                              LEFT JOIN source_messages m ON m.id=l.message_id''').fetchall()
        check(len(links) == rounds * 12, f'unexpected source link count {len(links)}')
        check(all(row[0] in ids and all(value == row[0] for value in row) for row in links),
              'mixed source ownership')
    for cid in ids:
        check(session.store.sources(cid)[0]['message_count'] == 2, 'missing imported context')


async def exercise(session, provider, ids, n):
    def message(cid, kind):
        return app.Message(text=f'c{cid}/{n}/{kind}', temporary=False, contact_id=cid, request_id=uuid4())

    batch = [message(cid, 'parallel') for cid in ids]
    async with asyncio.TaskGroup() as group:
        tasks = [group.create_task(send(session, item)) for item in batch]
    check(len({t.result() for t in tasks}) == 4, 'duplicate row ids')
    clean(session, provider)
    for i, mode in enumerate(('cancel', 'fail')):
        item = message(ids[(n + i) % 4], mode)
        provider.mode = mode
        task = asyncio.create_task(send(session, item))
        try:
            await task
        except asyncio.CancelledError:
            if mode != 'cancel' or asyncio.current_task().cancelling():
                raise
        except HTTPException as exc:
            if mode != 'fail' or exc.status_code != 502:
                raise
        else:
            raise AssertionError(f'{mode} unexpectedly succeeded')
        finally:
            provider.mode = 'normal'
        clean(session, provider)
        calls = provider.opened
        row = await send(session, item)
        check(await send(session, item, replay=True) == row, 'replay created a new row')
        check(provider.opened == calls + 1, 'recovery or replay call count')
        clean(session, provider)


async def soak(path, seconds):
    provider = Provider()
    session = app.Session()
    await session.model.aclose()
    session.model = ModelClient(transport=httpx.MockTransport(provider))
    try:
        ids = [session.store.create_contact(f'soak-{i}')['id'] for i in range(4)]
        check(len(set(ids)) == 4, 'duplicate contacts')
        for cid in ids:
            session.store.import_source(cid, 'chat', f'soak-source-{cid}',
                                        f'2026-11-01 10:00 我：c{cid}/context\n'
                                        f'2026-11-01 10:01 对方：c{cid}/reply')
        started = monotonic()
        initial_size = path.stat().st_size
        tracemalloc.start()
        baseline = None
        rounds = 0
        interval = min(10, seconds / 4)
        report_at = interval
        while True:
            async with asyncio.timeout(20):
                await exercise(session, provider, ids, rounds)
            rounds += 1
            elapsed = monotonic() - started
            if rounds == 1 or elapsed >= report_at or elapsed >= seconds:
                gc.collect()
                current, peak = tracemalloc.get_traced_memory()
                if baseline is None:
                    baseline = current
                total = sum(f.stat().st_size for f in path.parent.glob(path.name + '*'))
                print(f'{elapsed:.2f}s rounds={rounds} rows={rounds * 6} streams={provider.closed} '
                      f'heap_B={current} delta_B={current-baseline:+d} peak_B={peak} '
                      f'db_files_B={total} growth_B={total-initial_size:+d}', flush=True)
                report_at = elapsed + interval
            if elapsed >= seconds:
                break
        verify(session, path, ids, rounds)
    finally:
        tracemalloc.stop()
        await session.batch.drain()
        session.store.close()
        await session.model.aclose()
    clean(session, provider)
    print(session.metrics.snapshot())
    check(all(client.is_closed for client in session.model._pools.values()), 'unclosed client')
    print(f'PASS concurrent={4*rounds} cancelled={rounds} failures={rounds} '
          f'recoveries={2*rounds} replays={2*rounds} integrity=ok')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', type=float, default=60)
    duration = parser.parse_args().seconds
    if not math.isfinite(duration) or duration <= 0:
        parser.error('--seconds must be finite and positive')
    with tempfile.TemporaryDirectory(prefix='her-soak-') as folder:
        db_path = Path(folder) / 'soak.sqlite'
        with patch.dict(os.environ, HER_DB=str(db_path), HER_BASE_URL='https://offline.invalid/v1',
                        HER_MODEL='offline', HER_API_KEY=''):
            asyncio.run(soak(db_path, duration))
