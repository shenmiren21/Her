import asyncio
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app import prompt
from history_store import HistoryChanged, HistoryStore
from metrics import Metrics
from write_batch import WriteBatch


class BatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'test.sqlite'
        self.store = HistoryStore(path, reuse_writer=True)
        self.addCleanup(self.store.close)
        self.batch = WriteBatch(self.store, Metrics())
        self.addAsyncCleanup(self.batch.drain)
        self.ids = [self.store.create_contact(n)['id'] for n in ('甲', '乙')]
        self.entries = [('key', str(cid), 'answer', 0, cid, 0) for cid in self.ids]

    async def pair(self):
        return await asyncio.gather(*(self.batch.submit(entry, 2) for entry in self.entries),
                                    return_exceptions=True)

    async def test_conflict_does_not_block_peer(self):
        a, b = self.ids
        self.store.change_memory(a, 'updated')
        conflict, saved = await self.pair()
        self.assertIsInstance(conflict, HistoryChanged)
        self.assertEqual(self.store.history(a), [])
        self.assertEqual(self.store.history(b)[0]['id'], saved)
        self.assertEqual(self.batch.metrics.counts['group_commits'], 1)

    async def test_database_error_rolls_back_every_row(self):
        insert = self.store._insert
        def fail_second(db, *args):
            if args[4] == self.ids[1]:
                raise sqlite3.OperationalError('injected write failure')
            return insert(db, *args)
        with patch.object(self.store, '_insert', fail_second):
            self.assertTrue(all(isinstance(e, sqlite3.OperationalError) for e in await self.pair()))
        self.assertTrue(all(not self.store.history(cid) for cid in self.ids))
        self.assertEqual(await self.pair(), [1, 2])
        self.assertEqual(await self.pair(), [1, 2])

    async def test_waiting_cancel_and_slow_peer(self):
        task = asyncio.create_task(self.batch.submit(self.entries[0], 2))
        await asyncio.sleep(0)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        await self.batch.drain()
        self.assertFalse(self.store.history(self.ids[0]))
        self.assertEqual(await asyncio.wait_for(self.batch.submit(self.entries[1], 2), 3), 1)


class RetrievalTests(unittest.TestCase):
    def test_compact_prefers_relevant_old_fact_and_keeps_turns(self):
        notes = [{'text': f'recent-{i}'} for i in range(11)] + [{'text': '海鲜过敏'}]
        rows = [{'question': str(i), 'answer': 'ok'} for i in range(6)]
        messages = prompt('海鲜可以吃吗', rows, notes, True)
        self.assertEqual([m['content'] for m in messages[1:-1:2]], ['3', '4', '5'])
        last = messages[-1]['content']
        self.assertIn('海鲜过敏', last)
        self.assertIn('recent-0', last)
        self.assertEqual(last.count('recent-'), 3)
        self.assertEqual(prompt('你好', rows, notes)[-1]['content'].count('recent-'), 11)
        self.assertEqual(len(prompt('x', [{'question': 'y', 'answer': 'z' * 16000}], notes, True)), 2)
