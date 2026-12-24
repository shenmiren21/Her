"""OpenAI-compatible chat completions for a single application lifespan."""
import asyncio
import json
import os
import re
from contextlib import aclosing
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException

TOTAL_TIMEOUT = 45
LOCAL_KEEPALIVE_SECONDS = 120
LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")
MAX_OUTPUT_CHARS = 32_000
MAX_RESPONSE_BYTES = 8 * 1024 * 1024


def _error(code, message, status=502):
    return HTTPException(status, {"code": code, "message": message})


def _configuration():
    base = os.getenv("HER_BASE_URL", "").rstrip("/")
    model = os.getenv("HER_MODEL", "").strip()
    key = os.getenv("HER_API_KEY", "")
    try:
        parts = urlsplit(base)
        url = httpx.URL(base + "/chat/completions")
        local = parts.scheme == "http" and parts.hostname == url.host == "127.0.0.1"
        if (
            not model or not parts.hostname or not url.host
            or (parts.scheme != "https" and not local)
            or parts.username is not None or parts.netloc.endswith(":")
            or parts.port == 0 or re.search(r"[\s\x00-\x1f\x7f\\?#]", base)
            or not re.fullmatch(r"[!-~]*", key)
        ):
            raise ValueError
    except (ValueError, httpx.InvalidURL):
        raise _error("model_config", "请检查模型名称、密钥及 HTTPS 或本机 127.0.0.1 接口地址", 503) from None
    headers = {"Authorization": "Bearer " + key} if key else {}
    return url, model, headers


def _models(messages, mode, default, question):
    if mode == "auto":
        if question is None:
            question = next((m["content"] for m in reversed(messages) if m["role"] == "user"), "")
        question = question.strip()
        if (len(question) >= 400 or len(re.findall(r"[?？]+", question)) >= 2
                or re.search(r"分析|比较|对比|策略|权衡|复盘|推理|详细|分步骤|\b(analy[sz]e|compare|strategy)\b", question, re.I)):
            mode = "quality"
        elif 0 < len(question) <= 120:
            mode = "fast"
        else:
            mode = "default"
    if mode not in ("default", "fast", "quality"):
        raise _error("model_mode", "无效的模型模式", 422)
    primary = default
    if mode != "default":
        primary = os.getenv(f"HER_{mode.upper()}_MODEL", "").strip() or default
    fallback = os.getenv("HER_FALLBACK_MODEL", "").strip()
    return (primary, fallback) if fallback and fallback != primary else (primary,)


def _check_status(status):
    if status in (401, 403):
        raise _error("model_auth", "模型服务拒绝访问，请检查密钥和权限")
    if status == 429:
        raise _error("model_rate_limit", "模型服务限流，请稍后重试")
    if not 200 <= status < 300:
        raise _error("model_http", f"模型服务返回 HTTP {status}，请检查接口和模型配置")


async def _body(response):
    size = 0
    async for chunk in response.aiter_bytes():
        size += len(chunk)
        if size > MAX_RESPONSE_BYTES:
            raise _error("model_too_large", "模型响应过大")
        yield chunk


async def _events(chunks):
    # HTTP chunks may split both SSE lines and UTF-8 characters.
    pending = bytearray()
    data = []
    async for chunk in chunks:
        lines = chunk.split(b"\n")
        pending.extend(lines[0])
        if len(lines) == 1:
            continue
        lines[0] = pending
        pending = bytearray(lines.pop())
        for raw in lines:
            line = raw.rstrip(b"\r")
            if line.startswith(b"data:"):
                data.append(line[5:].lstrip(b" "))
            elif not line and data:
                yield b"\n".join(data).decode("utf-8")
                data.clear()


def _check_finish(choice):
    reason = choice.get("finish_reason")
    if reason == "length":
        raise _error("model_incomplete", "模型回复达到长度限制，请缩短提问后重试")
    if reason == "content_filter":
        raise _error("model_filtered", "模型服务已过滤回复，请调整提问")


async def _contents(response):
    mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if mime != "text/event-stream":
        body = bytearray()
        async for chunk in _body(response):
            body.extend(chunk)
        choice = json.loads(body)["choices"][0]
        _check_finish(choice)
        yield choice["message"]["content"]
        return

    chunks = _body(response)
    async for event in _events(chunks):
        if event.strip() == "[DONE]":
            # HTTP/1.1 needs the end-of-message marker to reuse the socket. A
            # gateway that keeps SSE open after [DONE] must not delay completion.
            if response.request.url.host in LOOPBACK_HOSTS:
                try:
                    async with asyncio.timeout(0.01):
                        await anext(chunks, None)
                except (TimeoutError, httpx.HTTPError):
                    pass
            return
        packet = json.loads(event)
        if "error" in packet:
            raise _error("model_stream", "模型服务返回错误，请重试")
        choices = packet["choices"]
        if choices == []:  # Optional usage record.
            continue
        _check_finish(choices[0])
        content = choices[0]["delta"].get("content")
        if content is not None:
            yield content
    raise _error("model_incomplete", "模型响应中断，请重试")


class ModelClient:
    def __init__(self, *, transport=None):
        self._transport = transport
        self._pools = {}
        self._closed = False

    def _pool(self, url):
        if self._closed:
            raise RuntimeError("ModelClient is closed")
        trust_env = url.host not in LOOPBACK_HOSTS
        if trust_env not in self._pools:
            options = {}
            if not trust_env:
                options["limits"] = httpx.Limits(max_connections=100, max_keepalive_connections=20,
                                               keepalive_expiry=LOCAL_KEEPALIVE_SECONDS)
                options["headers"] = {"Accept-Encoding": "identity"}
            self._pools[trust_env] = httpx.AsyncClient(
                transport=self._transport, trust_env=trust_env, timeout=TOTAL_TIMEOUT, **options
            )
        return self._pools[trust_env]

    async def aclose(self):
        self._closed = True
        await asyncio.gather(*(pool.aclose() for pool in self._pools.values()))

    async def _request(self, url, headers, payload, models, report):
        pool = self._pool(url)
        for attempt, model in enumerate(models, 1):
            report.update(model=model, attempts=attempt)
            payload["model"] = model
            async with pool.stream("POST", url, headers=headers, json=payload) as response:
                # Only an explicit refusal before reading any content permits a second POST.
                if response.status_code in (404, 429) and attempt < len(models):
                    continue
                _check_status(response.status_code)
                size = 0
                has_text = False
                async for text in _contents(response):
                    if not isinstance(text, str):
                        raise ValueError
                    size += len(text)
                    if size > MAX_OUTPUT_CHARS:
                        raise _error("model_too_large", "模型回复过长，请缩短提问后重试")
                    text.encode("utf-8")  # Reject unpaired surrogates before forwarding or storing.
                    if text:
                        has_text = has_text or bool(text.strip())
                        yield text
                if not has_text:
                    raise _error("model_empty", "模型未返回有效文字，请重试")
                return

    async def generate(self, messages, stream=True, *, mode="auto", report=None, question=None):
        if report is None:
            report = {}
        report.pop("model", None)
        report["attempts"] = 0
        url, default, headers = _configuration()
        models = _models(messages, mode, default, question)
        payload = {"messages": messages, "stream": stream}
        loop = asyncio.get_running_loop()
        deadline = loop.time() + TOTAL_TIMEOUT
        try:
            async with aclosing(self._request(url, headers, payload, models, report)) as chunks:
                while True:
                    # Never leave a timeout active while control is with the caller.
                    if loop.time() >= deadline:
                        raise TimeoutError
                    async with asyncio.timeout_at(deadline):
                        text = await anext(chunks, None)
                    if text is None:
                        return
                    yield text
        except (TimeoutError, httpx.TimeoutException):
            raise _error("model_timeout", "模型请求超时，请稍后重试", 504) from None
        except httpx.HTTPError:
            raise _error("model_network", "模型连接失败，请检查网络和服务地址") from None
        except (ValueError, KeyError, IndexError, TypeError, AttributeError, RecursionError):
            raise _error("model_response", "模型响应格式异常，请检查接口兼容性") from None
