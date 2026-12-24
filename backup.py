"""Create or restore a verified HER SQLite snapshot into a NEW file only."""
import argparse
import sqlite3
from contextlib import closing
from pathlib import Path
from time import monotonic


def snapshot(source: Path, destination: Path):
    with closing(sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)) as src:
        src.execute('SELECT id,question,answer,created FROM exchanges LIMIT 0')
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.touch(exist_ok=False)
        try:
            with closing(sqlite3.connect(destination)) as target:
                last_progress = monotonic()

                def check_progress(status, remaining, total):
                    nonlocal last_progress
                    if status in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                        if monotonic() - last_progress >= 10:
                            raise TimeoutError('Snapshot blocked by another writer')
                    else:
                        last_progress = monotonic()

                src.backup(target, pages=128, progress=check_progress)
                if target.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                    raise sqlite3.DatabaseError('SQLite integrity check failed')
                return target.execute('SELECT count(*) FROM exchanges').fetchone()[0]
        except BaseException:
            destination.unlink(missing_ok=True)
            raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    print('Verified exchanges:', snapshot(args.source, args.destination))
