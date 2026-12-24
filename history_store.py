"""SQLite operations for contact-scoped conversation and source data.

Never hold a lock during inference. Raw chat archives are stored once per contact;
normalized messages and provenance links let all modules read the same source data.
"""
import hashlib
import json
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Lock

from chat_import import parse_chat

SCHEMA_VERSION = 17
CONTEXT_MESSAGE_LIMIT = 300
MAX_CONTEXT_MESSAGE_CHARS = 4000

_SOURCE_SQL = '''SELECT s.id,s.contact_id,s.kind,s.title,s.content_hash,s.revision,
    s.created,s.updated,substr(s.raw_text,1,240) AS preview,count(m.id) AS message_count
    FROM contact_sources s LEFT JOIN source_messages m ON m.source_id=s.id'''


class HistoryChanged(Exception):
    pass


class MissingRecord(Exception):
    pass


class ContactExists(Exception):
    pass


class StaleContact(Exception):
    pass


class DuplicateSource(Exception):
    pass


def text_digest(text):
    normalized = text.replace('\r\n', '\n').replace('\r', '\n').strip()
    return hashlib.sha256(normalized.encode('utf-8')).hexdigest()


def _normalize_aliases(aliases):
    result = []
    seen = set()
    for value in aliases or ():
        if not isinstance(value, str):
            raise ValueError('invalid aliases')
        clean = value.strip()
        if clean and clean not in seen:
            seen.add(clean)
            result.append(clean)
    return result


def _aliases(raw):
    try:
        value = json.loads(raw or '[]')
    except (TypeError, ValueError):
        return []
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def _contact(row):
    return {
        'id': row['id'], 'name': row['name'], 'aliases': _aliases(row['aliases']),
        'relation': row['relation'], 'notes': row['notes'], 'revision': row['revision'],
    }


def _source(row):
    preview = ' '.join((row['preview'] or '').split())[:120]
    return {
        'id': row['id'], 'contact_id': row['contact_id'], 'kind': row['kind'],
        'title': row['title'], 'preview': preview, 'content_hash': row['content_hash'],
        'revision': row['revision'], 'created': row['created'], 'updated': row['updated'],
        'message_count': row['message_count'],
    }


class HistoryStore:
    def __init__(self, path, *, reuse_writer=False):
        self._reuse_writer = reuse_writer
        self._closed = False
        self._connection = None
        self.path = Path(path)
        self._ready = False
        self._init_lock = Lock()
        self._writer = Lock()
        self._reader = Lock()
        self._read_connection = None

    def _connect(self, *, shared=False):
        if not self._ready:
            with self._init_lock:
                if not self._ready:
                    self._initialize()
                    self._ready = True
        db = sqlite3.connect(self.path.as_uri() + '?mode=rw', uri=True, timeout=0.35,
                             check_same_thread=not shared)
        db.row_factory = sqlite3.Row
        return db

    @contextmanager
    def _write(self):
        # Serialize short transactions. The service keeps one writer open so SQLite
        # need not rebuild the WAL index and checkpoint after each request.
        with self._writer:
            if not self._reuse_writer or self._closed:
                with closing(self._connect()) as db, db:
                    yield db
                return
            if self._connection is None:
                self._connection = self._connect(shared=True)
            with self._connection as db:
                yield db

    @contextmanager
    def _snapshot(self):
        # One short, read-only snapshot per inference. Always release the WAL snapshot
        # before the model runs. Independent of the write lock and disk sync.
        if not self._reuse_writer or self._closed:
            with closing(self._connect()) as db, db:
                yield db
            return
        with self._reader:
            if self._read_connection is None:
                self._read_connection = self._connect(shared=True)
                self._read_connection.execute('PRAGMA query_only=ON')
            with self._read_connection as db:
                yield db

    def close(self):
        with self._reader:
            if self._read_connection is not None:
                self._read_connection.close()
                self._read_connection = None
        with self._writer:
            if self._connection is not None:
                self._connection.close()
                self._connection = None
        self._closed = True

    def _initialize(self):
        self.path = self.path.resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=0.35)) as db, db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('BEGIN IMMEDIATE')
            version = db.execute('PRAGMA user_version').fetchone()[0]
            tables = db.execute(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchone()[0]
            if version == 0 and tables == 0:
                self._create_schema(db)
                db.execute(f'PRAGMA user_version={SCHEMA_VERSION}')
            elif version != SCHEMA_VERSION:
                raise RuntimeError(
                    f'database schema {version} is not current ({SCHEMA_VERSION}); '
                    'use a new HER_DB or delete the old database'
                )

    @staticmethod
    def _create_schema(db):
        db.execute("""CREATE TABLE contacts (
            id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0,
            aliases TEXT NOT NULL DEFAULT '[]',
            relation TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '')""")
        db.execute("INSERT INTO contacts(id,name) VALUES (0,'未分组')")
        db.execute("""CREATE TABLE exchanges (
            id INTEGER PRIMARY KEY, question TEXT NOT NULL, answer TEXT NOT NULL,
            created TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL, request_id TEXT,
            contact_id INTEGER NOT NULL DEFAULT 0, feedback TEXT,
            context_stale INTEGER NOT NULL DEFAULT 0,
            request_digest TEXT NOT NULL DEFAULT '')""")
        db.execute('CREATE UNIQUE INDEX scoped_request ON exchanges(contact_id,request_id)')
        db.execute('CREATE INDEX scoped_history ON exchanges(contact_id,id)')
        db.execute("""CREATE TABLE memories (
            id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL, text TEXT NOT NULL)""")
        db.execute('CREATE INDEX scoped_memory ON memories(contact_id,id)')
        db.execute("""CREATE TABLE contact_sources (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contact_id INTEGER NOT NULL,
            kind TEXT NOT NULL DEFAULT 'chat',
            title TEXT NOT NULL DEFAULT '',
            raw_text TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 1,
            created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(contact_id,kind,content_hash))""")
        db.execute('CREATE INDEX scoped_source ON contact_sources(contact_id,id)')
        db.execute("""CREATE TABLE source_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contact_id INTEGER NOT NULL,
            source_id INTEGER NOT NULL,
            ordinal INTEGER NOT NULL,
            speaker TEXT NOT NULL DEFAULT '',
            sender TEXT NOT NULL DEFAULT 'unknown'
                CHECK(sender IN ('me','them','unknown')),
            sent_at TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            UNIQUE(source_id,ordinal))""")
        db.execute('CREATE INDEX scoped_message ON source_messages(contact_id,id)')
        db.execute('CREATE INDEX source_message_order ON source_messages(source_id,ordinal)')
        db.execute("""CREATE TABLE source_links (
            contact_id INTEGER NOT NULL,
            source_id INTEGER NOT NULL,
            message_id INTEGER NOT NULL DEFAULT 0,
            target_type TEXT NOT NULL,
            target_id INTEGER NOT NULL,
            PRIMARY KEY(target_type,target_id,source_id,message_id))""")
        db.execute('CREATE INDEX scoped_link_source ON source_links(contact_id,source_id)')
        db.execute('CREATE INDEX scoped_link_target ON source_links(contact_id,target_type,target_id)')

    @staticmethod
    def _revision(db, cid):
        row = db.execute('SELECT revision FROM contacts WHERE id=?', (cid,)).fetchone()
        if not row:
            raise MissingRecord
        return row[0]

    @staticmethod
    def _contact_row(db, cid):
        row = db.execute(
            'SELECT id,name,aliases,relation,notes,revision FROM contacts WHERE id=?', (cid,)
        ).fetchone()
        if not row:
            raise MissingRecord
        return _contact(row)

    @staticmethod
    def _bump_revision(db, cid):
        cursor = db.execute('UPDATE contacts SET revision=revision+1 WHERE id=?', (cid,))
        if not cursor.rowcount:
            raise MissingRecord

    def contacts(self):
        # Low-frequency listing uses a short connection so calling it after close()
        # cannot leave a reused handle open on Windows.
        with closing(self._connect()) as db:
            return [_contact(row) for row in db.execute(
                'SELECT id,name,aliases,relation,notes,revision FROM contacts ORDER BY id'
            )]

    def contact(self, cid):
        with self._snapshot() as db:
            return self._contact_row(db, cid)

    def create_contact(self, name, aliases=(), relation='', notes=''):
        stored_aliases = json.dumps(_normalize_aliases(aliases), ensure_ascii=False)
        try:
            with self._write() as db:
                cursor = db.execute(
                    'INSERT INTO contacts(name,aliases,relation,notes) VALUES (?,?,?,?)',
                    (name, stored_aliases, relation or '', notes or ''),
                )
                return self._contact_row(db, cursor.lastrowid)
        except sqlite3.IntegrityError:
            raise ContactExists from None

    def update_contact(self, cid, *, name=None, aliases=None, relation=None, notes=None,
                       expected_revision=None):
        try:
            with self._write() as db:
                current = self._contact_row(db, cid)
                if expected_revision is not None and current['revision'] != expected_revision:
                    raise StaleContact
                updates = {}
                if name is not None and name != current['name']:
                    updates['name'] = name
                if aliases is not None:
                    normalized = _normalize_aliases(aliases)
                    if normalized != current['aliases']:
                        updates['aliases'] = json.dumps(normalized, ensure_ascii=False)
                if relation is not None and relation != current['relation']:
                    updates['relation'] = relation
                if notes is not None and notes != current['notes']:
                    updates['notes'] = notes
                if not updates:
                    return current
                assignments = ','.join(f'{column}=?' for column in updates)
                db.execute(
                    f'UPDATE contacts SET {assignments}, revision=revision+1 WHERE id=?',
                    (*updates.values(), cid),
                )
                return self._contact_row(db, cid)
        except sqlite3.IntegrityError:
            raise ContactExists from None

    @staticmethod
    def _memories(db, cid):
        return [dict(r) for r in db.execute(
            'SELECT id,text FROM memories WHERE contact_id=? ORDER BY id DESC', (cid,))]

    def memories(self, cid):
        with self._snapshot() as db:
            self._revision(db, cid)
            return self._memories(db, cid)

    def change_memory(self, cid, text=None, memory_id=None):
        with self._write() as db:
            if not cid or not db.execute('UPDATE contacts SET revision=revision+1 WHERE id=?', (cid,)).rowcount:
                raise MissingRecord
            if memory_id is not None:
                if not db.execute('DELETE FROM memories WHERE contact_id=? AND id=?', (cid, memory_id)).rowcount:
                    raise MissingRecord
                return {'deleted': True}
            if len(self._memories(db, cid)) >= 12:
                raise ValueError('每位联系人最多保留 12 条记忆，请先删除旧记忆。')
            cur = db.execute('INSERT INTO memories(contact_id,text) VALUES (?,?)', (cid, text))
            return {'id': cur.lastrowid, 'text': text}

    def feedback(self, cid, eid, text):
        with self._write() as db:
            if not cid or not db.execute('UPDATE exchanges SET feedback=? WHERE contact_id=? AND id=?',
                                         (text, cid, eid)).rowcount:
                raise MissingRecord
            return {'feedback': text}

    def history(self, cid=0):
        with self._snapshot() as db:
            self._revision(db, cid)
            rows = db.execute('''SELECT id,question,answer,created,feedback,context_stale
                                 FROM exchanges WHERE contact_id=? ORDER BY id DESC LIMIT 50''', (cid,))
            result = []
            for row in reversed(rows.fetchall()):
                item = dict(row)
                item['stale'] = bool(item.pop('context_stale'))
                result.append(item)
            return result

    @staticmethod
    def _existing(db, key, cid):
        row = db.execute('''SELECT id,question,answer,request_digest FROM exchanges
                             WHERE contact_id=? AND request_id=?''', (cid, key)).fetchone()
        return dict(row) if row else None

    def context(self, key, cid=0):
        return self.inference(key, cid)[:2]

    @staticmethod
    def _context_messages(db, cid):
        rows = db.execute('''SELECT m.id,m.source_id,m.ordinal,m.speaker,m.sender,m.sent_at,
            CASE WHEN length(m.content)>? THEN substr(m.content,1,?) || '…' ELSE m.content END AS content
            FROM source_messages m JOIN contact_sources s
              ON s.id=m.source_id AND s.contact_id=m.contact_id
            WHERE m.contact_id=? ORDER BY m.id DESC LIMIT ?''',
            (MAX_CONTEXT_MESSAGE_CHARS, MAX_CONTEXT_MESSAGE_CHARS, cid, CONTEXT_MESSAGE_LIMIT)).fetchall()
        return [dict(row) for row in reversed(rows)]

    def inference(self, key, cid):
        with self._snapshot() as db:
            db.execute('BEGIN')
            revision = self._revision(db, cid)
            previous = self._existing(db, key, cid)
            if previous:
                return previous, [], [], revision, None, [], 0
            recent = db.execute('''SELECT id,question,answer,context_stale FROM exchanges
                                   WHERE contact_id=? ORDER BY id DESC LIMIT 20''', (cid,)).fetchall()
            version = recent[0]['id'] if recent else 0
            rows = [dict(row) for row in recent if not row['context_stale']][:6][::-1]
            for row in rows:
                row.pop('context_stale', None)
            profile = self._contact_row(db, cid) if cid else None
            memories = self._memories(db, cid) if cid else []
            messages = self._context_messages(db, cid) if cid else []
            return None, rows, memories, revision, profile, messages, version

    def save(self, key, question, answer, expected_id, cid=0, revision=0, links=(),
             request_digest=''):
        with self._write() as db:
            db.execute('BEGIN IMMEDIATE')
            return self._insert(db, key, question, answer, expected_id, cid, revision,
                                links, request_digest)

    def save_many(self, entries):
        results = []
        with self._write() as db:
            db.execute('BEGIN IMMEDIATE')
            for args in entries:
                try:
                    results.append(self._insert(db, *args))
                except HistoryChanged:
                    # All conflict checks precede INSERT for this entry. Other contacts may still commit.
                    results.append(None)
        # Never acknowledge a row before the enclosing commit succeeds.
        return results

    def _insert(self, db, key, question, answer, expected_id, cid, revision, links=(),
                request_digest=''):
        previous = self._existing(db, key, cid)
        if previous:
            if previous['request_digest'] != request_digest or previous['answer'] != answer:
                raise HistoryChanged
            return previous['id']
        latest = db.execute('SELECT coalesce(max(id),0) FROM exchanges WHERE contact_id=?', (cid,)).fetchone()[0]
        if latest != expected_id or self._revision(db, cid) != revision:
            raise HistoryChanged
        cursor = db.execute(
            '''INSERT INTO exchanges(question,answer,request_id,contact_id,request_digest)
               VALUES (?,?,?,?,?)''',
            (question, answer, key, cid, request_digest),
        )
        row_id = cursor.lastrowid
        for source_id, message_id in links:
            if message_id == 0:
                exists = db.execute('SELECT 1 FROM contact_sources WHERE id=? AND contact_id=?',
                                    (source_id, cid)).fetchone()
            else:
                exists = db.execute('SELECT 1 FROM source_messages WHERE id=? AND source_id=? AND contact_id=?',
                                    (message_id, source_id, cid)).fetchone()
            if exists:
                db.execute('''INSERT OR IGNORE INTO source_links
                    (contact_id,source_id,message_id,target_type,target_id) VALUES (?,?,?,?,?)''',
                           (cid, source_id, message_id, 'exchange', row_id))
        return row_id

    def _source_row(self, db, sid, cid=None):
        sql = _SOURCE_SQL + ' WHERE s.id=?'
        params = [sid]
        if cid is not None:
            sql += ' AND s.contact_id=?'
            params.append(cid)
        sql += ' GROUP BY s.id'
        row = db.execute(sql, params).fetchone()
        if not row:
            raise MissingRecord
        return _source(row)

    def import_source(self, cid, kind, title, raw_text):
        if kind != 'chat':
            raise ValueError('unsupported source kind')
        parsed = parse_chat(raw_text)
        digest = text_digest(raw_text)
        clean_title = (title or '').strip() or '自动归档聊天记录'
        with self._write() as db:
            self._contact_row(db, cid)
            existing = db.execute(
                'SELECT id FROM contact_sources WHERE contact_id=? AND kind=? AND content_hash=?',
                (cid, kind, digest),
            ).fetchone()
            if existing:
                result = self._source_row(db, existing['id'], cid)
                result['duplicate'] = True
                result['contact_revision'] = self._revision(db, cid)
                return result
            cursor = db.execute(
                '''INSERT INTO contact_sources(contact_id,kind,title,raw_text,content_hash)
                   VALUES (?,?,?,?,?)''',
                (cid, kind, clean_title, raw_text, digest),
            )
            sid = cursor.lastrowid
            db.executemany('''INSERT INTO source_messages
                (contact_id,source_id,ordinal,speaker,sender,sent_at,content)
                VALUES (?,?,?,?,?,?,?)''',
                [(cid, sid, item['ordinal'], item['speaker'], item['sender'],
                  item['sent_at'], item['content']) for item in parsed])
            self._bump_revision(db, cid)
            result = self._source_row(db, sid, cid)
            result['duplicate'] = False
            result['contact_revision'] = self._revision(db, cid)
            return result

    def sources(self, cid):
        with self._snapshot() as db:
            self._revision(db, cid)
            rows = db.execute(_SOURCE_SQL + ' WHERE s.contact_id=? GROUP BY s.id ORDER BY s.id DESC',
                              (cid,)).fetchall()
            return [_source(row) for row in rows]

    def source(self, cid, sid):
        with self._snapshot() as db:
            db.execute('BEGIN')
            self._revision(db, cid)
            result = self._source_row(db, sid, cid)
            result['raw_text'] = db.execute(
                'SELECT raw_text FROM contact_sources WHERE id=? AND contact_id=?', (sid, cid)
            ).fetchone()['raw_text']
            return result

    def source_messages(self, cid, sid, limit=100, before_id=None):
        with self._snapshot() as db:
            self._revision(db, cid)
            if not db.execute('SELECT 1 FROM contact_sources WHERE id=? AND contact_id=?',
                              (sid, cid)).fetchone():
                raise MissingRecord
            sql = '''SELECT id,source_id,ordinal,speaker,sender,sent_at,content
                     FROM source_messages WHERE contact_id=? AND source_id=?'''
            params = [cid, sid]
            if before_id is not None:
                sql += ' AND id<?'
                params.append(before_id)
            sql += ' ORDER BY id DESC LIMIT ?'
            params.append(limit)
            rows = db.execute(sql, params).fetchall()
            return [dict(row) for row in reversed(rows)]

    def update_source(self, cid, sid, *, title=None, raw_text=None):
        parsed = parse_chat(raw_text) if raw_text is not None else None
        digest = text_digest(raw_text) if raw_text is not None else None
        with self._write() as db:
            self._contact_row(db, cid)
            row = db.execute(
                'SELECT id,kind,title,raw_text,content_hash FROM contact_sources WHERE id=? AND contact_id=?',
                (sid, cid),
            ).fetchone()
            if not row:
                raise MissingRecord
            new_title = row['title'] if title is None else title.strip()
            text_changed = raw_text is not None and digest != row['content_hash']
            if not text_changed and new_title == row['title']:
                return self._source_row(db, sid, cid)
            if text_changed:
                duplicate = db.execute(
                    '''SELECT 1 FROM contact_sources
                       WHERE contact_id=? AND kind=? AND content_hash=? AND id<>?''',
                    (cid, row['kind'], digest, sid),
                ).fetchone()
                if duplicate:
                    raise DuplicateSource
                linked = [item[0] for item in db.execute(
                    '''SELECT DISTINCT target_id FROM source_links
                       WHERE contact_id=? AND source_id=? AND target_type='exchange' ''',
                    (cid, sid),
                )]
                if linked:
                    db.executemany('UPDATE exchanges SET context_stale=1 WHERE contact_id=? AND id=?',
                                   [(cid, eid) for eid in linked])
                db.execute('DELETE FROM source_links WHERE contact_id=? AND source_id=?', (cid, sid))
                db.execute('DELETE FROM source_messages WHERE contact_id=? AND source_id=?', (cid, sid))
                db.executemany('''INSERT INTO source_messages
                    (contact_id,source_id,ordinal,speaker,sender,sent_at,content)
                    VALUES (?,?,?,?,?,?,?)''',
                    [(cid, sid, item['ordinal'], item['speaker'], item['sender'],
                      item['sent_at'], item['content']) for item in parsed])
                db.execute(
                    '''UPDATE contact_sources
                       SET title=?,raw_text=?,content_hash=?,revision=revision+1,updated=CURRENT_TIMESTAMP
                       WHERE id=? AND contact_id=?''',
                    (new_title, raw_text, digest, sid, cid),
                )
            else:
                db.execute(
                    '''UPDATE contact_sources
                       SET title=?,revision=revision+1,updated=CURRENT_TIMESTAMP
                       WHERE id=? AND contact_id=?''',
                    (new_title, sid, cid),
                )
            self._bump_revision(db, cid)
            return self._source_row(db, sid, cid)

    def delete_source(self, cid, sid):
        with self._write() as db:
            self._contact_row(db, cid)
            if not db.execute('SELECT 1 FROM contact_sources WHERE id=? AND contact_id=?',
                              (sid, cid)).fetchone():
                raise MissingRecord
            linked = [item[0] for item in db.execute(
                '''SELECT DISTINCT target_id FROM source_links
                   WHERE contact_id=? AND source_id=? AND target_type='exchange' ''',
                (cid, sid),
            )]
            if linked:
                db.executemany('UPDATE exchanges SET context_stale=1 WHERE contact_id=? AND id=?',
                               [(cid, eid) for eid in linked])
            db.execute('DELETE FROM source_links WHERE contact_id=? AND source_id=?', (cid, sid))
            removed = db.execute('DELETE FROM source_messages WHERE contact_id=? AND source_id=?',
                                 (cid, sid)).rowcount
            db.execute('DELETE FROM contact_sources WHERE id=? AND contact_id=?', (sid, cid))
            self._bump_revision(db, cid)
            return {'deleted': True, 'removed_messages': removed}

    def contact_bundle(self, cid):
        with self._snapshot() as db:
            db.execute('BEGIN')
            contact = self._contact_row(db, cid)
            source_rows = db.execute(
                _SOURCE_SQL + ' WHERE s.contact_id=? GROUP BY s.id ORDER BY s.id DESC', (cid,)
            ).fetchall()
            memories = self._memories(db, cid)
            exchange_count = db.execute(
                'SELECT count(*) FROM exchanges WHERE contact_id=?', (cid,)
            ).fetchone()[0]
            return {
                'contact': contact,
                'sources': [_source(row) for row in source_rows],
                'memories': memories,
                'exchange_count': exchange_count,
            }
