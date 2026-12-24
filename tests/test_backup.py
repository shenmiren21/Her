from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from backup import snapshot
from history_store import HistoryStore


class SnapshotTests(TestCase):
    def test_copy_and_restore_without_overwriting(self):
        with TemporaryDirectory() as d:
            src, backup, restored = (Path(d) / f'{name}.sqlite' for name in ('db', 'copy', 'restored'))
            store = HistoryStore(src)
            store.save('synthetic', '测试', 'ok', 0)
            before = store.history()
            self.assertEqual(snapshot(src, backup), 1)
            store.save('new', 'next', 'ok', 1)
            with self.assertRaises(FileExistsError):
                snapshot(src, backup)
            self.assertEqual(snapshot(backup, restored), 1)
            self.assertEqual(HistoryStore(restored).history(), before)
            self.assertEqual(len(store.history()), 2)

    def test_restore_contact_data(self):
        with TemporaryDirectory() as d:
            src, dest = Path(d) / 'new.db', Path(d) / 'backup.db'
            store = HistoryStore(src, reuse_writer=True)
            cid = store.create_contact('test')['id']
            eid = store.save('key', 'test-a', 'ok', 0, cid)
            store.feedback(cid, eid, 'feedback')
            store.change_memory(cid, 'fact')
            try:
                self.assertEqual(snapshot(src, dest), 1)
            finally:
                store.close()
            restored = HistoryStore(dest)
            self.assertEqual(restored.contacts(), store.contacts())
            self.assertEqual(restored.history(), [])
            self.assertEqual(restored.history(cid), store.history(cid))
            self.assertEqual(restored.memories(cid), store.memories(cid))
