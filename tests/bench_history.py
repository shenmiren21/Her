"""Run from the project root with python tests/bench_history.py. No model calls."""
import sqlite3
import statistics
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from history_store import HistoryStore


def measure(fn):
    for _ in range(10):
        fn()
    samples = []
    for _ in range(150):
        start = perf_counter()
        fn()
        samples.append((perf_counter() - start) * 1000)
    return statistics.median(samples), sorted(samples)[142]


def benchmark(path, size):
    store = HistoryStore(path, reuse_writer=True)
    store.history()
    with closing(sqlite3.connect(path)) as db, db:
        db.executemany('INSERT INTO exchanges(question,answer) VALUES (?,?)',
                       [(str(i) + '问'*size, '答'*size) for i in range(100)])

    def legacy():
        with closing(sqlite3.connect(path)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute('SELECT id,question,answer,created FROM exchanges ORDER BY id DESC LIMIT 50').fetchall()
            return [dict(row) for row in reversed(rows)][-6:]

    def current():
        return store.context('new-request')[1]

    # Match the running service after its first write. Both queries share the same WAL state.
    try:
        store.create_contact('benchmark')
        assert current() == [{k: r[k] for k in ('id', 'question', 'answer')} for r in legacy()]
        old, new = measure(legacy), measure(current)
    finally:
        store.close()
    print(f'{size} chars | median / P95 ms | old {old[0]:.3f} / {old[1]:.3f} | '
          f'new {new[0]:.3f} / {new[1]:.3f} | median ratio {old[0]/new[0]:.2f}x')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder:
        for n in (100, 10000):
            benchmark(Path(folder) / f'{n}.sqlite', n)
