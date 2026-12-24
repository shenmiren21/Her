import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app import app, prompt
from backup import snapshot
from chat_import import is_chat_log, parse_chat
from history_store import (
    SCHEMA_VERSION, ContactExists, DuplicateSource, HistoryStore, MissingRecord, StaleContact,
)
from model_client import ModelClient


class ParserTests(unittest.TestCase):
    def test_common_formats_multiline_and_date_header(self):
        raw = (
            '\ufeff2026-11-01 20:15 我：你好\n'
            '[2026/11/01 20:15:30] 林夏: 在吗\n'
            '对方：第一行\n'
            '第二行\n'
            '2026-11-02\n'
            '林夏：明天见\n'
        )
        messages = parse_chat(raw, '林夏', ['夏夏'])
        self.assertEqual([m['ordinal'] for m in messages], [1, 2, 3, 4])
        self.assertEqual(
            [(m['speaker'], m['sender'], m['sent_at'], m['content']) for m in messages],
            [
                ('我', 'me', '2026-11-01 20:15', '你好'),
                ('林夏', 'them', '2026-11-01 20:15:30', '在吗'),
                ('对方', 'them', '', '第一行\n第二行'),
                ('林夏', 'them', '2026-11-02', '明天见'),
            ],
        )

    def test_ambiguous_lines_are_preserved(self):
        messages = parse_chat('纯文本第一行\n续行\nhttp://example.test')
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0]['sender'], 'unknown')
        self.assertEqual(messages[0]['content'], '纯文本第一行\n续行\nhttp://example.test')

    def test_chat_log_detection_is_conservative(self):
        self.assertTrue(is_chat_log('我：你好\n对方：在吗'))
        self.assertTrue(is_chat_log('2026-11-01 20:15 对方：你好'))
        self.assertFalse(is_chat_log('她说：最近很忙，我该怎么回？'))
        self.assertFalse(is_chat_log('普通问题第一行\n普通问题第二行'))


class SchemaAndBackupTests(unittest.TestCase):
    def test_obsolete_database_is_rejected_without_migration(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'legacy.sqlite'
            with closing(sqlite3.connect(path)) as db, db:
                db.executescript('''
                    CREATE TABLE contacts (
                        id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL,
                        revision INTEGER NOT NULL DEFAULT 0);
                    CREATE TABLE exchanges (
                        id INTEGER PRIMARY KEY, question TEXT NOT NULL, answer TEXT NOT NULL,
                        created TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL, request_id TEXT,
                        contact_id INTEGER NOT NULL DEFAULT 0, feedback TEXT);
                    CREATE TABLE memories (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        contact_id INTEGER NOT NULL, text TEXT NOT NULL);
                    INSERT INTO contacts(id,name) VALUES(0,'未分组');
                ''')
            with self.assertRaises(RuntimeError):
                HistoryStore(path).contacts()
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 0)
                columns = {row[1] for row in db.execute('PRAGMA table_info(exchanges)')}
                self.assertNotIn('request_digest', columns)

    def test_new_database_uses_current_schema_and_reopens(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'current.sqlite'
            store = HistoryStore(path, reuse_writer=True)
            try:
                self.assertEqual(store.contacts()[0]['name'], '未分组')
                with closing(sqlite3.connect(path)) as db:
                    self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],
                                     SCHEMA_VERSION)
                    tables = {row[0] for row in db.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'")}
                    self.assertTrue({'contact_sources', 'source_messages', 'source_links',
                                     'exchanges', 'memories'} <= tables)
                    columns = {row[1] for row in db.execute('PRAGMA table_info(exchanges)')}
                    self.assertIn('request_digest', columns)
            finally:
                store.close()
            reopened = HistoryStore(path, reuse_writer=True)
            try:
                self.assertEqual(reopened.contact(0)['name'], '未分组')
            finally:
                reopened.close()
            with closing(sqlite3.connect(path)) as db, db:
                db.execute(f'PRAGMA user_version={SCHEMA_VERSION + 1}')
            with self.assertRaises(RuntimeError):
                HistoryStore(path).contacts()

    def test_backup_contains_profile_sources_messages_and_links(self):
        with tempfile.TemporaryDirectory() as folder:
            src, dest = Path(folder) / 'src.sqlite', Path(folder) / 'copy.sqlite'
            store = HistoryStore(src, reuse_writer=True)
            try:
                cid = store.create_contact('备份', aliases=['备'], relation='朋友', notes='背景')['id']
                source = store.import_source(cid, 'chat', '记录', '我：A\n对方：B')
                messages = store.source_messages(cid, source['id'])
                contact = store.contact(cid)
                store.save('key', '问题', '回答', 0, cid, contact['revision'],
                           links=[(source['id'], messages[0]['id'])])
                self.assertEqual(snapshot(src, dest), 1)
            finally:
                store.close()
            restored = HistoryStore(dest, reuse_writer=True)
            try:
                self.assertEqual(restored.contact(cid), contact)
                self.assertEqual(restored.sources(cid)[0]['message_count'], 2)
                self.assertEqual(restored.source(cid, source['id'])['raw_text'], '我：A\n对方：B')
                self.assertEqual(restored.source_messages(cid, source['id']), messages)
                self.assertFalse(restored.history(cid)[0]['stale'])
                with closing(sqlite3.connect(dest)) as db:
                    self.assertEqual(db.execute('SELECT count(*) FROM source_links').fetchone()[0], 1)
            finally:
                restored.close()


class StoreR16Tests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.store = HistoryStore(Path(folder) / 'test.sqlite', reuse_writer=True)
        self.addCleanup(self.store.close)
        self.a = self.store.create_contact('甲', aliases=['阿甲', ' 阿甲 ', '甲甲'],
                                           relation='朋友', notes='背景')['id']
        self.b = self.store.create_contact('乙')['id']

    def test_contact_profile_uniqueness_and_revision(self):
        self.assertEqual(self.store.contact(self.a)['aliases'], ['阿甲', '甲甲'])
        with self.assertRaises(ContactExists):
            self.store.create_contact('甲')
        with self.assertRaises(StaleContact):
            self.store.update_contact(self.a, notes='不能覆盖', expected_revision=9)
        updated = self.store.update_contact(self.a, name='甲新', aliases=['甲一', '甲一'],
                                            relation='好友', notes='更新', expected_revision=0)
        self.assertEqual(updated['revision'], 1)
        self.assertEqual(updated['aliases'], ['甲一'])
        same = self.store.update_contact(self.a, notes='更新')
        self.assertEqual(same['revision'], 1)
        self.assertEqual(self.store.contact(self.b)['notes'], '')

    def test_source_import_is_idempotent_and_isolated(self):
        raw = '我：你好\n对方：周末见'
        first = self.store.import_source(self.a, 'chat', '记录', raw)
        self.assertFalse(first['duplicate'])
        self.assertEqual(first['message_count'], 2)
        self.assertEqual(self.store.contact(self.a)['revision'], 1)
        duplicate = self.store.import_source(self.a, 'chat', '别的标题', raw.replace('\n', '\r\n') + '\n')
        self.assertTrue(duplicate['duplicate'])
        self.assertEqual(duplicate['id'], first['id'])
        self.assertEqual(self.store.contact(self.a)['revision'], 1)
        self.assertEqual(self.store.sources(self.b), [])
        with self.assertRaises(MissingRecord):
            self.store.source(self.b, first['id'])
        with self.assertRaises(MissingRecord):
            self.store.delete_source(self.b, first['id'])
        with self.assertRaises(MissingRecord):
            self.store.import_source(999, 'chat', '', raw)
        with self.assertRaises(ValueError):
            self.store.import_source(self.a, 'image', '', raw)

    def test_source_update_rolls_back_on_duplicate_and_paging(self):
        one = self.store.import_source(self.a, 'chat', '一', '我：1\n我：2\n我：3')
        two = self.store.import_source(self.a, 'chat', '二', '对方：4')
        messages = self.store.source_messages(self.a, one['id'])
        self.assertEqual([m['content'] for m in messages], ['1', '2', '3'])
        last_two = self.store.source_messages(self.a, one['id'], limit=2)
        self.assertEqual([m['content'] for m in last_two], ['2', '3'])
        older = self.store.source_messages(self.a, one['id'], limit=2, before_id=last_two[0]['id'])
        self.assertEqual([m['content'] for m in older], ['1'])
        contact_before = self.store.contact(self.a)['revision']
        with self.assertRaises(DuplicateSource):
            self.store.update_source(self.a, two['id'], title='重复', raw_text='我：1\n我：2\n我：3')
        self.assertEqual(self.store.source(self.a, two['id'])['title'], '二')
        self.assertEqual(self.store.source(self.a, two['id'])['raw_text'], '对方：4')
        self.assertEqual(self.store.contact(self.a)['revision'], contact_before)
        changed = self.store.update_source(self.a, two['id'], title='二改', raw_text='对方：5\n对方：6')
        self.assertEqual((changed['title'], changed['message_count'], changed['revision']), ('二改', 2, 2))
        self.assertEqual([m['content'] for m in self.store.source_messages(self.a, two['id'])], ['5', '6'])
        self.assertEqual(len(self.store.source_messages(self.a, one['id'])), 3)

    def test_changed_source_invalidates_only_linked_exchange_context(self):
        source = self.store.import_source(self.a, 'chat', '原始', '对方：海鲜过敏')
        messages = self.store.source_messages(self.a, source['id'])
        contact = self.store.contact(self.a)
        eid = self.store.save('k1', '能吃海鲜吗', '不能', 0, self.a, contact['revision'],
                              links=[(source['id'], messages[0]['id'])])
        self.assertFalse(self.store.history(self.a)[0]['stale'])
        with closing(sqlite3.connect(self.store.path)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM source_links').fetchone()[0], 1)
        self.store.update_source(self.a, source['id'], raw_text='对方：不吃香菜')
        history = self.store.history(self.a)
        self.assertEqual(len(history), 1)
        self.assertTrue(history[0]['stale'])
        with closing(sqlite3.connect(self.store.path)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM source_links').fetchone()[0], 0)
        contact = self.store.contact(self.a)
        _, rows, _, revision, profile, context, version = self.store.inference('k2', self.a)
        self.assertEqual(version, eid)
        self.assertEqual(rows, [])
        self.assertEqual(profile['name'], '甲')
        self.assertIn('不吃香菜', context[0]['content'])
        corrected = self.store.source_messages(self.a, source['id'])
        eid2 = self.store.save('k2', '新问题', '新回答', version, self.a, revision,
                               links=[(source['id'], corrected[0]['id'])])
        _, rows, _, _, _, _, version2 = self.store.inference('k3', self.a)
        self.assertEqual(version2, eid2)
        self.assertEqual([row['id'] for row in rows], [eid2])
        self.store.delete_source(self.a, source['id'])
        _, rows, _, _, _, context, version3 = self.store.inference('k4', self.a)
        self.assertEqual(version3, eid2)
        self.assertEqual(rows, [])
        self.assertEqual(context, [])
        self.assertTrue(all(row['stale'] for row in self.store.history(self.a)))


class PromptR16Tests(unittest.TestCase):
    def test_default_uses_recent_bounded_messages_and_records_provenance(self):
        messages = [{'id': i, 'source_id': 7, 'speaker': '对方', 'sender': 'them',
                     'sent_at': '', 'content': f'm{i}'} for i in range(1, 121)]
        used = []
        result = prompt('问题', [], (), False, profile=None, messages=messages, used=used)
        self.assertEqual(len(used), 80)
        self.assertEqual([item[1] for item in used], list(range(41, 121)))
        content = result[-1]['content']
        self.assertIn('对方：m41', content)
        self.assertIn('对方：m120', content)
        self.assertLess(content.index('m41'), content.index('m120'))
        self.assertLessEqual(len(content), 48000)

    def test_compact_selects_relevant_old_message_and_tracks_it(self):
        messages = [{'id': 1, 'source_id': 7, 'speaker': '对方', 'sender': 'them',
                     'sent_at': '2026-11-01', 'content': '海鲜过敏'}]
        messages.extend({'id': i, 'source_id': 7, 'speaker': '对方', 'sender': 'them',
                         'sent_at': '', 'content': f'普通近况{i}'} for i in range(2, 27))
        used = []
        result = prompt('海鲜可以吃吗', [], (), True,
                        profile={'name': '林夏', 'aliases': ['夏夏'], 'relation': '朋友', 'notes': ''},
                        messages=messages, used=used)
        content = result[-1]['content']
        self.assertIn('姓名：林夏', content)
        self.assertIn('海鲜过敏', content)
        self.assertLessEqual(len(used), 12)
        self.assertIn((7, 1), used)
        self.assertLessEqual(len(content), 16000)


class ApiR16Tests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.db_path = Path(folder) / 'api.sqlite'
        self.enterContext(patch.dict(
            os.environ, HER_PASSWORD='devtest', HER_DB=str(self.db_path),
            HER_MODEL='test', HER_BASE_URL='https://example.invalid/v1', HER_API_KEY='',
            HER_FAST_MODEL='', HER_QUALITY_MODEL='', HER_FALLBACK_MODEL='',
        ))
        self.calls = []

        async def handler(request):
            self.calls.append(json.loads(request.content))
            return httpx.Response(200, json={'choices': [{'message': {'content': '回答'}}]})

        model = ModelClient(transport=httpx.MockTransport(handler))
        self.enterContext(patch('app.ModelClient', return_value=model))
        self.client = self.enterContext(TestClient(app))
        self.client.auth = ('her', 'devtest')

    def contact(self, name, **extra):
        response = self.client.post('/api/contacts', json={'name': name, **extra})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def import_chat(self, cid, text, title='记录'):
        return self.client.post(f'/api/contacts/{cid}/sources',
                                json={'kind': 'chat', 'title': title, 'text': text})

    def test_insight_scope_dates_and_confirm(self):
        cid = self.contact('林夏', aliases=['夏夏'])['id']
        other = self.contact('小满')['id']
        raw = '2026-10-01 我：我喜欢跑步\n2026-11-01 夏夏：我喜欢看海\n小满：我喜欢画画\n对方：明天见面'
        sid = self.import_chat(cid, raw).json()['id']
        base = f'/api/contacts/{cid}'
        def read():
            return self.client.get(base + '/insights').json()
        data = read()
        self.assertEqual((data['total'], data['uncertain']), (4, 1))
        self.assertEqual(data['months']['2026-10']['me'], 1)
        self.assertEqual(data['months']['2026-11']['them'], 1)
        self.assertEqual(len(data['candidates']), 2)
        self.assertEqual(self.client.get(f'/api/contacts/{other}/insights').json()['total'], 0)
        self.assertEqual(self.client.get(base + '/memories').json(), [])
        item = data['candidates'][0]
        self.assertEqual(item['source'], sid)
        self.assertEqual(self.client.post(base + '/memories', json={'text':item['text'],'confirmed':True}).status_code, 200)
        self.assertEqual(len(read()['candidates']), 1)
        self.client.delete(base + f'/sources/{sid}')
        self.assertEqual(read()['candidates'], [])
        self.assertEqual(read()['total'], 0)

    def test_auto_archive_full_month_insights(self):
        cid = self.contact('林夏')['id']
        raw = '对方：我喜欢海边\n' + '\n'.join(f'我：第{i}条' for i in range(320))
        for _ in range(2):
            r = self.client.post('/api/chat',json={'text':raw, 'contact_id':cid,
                                                  'temporary':False,'request_id':str(uuid4())})
            self.assertEqual(r.status_code, 200)
        data = self.client.get(f'/api/contacts/{cid}/insights').json()
        self.assertEqual(data['total'], 321)
        self.assertEqual(data['candidates'][0]['text'], '对方曾说「我喜欢海边」')

    def test_contact_management_bundle_validation_and_auth(self):
        created = self.contact(' 林夏 ', aliases=['夏夏', ' 夏夏 ', '小夏'],
                               relation='朋友', notes='认识五年')
        cid = created['id']
        self.assertEqual(created['name'], '林夏')
        self.assertEqual(created['aliases'], ['夏夏', '小夏'])
        self.assertEqual(created['revision'], 0)
        self.assertEqual(self.client.post('/api/contacts', json={'name': '林夏'}).status_code, 409)
        self.assertEqual(self.import_chat(cid, '   ').status_code, 422)
        self.assertEqual(self.client.post(f'/api/contacts/{cid}/sources',
                                          json={'kind': 'chat', 'text': 'x' * 500001}).status_code, 422)
        self.assertEqual(self.client.post(f'/api/contacts/{cid}/sources',
                                          json={'kind': 'image', 'text': 'x'}).status_code, 422)
        self.assertEqual(self.client.post('/api/contacts',
                                          json={'name': 'x' * 41}).status_code, 422)
        self.assertEqual(self.client.post('/api/contacts',
                                          json={'name': '别名过多', 'aliases': [f'a{i}' for i in range(21)]}).status_code, 422)
        self.assertEqual(self.client.patch(f'/api/contacts/{cid}', json={}).status_code, 422)
        updated = self.client.patch(f'/api/contacts/{cid}', json={
            'name': '林夏改', 'aliases': ['夏夏'], 'relation': '好友', 'notes': '更新',
            'revision': 0,
        })
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()['revision'], 1)
        self.assertEqual(self.client.patch(f'/api/contacts/{cid}', json={
            'notes': '过期覆盖', 'revision': 0}).status_code, 409)
        self.assertEqual(self.client.patch(f'/api/contacts/{cid}', json={
            'notes': '新覆盖', 'revision': 1}).json()['revision'], 2)
        self.assertEqual(self.client.get(f'/api/contacts/{cid}/bundle').json(), {
            'contact': {**updated.json(), 'notes': '新覆盖', 'revision': 2},
            'sources': [], 'memories': [], 'exchange_count': 0,
        })
        self.assertEqual(self.client.get('/api/contacts/999/bundle').status_code, 404)
        self.client.auth = None
        for method, path, body in [
            ('get', f'/api/contacts/{cid}', None),
            ('patch', f'/api/contacts/{cid}', {'notes': '未登录'}),
            ('get', f'/api/contacts/{cid}/bundle', None),
            ('get', f'/api/contacts/{cid}/sources', None),
            ('post', f'/api/contacts/{cid}/sources', {'text': 'x'}),
        ]:
            kwargs = {'json': body} if body is not None else {}
            response = getattr(self.client, method)(path, **kwargs)
            self.assertEqual(response.status_code, 401, path)

    def test_source_api_correction_delete_and_ownership(self):
        a = self.contact('甲')['id']
        b = self.contact('乙')['id']
        raw = '2026-11-01 20:15 我：你好\r\n对方：在吗\n对方：明天见'
        first = self.import_chat(a, raw, '11月')
        self.assertEqual(first.status_code, 200, first.text)
        data = first.json()
        self.assertFalse(data['duplicate'])
        self.assertEqual(data['message_count'], 3)
        sid = data['id']
        duplicate = self.import_chat(a, raw.replace('\r\n', '\n') + '\n', '重复').json()
        self.assertTrue(duplicate['duplicate'])
        self.assertEqual(duplicate['id'], sid)
        self.assertEqual(self.client.get(f'/api/contacts/{a}/sources').json()[0]['message_count'], 3)
        detail = self.client.get(f'/api/contacts/{a}/sources/{sid}').json()
        self.assertEqual(detail['raw_text'], raw)
        messages = self.client.get(f'/api/contacts/{a}/sources/{sid}/messages?limit=2').json()
        self.assertEqual([m['content'] for m in messages], ['在吗', '明天见'])
        self.assertEqual(self.client.get(f'/api/contacts/{b}/sources').json(), [])
        self.assertEqual(self.client.get(f'/api/contacts/{b}/sources/{sid}').status_code, 404)
        self.assertEqual(self.client.delete(f'/api/contacts/{b}/sources/{sid}').status_code, 404)
        second = self.import_chat(a, '对方：另一份').json()
        duplicate_update = self.client.put(f'/api/contacts/{a}/sources/{second["id"]}',
                                           json={'text': raw})
        self.assertEqual(duplicate_update.status_code, 409)
        self.assertEqual(self.client.get(f'/api/contacts/{a}/sources/{second["id"]}').json()['raw_text'],
                         '对方：另一份')
        correction = self.client.put(f'/api/contacts/{a}/sources/{sid}', json={
            'title': '纠正', 'text': '我：你好\n对方：改过'})
        self.assertEqual(correction.status_code, 200, correction.text)
        self.assertEqual(correction.json()['message_count'], 2)
        self.assertEqual(correction.json()['revision'], 2)
        deleted = self.client.delete(f'/api/contacts/{a}/sources/{sid}')
        self.assertEqual(deleted.json(), {'deleted': True, 'removed_messages': 2})
        self.assertEqual(self.client.delete(f'/api/contacts/{a}/sources/{sid}').status_code, 404)
        self.assertEqual([s['id'] for s in self.client.get(f'/api/contacts/{a}/sources').json()],
                         [second['id']])

    def test_pending_save_rejected_after_raw_data_import(self):
        cid = self.contact('甲')['id']
        request_id = str(uuid4())
        with patch.object(HistoryStore, 'save', side_effect=sqlite3.OperationalError('disk full')):
            outcome = self.client.post('/api/chat', json={
                'text': '待保存', 'temporary': False, 'contact_id': cid,
                'request_id': request_id, 'history_id': 0,
            }).json()
            self.assertFalse(outcome['saved'])
        self.import_chat(cid, '我：原始记录')
        retry = self.client.post('/api/chat/save',
                                 json={'request_id': request_id, 'contact_id': cid})
        self.assertEqual(retry.status_code, 409)
        self.assertEqual(self.client.get(f'/api/history?contact_id={cid}').json(), [])
        self.assertEqual(len(self.calls), 1)

    def test_chat_uses_contact_data_and_invalidates_stale_context(self):
        a = self.contact('林夏', aliases=['夏夏'], relation='朋友', notes='认识五年')['id']
        b = self.contact('乙')['id']
        self.import_chat(b, '对方：只有乙知道')
        raw = ('2026-11-01 20:15 我：周末有空吗\n'
               '2026-11-01 20:16 对方：海鲜过敏，不能吃海鲜\n'
               '2026-11-05 09:00 对方：下周三一起去公园')
        source = self.import_chat(a, raw, '11 月聊天').json()
        first = self.client.post('/api/chat', json={
            'text': '她说海鲜过敏，我该怎么约她？', 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': 0, 'mode': 'default',
        }).json()
        self.assertTrue(first['saved'])
        request1 = self.calls[-1]['messages']
        self.assertEqual([m['role'] for m in request1], ['system', 'user'])
        last1 = request1[-1]['content']
        for expected in ('姓名：林夏', '别名：夏夏', '关系：朋友', '备注：认识五年',
                         '该联系人已归档的聊天原文', '海鲜过敏', '下周三一起去公园', '对方：'):
            self.assertIn(expected, last1)
        self.assertNotIn('只有乙知道', last1)
        with closing(sqlite3.connect(self.db_path)) as db:
            links = db.execute('SELECT target_type,target_id,source_id,message_id FROM source_links').fetchall()
        self.assertEqual(len(links), 3)
        self.assertTrue(all(row[0] == 'exchange' and row[1] == first['id'] and row[2] == source['id']
                            for row in links))

        temporary = self.client.post('/api/chat', json={
            'text': '只问这一句', 'temporary': True, 'contact_id': a,
        }).json()
        self.assertEqual(temporary['answer'], '回答')
        self.assertFalse(temporary['saved'])
        self.assertEqual(self.calls[-1]['messages'][-1]['content'], '只问这一句')

        corrected = ('2026-11-01 20:15 我：周末有空吗\n'
                     '2026-11-01 20:16 对方：不吃香菜')
        self.assertEqual(self.client.put(f'/api/contacts/{a}/sources/{source["id"]}', json={
            'title': '纠正后的记录', 'text': corrected}).status_code, 200)
        history = self.client.get('/api/history', params={'contact_id': a}).json()
        self.assertEqual(len(history), 1)
        self.assertTrue(history[0]['stale'])
        second = self.client.post('/api/chat', json={
            'text': '那约她吃什么？', 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': first['id'], 'mode': 'default',
        }).json()
        self.assertTrue(second['saved'])
        request2 = self.calls[-1]['messages']
        self.assertEqual([m['role'] for m in request2], ['system', 'user'])
        last2 = request2[-1]['content']
        self.assertIn('不吃香菜', last2)
        self.assertNotIn('海鲜过敏', last2)
        self.assertIn('姓名：林夏', last2)
        with closing(sqlite3.connect(self.db_path)) as db:
            links2 = db.execute('SELECT target_type,target_id,message_id FROM source_links').fetchall()
        self.assertEqual(len(links2), 2)
        self.assertTrue(all(row[0] == 'exchange' and row[1] == second['id'] for row in links2))

        self.assertEqual(self.client.delete(f'/api/contacts/{a}/sources/{source["id"]}').status_code, 200)
        history = self.client.get('/api/history', params={'contact_id': a}).json()
        self.assertEqual([row['id'] for row in history], [first['id'], second['id']])
        self.assertTrue(all(row['stale'] for row in history))
        third = self.client.post('/api/chat', json={
            'text': '还在吗', 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': second['id'], 'mode': 'default',
        }).json()
        self.assertTrue(third['saved'])
        request3 = self.calls[-1]['messages']
        self.assertEqual([m['role'] for m in request3], ['system', 'user'])
        last3 = request3[-1]['content']
        self.assertIn('姓名：林夏', last3)
        self.assertNotIn('该联系人已归档的聊天原文', last3)
        self.assertNotIn('不吃香菜', last3)
        history = self.client.get('/api/history', params={'contact_id': a}).json()
        self.assertEqual([row['stale'] for row in history], [True, True, False])
        self.assertEqual(self.client.get(f'/api/history?contact_id={b}').json(), [])

    def test_auto_archive_in_conversation_replay_followup_and_correction(self):
        a = self.contact('林夏', aliases=['夏夏'], relation='朋友', notes='认识五年')['id']
        raw = ('2026-11-01 20:15 我：周末有空吗\n'
               '2026-11-01 20:16 对方：海鲜过敏，不能吃海鲜\n'
               '2026-11-02 09:00 对方：下周三见面')
        request_id = str(uuid4())
        payload = {
            'text': raw, 'temporary': False, 'contact_id': a,
            'request_id': request_id, 'history_id': 0, 'mode': 'default',
        }
        first = self.client.post('/api/chat', json=payload)
        self.assertEqual(first.status_code, 200, first.text)
        outcome = first.json()
        self.assertTrue(outcome['saved'])
        self.assertEqual(len(self.calls), 1)
        sources = self.client.get(f'/api/contacts/{a}/sources').json()
        self.assertEqual(len(sources), 1)
        source = sources[0]
        self.assertEqual((source['title'], source['message_count']), ('自动归档聊天记录', 3))
        history = self.client.get('/api/history', params={'contact_id': a}).json()
        self.assertEqual(len(history), 1)
        self.assertIn('自动归档', history[0]['question'])
        self.assertNotIn('海鲜过敏', history[0]['question'])
        request = self.calls[0]['messages']
        self.assertEqual([item['role'] for item in request], ['system', 'user'])
        last = request[-1]['content']
        self.assertIn('姓名：林夏', last)
        self.assertIn('该联系人已归档的聊天原文', last)
        self.assertIn('我发送了一份聊天记录', last)
        self.assertEqual(last.count('海鲜过敏'), 1)
        self.assertIn('下周三见面', last)
        with closing(sqlite3.connect(self.db_path)) as db:
            links = db.execute('''SELECT source_id,message_id FROM source_links
                                  WHERE target_id=?''', (outcome['id'],)).fetchall()
        self.assertIn((source['id'], 0), links)

        replay = self.client.post('/api/chat', json=payload)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json()['id'], outcome['id'])
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(self.client.get(f'/api/contacts/{a}/sources').json()), 1)
        conflict = self.client.post('/api/chat', json={**payload, 'text': '我：不同内容\n对方：不同回复'})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(len(self.calls), 1)

        second = self.client.post('/api/chat', json={
            'text': '那约她吃什么？', 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': outcome['id'], 'mode': 'default',
        })
        self.assertEqual(second.status_code, 200, second.text)
        self.assertTrue(second.json()['saved'])
        self.assertEqual(len(self.calls), 2)
        last2 = self.calls[-1]['messages'][-1]['content']
        self.assertIn('海鲜过敏', last2)
        self.assertIn('那约她吃什么？', last2)
        self.assertEqual(len(self.client.get(f'/api/contacts/{a}/sources').json()), 1)

        corrected = '2026-11-01 20:16 对方：现在可以吃海鲜，只是不吃香菜'
        self.assertEqual(self.client.put(f'/api/contacts/{a}/sources/{source["id"]}', json={
            'title': '纠正后的记录', 'text': corrected}).status_code, 200)
        history = self.client.get('/api/history', params={'contact_id': a}).json()
        self.assertEqual([row['id'] for row in history], [outcome['id'], second.json()['id']])
        self.assertTrue(all(row['stale'] for row in history))
        third = self.client.post('/api/chat', json={
            'text': '那吃什么好？', 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': second.json()['id'], 'mode': 'default',
        })
        self.assertEqual(third.status_code, 200, third.text)
        self.assertEqual([item['role'] for item in self.calls[-1]['messages']], ['system', 'user'])
        last3 = self.calls[-1]['messages'][-1]['content']
        self.assertIn('现在可以吃海鲜', last3)
        self.assertNotIn('海鲜过敏', last3)

    def test_temporary_chat_log_never_archived(self):
        a = self.contact('甲')['id']
        raw = '我：你好\n对方：海鲜过敏'
        before = len(self.calls)
        response = self.client.post('/api/chat', json={
            'text': raw, 'temporary': True, 'contact_id': a,
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['answer'], '回答')
        self.assertFalse(response.json()['saved'])
        self.assertEqual(len(self.calls), before + 1)
        self.assertEqual(self.calls[-1]['messages'][-1]['content'], raw)
        self.assertEqual(self.client.get(f'/api/contacts/{a}/sources').json(), [])
        self.assertEqual(self.client.get(f'/api/history?contact_id={a}').json(), [])

    def test_history_conflict_does_not_archive_chat_log(self):
        a = self.contact('甲')['id']
        self.client.post('/api/chat', json={
            'text': '普通问题', 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': 0,
        })
        self.assertEqual(len(self.calls), 1)
        response = self.client.post('/api/chat', json={
            'text': '我：新内容\n对方：新回复', 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': 0,
        })
        self.assertEqual(response.status_code, 409)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.client.get(f'/api/contacts/{a}/sources').json(), [])

    def test_auto_archive_pending_save_retry_and_replay(self):
        a = self.contact('甲')['id']
        raw = '我：你好\n对方：原始回复'
        request_id = str(uuid4())
        payload = {
            'text': raw, 'temporary': False, 'contact_id': a,
            'request_id': request_id, 'history_id': 0,
        }
        with patch.object(HistoryStore, 'save', side_effect=sqlite3.OperationalError('disk full')):
            outcome = self.client.post('/api/chat', json=payload).json()
        self.assertFalse(outcome['saved'])
        sources = self.client.get(f'/api/contacts/{a}/sources').json()
        self.assertEqual(len(sources), 1)
        self.assertEqual(self.client.get(f'/api/history?contact_id={a}').json(), [])
        retry = self.client.post('/api/chat/save', json={
            'request_id': request_id, 'contact_id': a,
        })
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertTrue(retry.json()['saved'])
        history = self.client.get('/api/history', params={'contact_id': a}).json()
        self.assertEqual(len(history), 1)
        self.assertIn('自动归档', history[0]['question'])
        with closing(sqlite3.connect(self.db_path)) as db:
            links = db.execute('SELECT source_id,message_id FROM source_links').fetchall()
        self.assertIn((sources[0]['id'], 0), links)
        replay = self.client.post('/api/chat', json=payload)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json()['id'], history[0]['id'])
        self.assertEqual(len(self.calls), 1)

    def test_auto_archive_large_log_is_bounded_in_model_prompt(self):
        a = self.contact('甲')['id']
        lines = []
        for i in range(400):
            speaker = '我' if i % 2 == 0 else '对方'
            lines.append(
                f'2026-11-{(i % 28) + 1:02d} 20:00 {speaker}：第{i}条消息 ' + ('内容' * 50)
            )
        raw = '\n'.join(lines)
        self.assertGreater(len(raw), 50000)
        outcome = self.client.post('/api/chat', json={
            'text': raw, 'temporary': False, 'contact_id': a,
            'request_id': str(uuid4()), 'history_id': 0, 'mode': 'default',
        })
        self.assertEqual(outcome.status_code, 200, outcome.text)
        self.assertTrue(outcome.json()['saved'])
        sources = self.client.get(f'/api/contacts/{a}/sources').json()
        self.assertEqual(sources[0]['message_count'], 400)
        self.assertEqual(self.client.get(f'/api/contacts/{a}/sources/{sources[0]["id"]}').json()['raw_text'], raw)
        history = self.client.get('/api/history', params={'contact_id': a}).json()
        self.assertLess(len(history[0]['question']), 100)
        last = self.calls[-1]['messages'][-1]['content']
        self.assertLess(len(last), 16000)
        self.assertLess(len(last), len(raw) // 4)
        self.assertIn('第399条消息', last)
        self.assertNotIn('第0条消息', last)