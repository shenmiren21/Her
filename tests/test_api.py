import asyncio
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import aclosing, closing
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi import HTTPException, Response
from fastapi.security import HTTPBasicCredentials
from fastapi.testclient import TestClient
from starlette.requests import Request

from app import app, exchange, guard, Message, prompt, Session, stream_chat
from history_store import HistoryStore
from model_client import ModelClient


class ApiTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(folder) / 'test.db'
        self.enterContext(patch.dict(os.environ, HER_PASSWORD='devtest', HER_DB=str(self.path),
                                     HER_FAST_MODEL='', HER_QUALITY_MODEL='', HER_FALLBACK_MODEL='',
                                     HER_API_KEY='', HER_MODEL='test', HER_BASE_URL='https://example.invalid/v1'))
        self.calls = []
        self.respond = lambda req: httpx.Response(200, json={'choices': [{'message': {'content': '回答'}}]})

        async def handler(request):
            self.calls.append(request)
            return self.respond(request)

        model = ModelClient(transport=httpx.MockTransport(handler))
        self.enterContext(patch('app.ModelClient', return_value=model))
        self.client = self.enterContext(TestClient(app))
        self.client.auth = ('her', 'devtest')
        self.turn = dict(text='one', temporary=False, request_id=str(uuid4()), history_id=0)

    def post(self, data):
        return self.client.post('/api/chat', json=data)

    def events(self, data):
        r = self.client.post('/api/chat/stream', json=data)
        self.assertEqual(r.status_code, 200, r.text)
        return [json.loads(line) for line in r.iter_lines()]

    def history(self):
        return self.client.get('/api/history').json()

    def test_login(self):
        self.client.auth = None
        self.assertEqual(self.client.get('/api/history').status_code, 401)
        for path in ('/api/chat', '/api/chat/stream', '/api/chat/save'):
            self.assertEqual(self.client.post(path, json=self.turn).status_code, 401)
        self.assertFalse(self.path.exists())

    def test_optional_password_and_loopback_only(self):
        def request(host):
            return Request({'type': 'http', 'method': 'GET', 'path': '/', 'headers': [],
                            'client': (host, 1000)})
        with patch.dict(os.environ, HER_PASSWORD=''):
            response = Response()
            self.assertIsNone(guard(request('127.0.0.1'), response, None))
            self.assertEqual(response.headers['cache-control'], 'no-store')
            with self.assertRaises(HTTPException) as exc:
                guard(request('10.0.0.5'), Response(), None)
            self.assertEqual(exc.exception.status_code, 401)
        with patch.dict(os.environ, HER_PASSWORD='guard-test-pass'):
            with self.assertRaises(HTTPException):
                guard(request('127.0.0.1'), Response(), None)
            with self.assertRaises(HTTPException):
                guard(request('127.0.0.1'), Response(),
                      HTTPBasicCredentials(username='her', password='wrong'))
            self.assertIsNone(guard(request('127.0.0.1'), Response(),
                                    HTTPBasicCredentials(username='her', password='guard-test-pass')))

    def test_pages(self):
        for path in ('/', '/chat.html', '/chat.js'):
            self.assertEqual(self.client.get(path).status_code, 200)

    def test_saved_and_temporary(self):
        for text, temp in [('A', False), ('B', True), ('C', False)]:
            outcome = self.post(dict(text=text, temporary=temp)).json()
            self.assertEqual(outcome['answer'], '回答')
            self.assertEqual(outcome['saved'], not temp)
        self.assertEqual([len(json.loads(r.content)['messages']) for r in self.calls], [2, 2, 4])
        self.assertEqual([x['question'] for x in self.history()], ['A', 'C'])

    def test_failure(self):
        def timeout(request):
            raise httpx.TimeoutException('private')
        self.respond = timeout
        r = self.post(self.turn)
        self.assertEqual(r.status_code, 504)
        self.assertNotIn('private', r.text)
        self.assertEqual(self.history(), [])

    def test_empty(self):
        for value in ('', '   ', 'x' * 500001):
            self.assertEqual(self.post({'text': value}).status_code, 422)
        self.assertFalse(self.calls)

    def test_loopback_model(self):
        url = 'http://127.0.0.1:3425/v1'
        with patch.dict(os.environ, HER_BASE_URL=url + '/', HER_MODEL='provider/test'):
            outcome = self.post({'text': 'test'}).json()
        self.assertEqual(outcome['answer'], '回答')
        self.assertFalse(outcome['saved'])
        self.assertEqual(str(self.calls[0].url), url + '/chat/completions')
        self.assertEqual(json.loads(self.calls[0].content)['model'], 'provider/test')
        self.assertNotIn('Authorization', self.calls[0].headers)

    def test_reject_nonlocal_http(self):
        for host in ('example.invalid', '127.0.0.1.example.invalid', '127.0.0.1@example.invalid', '127.0.0.1:abc'):
            with self.subTest(host=host), patch.dict(os.environ, HER_BASE_URL=f'http://{host}/v1'):
                self.assertEqual(self.post({'text': 'test'}).status_code, 503)
        self.assertFalse(self.calls)

    def test_adapter(self):
        outcome = self.post({'text': 'test'}).json()
        self.assertEqual(outcome['answer'], '回答')
        self.assertFalse(outcome['saved'])
        self.assertEqual(str(self.calls[0].url), 'https://example.invalid/v1/chat/completions')
        self.assertFalse(self.path.exists())

    def test_stream_replay_and_stale_history(self):
        events = self.events(self.turn)
        self.assertEqual(events, [{'delta': '回答'}, {'answer': '回答', 'saved': True, 'id': 1}])
        self.assertEqual(self.events(self.turn), events[1:])
        self.assertEqual(self.post({**self.turn, 'text': 'other'}).status_code, 409)
        self.assertEqual(self.events({**self.turn, 'request_id': str(uuid4())})[0]['status'], 409)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(self.history()), 1)

    def test_write_lock_and_save_retry(self):
        self.assertEqual(self.history(), [])
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('BEGIN IMMEDIATE')
            final = self.events(self.turn)[-1]
            self.assertEqual(final['answer'], '回答')
            self.assertFalse(final['saved'])
            self.assertEqual(self.events(self.turn), [final])
        self.assertEqual(self.history(), [])
        self.assertEqual(self.client.get('/api/metrics').json()['counts']['db_locked'], 1)
        for _ in range(2):
            r = self.client.post('/api/chat/save', json={'request_id': self.turn['request_id']})
            self.assertEqual(r.json(), {'answer': '回答', 'id': 1, 'saved': True})
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(self.history()), 1)

    def test_failed_save_does_not_overwrite_new_history(self):
        with patch.object(HistoryStore, 'save', side_effect=sqlite3.OperationalError('disk full')):
            self.assertFalse(self.post(self.turn).json()['saved'])
        self.post(dict(text='new', temporary=False))
        r = self.client.post('/api/chat/save', json={'request_id': self.turn['request_id']})
        self.assertEqual(r.status_code, 409)
        self.assertEqual([x['question'] for x in self.history()], ['new'])

    def test_concurrent_send_rejected_before_model(self):
        entered = threading.Event()
        release = threading.Event()

        async def slow(*args, **kwargs):
            entered.set()
            await asyncio.to_thread(release.wait, 5)
            yield 'first'

        with patch.object(ModelClient, 'generate', slow), ThreadPoolExecutor(1) as pool:
            first = pool.submit(self.post, self.turn)
            try:
                self.assertTrue(entered.wait(3))
                self.assertEqual(self.post(self.turn).status_code, 429)
                self.assertEqual(self.post(dict(text='second', temporary=False)).status_code, 429)
                self.assertEqual(self.history(), [])
            finally:
                release.set()
            self.assertTrue(first.result().json()['saved'])
        self.assertEqual(len(self.history()), 1)

    def test_interrupted_stream_never_saved(self):
        self.respond = lambda _: httpx.Response(200, headers={'content-type': 'text/event-stream'},
            content=b'data: {"choices":[{"delta":{"content":"part"}}]}\n\n')
        frames = self.events(self.turn)
        self.assertEqual(frames[0], {'delta': 'part'})
        self.assertEqual(frames[-1]['status'], 502)
        self.assertEqual(self.history(), [])

    def test_history_limits(self):
        store = HistoryStore(self.path, reuse_writer=True)
        store.contacts()
        store.close()
        with closing(sqlite3.connect(self.path)) as db, db:
            db.executemany('INSERT INTO exchanges(question,answer,contact_id) VALUES (?,?,0)',
                           [(str(i), 'ok') for i in range(60)])
        self.assertEqual([r['question'] for r in self.history()], list(map(str, range(10, 60))))
        self.post(dict(text='last', temporary=False))
        messages = json.loads(self.calls[0].content)['messages']
        self.assertEqual([r['content'] for r in messages[1:-1:2]], list(map(str, range(54, 60))))
        store = HistoryStore(self.path)
        self.assertEqual(store.history()[-1]['question'], 'last')

    def test_prompt_preserves_complete_turns(self):
        rows = [{'question': 'A'*12000, 'answer': 'B'*12000}] * 6
        self.assertEqual(len(prompt('now', rows)), 4)

    def test_stream_finishes_with_terminal_http_body(self):
        async def simulate():
            sent = []

            async def capture(event):
                sent.append(event)

            response = await stream_chat(Message(text='synthetic'), Session())
            await response({'type': 'http', 'asgi': {'spec_version': '2.4'}}, None, capture)
            self.assertEqual(sent[0]['status'], 200)
            self.assertEqual(json.loads(sent[-2]['body'])['answer'], '回答')
            self.assertEqual(sent[-1], {'type': 'http.response.body', 'body': b'', 'more_body': False})
        asyncio.run(simulate())

    def test_cancel_releases_session(self):
        async def cancel():
            session = Session()
            self.addCleanup(session.store.close)
            async with aclosing(exchange(session, Message(**self.turn), True)) as events:
                self.assertIn('delta', await anext(events))
            self.assertFalse(session.active)
            self.assertFalse(session.writing)
            self.assertEqual(session.store.history(), [])
        asyncio.run(cancel())

    def contacts(self):
        return [self.client.post('/api/contacts', json={'name': name}).json()['id'] for name in ('甲', '乙')]

    def test_entry_points_and_auth(self):
        self.assertEqual(self.client.get('/').content, self.client.get('/chat.html').content)
        self.assertEqual(self.client.get('/api/metrics').headers['cache-control'], 'no-store')
        self.assertIn('chat.js', self.client.get('/index.html').text)
        self.assertIn('ui.js', self.client.get('/demo.html').text)
        self.client.auth = None
        for path in ('contacts', 'metrics', 'contacts/1/memories'):
            self.assertEqual(self.client.get('/api/' + path).status_code, 401)
        self.assertFalse(self.path.exists())

    def test_contact_scope(self):
        a, b = self.contacts()
        self.assertEqual(self.client.post('/api/contacts', json={'name': ' 甲 '}).status_code, 409)
        self.assertEqual(self.post(dict(self.turn, contact_id=999)).status_code, 404)
        self.assertEqual(self.post(dict(self.turn, contact_id=-1)).status_code, 422)
        self.assertFalse(self.calls)
        mem = f'/api/contacts/{a}/memories'
        note = {'text': 'secret-memory', 'confirmed': False}
        self.assertEqual(self.client.post(mem, json=note).status_code, 422)
        mid = self.client.post(mem, json=dict(note, confirmed=True)).json()['id']
        self.assertEqual(self.client.delete(f'/api/contacts/{b}/memories/{mid}').status_code, 404)
        self.assertEqual(self.client.get(mem).json(), [{'text': note['text'], 'id': mid}])
        turns = [dict(self.turn, contact_id=cid, text=text) for cid, text in ((a,'private-A'), (b,'private-B'))]
        first = self.post(turns[0]).json()
        eid = first['id']
        path = f'/api/contacts/{a}/feedback/{eid}'
        fb = {'text': 'secret-feedback'}
        self.assertEqual(self.client.put(path, json=fb).status_code, 200)
        self.assertEqual(self.client.put(f'/api/contacts/{b}/feedback/{eid}', json=fb).status_code, 404)
        self.assertEqual(self.client.delete(f'/api/contacts/{b}/feedback/{eid}').status_code, 404)
        self.assertEqual(self.client.get(f'/api/history?contact_id={a}').json()[0]['feedback'], fb['text'])
        self.assertTrue(self.post(turns[1]).json()['saved'])
        self.assertEqual(self.post(turns[0]).json(), first)
        self.post(dict(text='temp', contact_id=a))
        self.post(dict(text='next', temporary=False, contact_id=a, history_id=eid))
        messages = [r.content.decode() for r in self.calls]
        self.assertEqual(len(messages), 4)
        for i in (0, 3):
            self.assertIn('secret-memory', messages[i])
            self.assertNotIn('private-B', messages[i])
        for i in (1, 2):
            self.assertNotIn('secret-memory', messages[i])
            self.assertNotIn('private-A', messages[i])
        self.assertNotIn('secret-feedback', str(messages))
        self.assertEqual(self.history(), [])
        self.assertEqual(self.client.delete(path).status_code, 200)
        self.assertIsNone(self.client.get(f'/api/history?contact_id={a}').json()[0]['feedback'])
        self.assertEqual(self.client.delete(f'{mem}/{mid}').status_code, 200)
        self.post(dict(text='after', temporary=False, contact_id=a))
        self.assertNotIn('secret-memory', self.calls[-1].content.decode())

    def test_pending_scope_and_revision(self):
        a, b = self.contacts()
        with patch.object(HistoryStore, 'save', side_effect=sqlite3.OperationalError('disk full')):
            self.assertFalse(self.post(dict(self.turn, contact_id=a)).json()['saved'])
        def retry(cid):
            return self.client.post('/api/chat/save', json=dict(contact_id=cid, request_id=self.turn['request_id']))
        self.assertEqual(retry(b).status_code, 410)
        self.assertEqual(retry(0).status_code, 410)
        self.client.post(f'/api/contacts/{a}/memories', json={'confirmed': True, 'text': 'changed'})
        self.assertEqual(retry(a).status_code, 409)
        self.assertEqual(self.client.get(f'/api/history?contact_id={a}').json(), [])
        self.assertEqual(len(self.calls), 1)

    def test_routing_and_private_metrics(self):
        def respond(req):
            if len(self.calls) == 1:
                return httpx.Response(429)
            return httpx.Response(200, json={'choices': [{'message': {'content': 'private-answer'}}]})
        self.respond = respond
        with patch.dict(os.environ, HER_FAST_MODEL='quick', HER_FALLBACK_MODEL='other'):
            final = self.events(dict(self.turn, mode='auto', text='private-input'))[-1]
        self.assertEqual([json.loads(r.content)['model'] for r in self.calls], ['quick', 'other'])
        self.assertEqual((final['model'], final['attempts']), ('other', 2))
        self.assertEqual(len(self.history()), 1)
        metrics = self.client.get('/api/metrics').json()
        self.assertEqual(metrics['counts'], {'success': 1, 'fallback': 1})
        self.assertEqual(metrics['active'], 0)
        self.assertIn('p95', metrics['latency_ms']['first'])
        for secret in ('private-', 'other', self.turn['request_id'], 'devtest'):
            self.assertNotIn(secret, str(metrics))

    def test_compact_selection_does_not_modify_saved_context(self):
        cid, _ = self.contacts()
        store = app.state.session.store
        for text in ['海鲜过敏'] + [f'比较方案{i}' for i in range(6)]:
            store.change_memory(cid, text)
        with patch.dict(os.environ, HER_FAST_MODEL='short', HER_QUALITY_MODEL='deep'):
            turn = dict(self.turn, text='海鲜呢', contact_id=cid, mode='auto', compact=True)
            self.assertEqual(self.events(turn)[-1]['model'], 'short')
            self.assertIn('海鲜过敏', self.calls[-1].content.decode())
            self.assertEqual(self.calls[-1].content.decode().count('比较方案'), 3)
            self.assertEqual(store.history(cid)[0]['question'], '海鲜呢')
            self.assertEqual(len(store.memories(cid)), 7)
            self.post(dict(text='next', contact_id=cid, temporary=False))
            self.assertEqual(self.calls[-1].content.decode().count('比较方案'), 6)
