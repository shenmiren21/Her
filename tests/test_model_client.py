import asyncio
import json
import os
import unittest
from contextlib import aclosing
from unittest.mock import patch

import httpx
from fastapi import HTTPException

from model_client import ModelClient


class Body(httpx.AsyncByteStream):
    def __init__(self, data, stall=False):
        self.data = data
        self.stall = stall
        self.closed = False
        self.exhausted = False
        self.waiting = asyncio.Event()

    async def __aiter__(self):
        for byte in self.data:
            yield bytes([byte])
        if self.stall:
            self.waiting.set()
            await asyncio.Future()
        self.exhausted = True

    async def aclose(self):
        self.closed = True


DELTA = 'data: {"choices":[{"delta":{"content":"你"}}]}\r\n\r\n'.encode()


class ModelTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, HER_MODEL="example", HER_API_KEY="secret",
                                     HER_FAST_MODEL="", HER_QUALITY_MODEL="", HER_FALLBACK_MODEL="",
                                     HER_BASE_URL="https://example.invalid/v1/"))
        self.report = {}
        self.requests = []
        self.client = ModelClient(transport=httpx.MockTransport(self.handle))
        self.addAsyncCleanup(self.client.aclose)

    def handle(self, request):
        self.requests.append(request)
        if isinstance(self.response, list):
            return self.response.pop(0)
        if isinstance(self.response, Exception):
            raise self.response
        return self.response

    def events(self, data, stall=False):
        body = Body(data, stall)
        self.response = httpx.Response(200, stream=body, headers={"Content-Type": "text/event-stream; charset=utf-8"})
        return body

    async def collect(self, stream=True, messages=None, mode="auto"):
        return [text async for text in self.client.generate(messages or [], stream=stream, mode=mode, report=self.report)]

    async def failure(self, code, status=502):
        with self.assertRaises(HTTPException) as exc:
            await self.collect()
        self.assertEqual(exc.exception.status_code, status)
        self.assertEqual(exc.exception.detail["code"], code)
        self.assertNotIn("secret", str(exc.exception.detail))

    async def test_json_fallback_and_settings_per_request(self):
        for stream in (True, False):
            self.response = httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})
            self.assertEqual(await self.collect(stream), ["ok"])
            request = self.requests[-1]
            self.assertEqual(json.loads(request.content)["stream"], stream)
            os.environ.update(HER_BASE_URL="http://127.0.0.1:3425/v1", HER_API_KEY="", HER_MODEL="local")
        remote, local = self.requests
        self.assertEqual(remote.headers["authorization"], "Bearer secret")
        self.assertNotIn("authorization", local.headers)
        self.assertEqual(local.headers["accept-encoding"], "identity")
        self.assertNotEqual(remote.headers["accept-encoding"], "identity")
        self.assertEqual(str(local.url), "http://127.0.0.1:3425/v1/chat/completions")
        self.assertEqual(json.loads(local.content)["model"], "local")
        remote_pool = self.client._pool(remote.url)
        local_pool = self.client._pool(local.url)
        self.assertTrue(remote_pool.trust_env)
        self.assertFalse(local_pool.trust_env)
        await self.client.aclose()
        self.assertTrue(remote_pool.is_closed and local_pool.is_closed)

    async def test_local_pool_reused_with_longer_idle_window(self):
        os.environ["HER_BASE_URL"] = "http://127.0.0.1:3425/v1"
        with patch("model_client.httpx.AsyncClient", wraps=httpx.AsyncClient) as constructor:
            for stall in (False, True):
                body = self.events(DELTA + b"data: [DONE]\n\n", stall=stall)
                self.assertEqual(await asyncio.wait_for(self.collect(), 1), ["你"])
                self.assertTrue(body.closed)
                self.assertEqual(body.exhausted, not stall)
                self.assertEqual(self.requests[-1].headers["accept-encoding"], "identity")
            constructor.assert_called_once()
            self.assertEqual(constructor.call_args.kwargs["limits"].keepalive_expiry, 120)

    async def test_invalid_configuration_never_sent(self):
        for base in ("https://", "https://x:0", "https://x:65536", "https://x:abc", "https://x:",
                     "https://x?#", "https://secret@x", "http://localhost", "http://127.0.0.1.example",
                     "http://127.0.0.1@example", "http://127.0.0.1:99999", "https://a\\b"):
            with self.subTest(base=base), patch.dict(os.environ, HER_BASE_URL=base):
                await self.failure("model_config", 503)
        self.assertFalse(self.requests)

    async def test_routing_and_report(self):
        os.environ.update(HER_FAST_MODEL="quick", HER_QUALITY_MODEL="deep")
        for mode, question, expected in [
            ("auto", "你好", "quick"), ("auto", "分析一下", "deep"), ("auto", "甲？乙？", "deep"),
            ("auto", "长" * 400, "deep"), ("auto", "中" * 200, "example"), ("default", "你好", "example"),
            ("fast", "分析一下", "quick"), ("quality", "你好", "deep"),
        ]:
            with self.subTest(mode=mode, expected=expected):
                messages = [{"role": "user", "content": "分析历史"}, {"role": "user", "content": question}]
                self.response = httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})
                await self.collect(messages=messages, mode=mode)
                self.assertEqual(json.loads(self.requests[-1].content)["model"], expected)
                self.assertEqual(self.report, {"model": expected, "attempts": 1})
        with self.assertRaises(HTTPException):
            await self.collect(mode="unknown")
        self.assertEqual(self.report, {"attempts": 0})

    async def test_question_routes_independently_of_memory(self):
        os.environ.update(HER_FAST_MODEL="quick", HER_QUALITY_MODEL="deep")
        messages = [{"role": "user", "content": "请分析记忆" * 100 + "你好"}]
        for question, mode, expected in [("你好", "auto", "quick"), (None, "auto", "deep"),
                                         ("", "auto", "example"), ("你好", "quality", "deep")]:
            self.events(DELTA + b"data: [DONE]\n\n")
            stream = self.client.generate(messages, mode=mode, question=question, report=self.report)
            self.assertEqual([text async for text in stream], ["你"])
            self.assertEqual(self.report, {"model": expected, "attempts": 1})
            self.assertEqual(json.loads(self.requests[-1].content),
                             {"messages": messages, "stream": True, "model": expected})

    async def test_explicit_fallback_once_on_same_gateway(self):
        os.environ["HER_FALLBACK_MODEL"] = "backup"
        for status in (404, 429):
            self.events(DELTA + b"data: [DONE]\n\n")
            self.response = [httpx.Response(status), self.response]
            self.assertEqual(await self.collect(), ["你"])
            first, second = self.requests[-2:]
            self.assertEqual(first.url, second.url)
            self.assertEqual(first.headers["authorization"], second.headers["authorization"])
            self.assertEqual(json.loads(first.content)["model"], "example")
            self.assertEqual(json.loads(second.content)["model"], "backup")
            self.assertEqual(self.report, {"model": "backup", "attempts": 2})
        self.response = [httpx.Response(404), httpx.Response(429)]
        await self.failure("model_rate_limit")
        self.assertEqual(self.report, {"model": "backup", "attempts": 2})

    async def test_no_implicit_or_unsafe_retry(self):
        for fallback in ("", "example"):
            os.environ["HER_FALLBACK_MODEL"] = fallback
            self.response = httpx.Response(429)
            await self.failure("model_rate_limit")
            self.assertEqual(self.report["attempts"], 1)
        os.environ["HER_FALLBACK_MODEL"] = "backup"
        for response in (httpx.Response(401), httpx.Response(403), httpx.Response(503),
                         httpx.ReadTimeout("secret"), httpx.ConnectError("secret")):
            self.response = response
            with self.assertRaises(HTTPException):
                await self.collect()
            self.assertEqual(self.report, {"model": "example", "attempts": 1})
        self.events(DELTA + b'data: {"error":{"code":429}}\n\n')
        await self.failure("model_stream")
        self.assertEqual(self.report["attempts"], 1)
        self.assertEqual(len(self.requests), 8)

    async def test_fragmented_stream(self):
        body = self.events(b': heartbeat\n\ndata: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'
                           + DELTA + DELTA + b'data: {"choices":[]}\n\ndata: [DONE]\n\n', stall=True)
        self.assertEqual(await self.collect(), ["你", "你"])
        self.assertTrue(body.closed)

    async def test_missing_done_and_error_after_delta(self):
        self.events(DELTA)
        await self.failure("model_incomplete")
        self.events(DELTA + b'data: {"error":"secret"}\n\n')
        await self.failure("model_stream")

    async def test_incomplete_finish_rejected_even_with_done(self):
        for reason, code in [("length", "model_incomplete"), ("content_filter", "model_filtered")]:
            with self.subTest(reason=reason):
                choice = {"finish_reason": reason, "message": {"content": "partial"}}
                self.response = httpx.Response(200, json={"choices": [choice]})
                await self.failure(code)
                packet = json.dumps({"choices": [{"finish_reason": reason, "delta": {}}]})
                body = self.events(DELTA + f"data: {packet}\n\ndata: [DONE]\n\n".encode())
                await self.failure(code)
                self.assertTrue(body.closed)

    async def test_failures(self):
        for status, code in [(401, "model_auth"), (429, "model_rate_limit"), (500, "model_http")]:
            self.response = httpx.Response(status, text="secret")
            await self.failure(code)
        self.response = httpx.Response(200, text="secret")
        await self.failure("model_response")
        self.response = httpx.ConnectError("secret")
        await self.failure("model_network")
        self.response = httpx.ReadTimeout("secret")
        await self.failure("model_timeout", 504)
        self.events(b"data: [DONE]\n\n")
        await self.failure("model_empty")

    async def test_limits(self):
        with patch("model_client.MAX_OUTPUT_CHARS", 1):
            body = self.events(DELTA * 2)
            await self.failure("model_too_large")
            self.assertTrue(body.closed)
        with patch("model_client.MAX_RESPONSE_BYTES", 8):
            self.events(b":" + b"x" * 20)
            await self.failure("model_too_large")

    async def test_fallback_shares_original_deadline(self):
        os.environ["HER_FALLBACK_MODEL"] = "backup"
        body = self.events(b"", stall=True)
        self.response = [httpx.Response(429), self.response]
        with patch("model_client.TOTAL_TIMEOUT", 0.1), patch("model_client.asyncio.timeout_at", wraps=asyncio.timeout_at) as timer:
            await self.failure("model_timeout", 504)
        self.assertEqual(timer.call_count, 1)
        self.assertEqual(self.report, {"model": "backup", "attempts": 2})
        self.assertTrue(body.closed)

    async def test_deadline_closes_response(self):
        body = self.events(DELTA, stall=True)
        with patch("model_client.TOTAL_TIMEOUT", 0.05):
            await self.failure("model_timeout", 504)
        self.assertTrue(body.closed)

    async def test_cancel_or_stop_closes_response(self):
        os.environ["HER_FALLBACK_MODEL"] = "backup"
        body = self.events(DELTA, stall=True)
        task = asyncio.create_task(self.collect())
        await asyncio.wait_for(body.waiting.wait(), 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(self.report["attempts"], 1)
        self.assertEqual(len(self.requests), 1)
        self.assertTrue(body.closed)
        body = self.events(DELTA, stall=True)
        async with aclosing(self.client.generate([])) as chunks:
            self.assertEqual(await anext(chunks), "你")
        self.assertTrue(body.closed)
