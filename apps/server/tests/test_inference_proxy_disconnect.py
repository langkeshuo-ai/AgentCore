"""Real TCP cancellation through the production inference route, before first SSE.

Only auth/credential/DB gates are replaced; routing, provider HTTP and both TCP
hops are real. No ASGITransport (it does not reproduce a client disconnect).
"""
from __future__ import annotations

import asyncio
import contextlib
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import uvicorn
from fastapi import FastAPI

from agentcore.api.routes.inference import proxy
from agentcore.llm.resolve import ModelConfig

pytestmark = pytest.mark.asyncio


async def test_disconnect_before_first_chunk_closes_only_own_upstream(monkeypatch):
    received = {name: asyncio.Event() for name in ("target", "peer")}
    released = {name: asyncio.Event() for name in received}
    disconnected = {name: asyncio.Event() for name in received}
    calls = []
    handlers = set()

    async def upstream(reader, writer):
        task = asyncio.current_task()
        handlers.add(task)
        waits = []
        try:
            headers = (await reader.readuntil(b"\r\n\r\n")).decode()
            length = next(int(line.split(":", 1)[1]) for line in headers.splitlines()
                          if line.lower().startswith("content-length:"))
            body = json.loads(await reader.readexactly(length))
            name = body["messages"][-1]["content"]
            calls.append(name)
            received[name].set()
            eof = asyncio.create_task(reader.read())
            release = asyncio.create_task(released[name].wait())
            waits = [eof, release]
            done, _ = await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
            if eof in done:
                assert eof.result() == b""
                disconnected[name].set()
                return
            data = ('data: ' + json.dumps({"choices": [{"delta": {"content": name},
                     "finish_reason": "stop"}]}) + '\n\ndata: [DONE]\n\n').encode()
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n"
                         + f"Content-Length: {len(data)}\r\nConnection: close\r\n\r\n".encode()
                         + data)
            await writer.drain()
        finally:
            for wait in waits:
                wait.cancel()
            await asyncio.gather(*waits, return_exceptions=True)
            writer.close()
            with contextlib.suppress(ConnectionError):
                await writer.wait_closed()
            handlers.discard(task)

    upstream_server = await asyncio.start_server(upstream, "127.0.0.1", 0)
    upstream_port = upstream_server.sockets[0].getsockname()[1]
    cfg = ModelConfig(model="surface-fixture", api_key="loopback-fixture-only",
                      base_url=f"http://127.0.0.1:{upstream_port}/v1", source="byok", purpose="chat")
    monkeypatch.setattr(proxy, "_resolve_inference_credentials", AsyncMock(return_value=cfg))
    monkeypatch.setattr(proxy, "_resolve_profile_reasoning_effort", AsyncMock(return_value=None))
    monkeypatch.setattr(proxy, "enforce_inference_proxy_rate_limit", AsyncMock())
    monkeypatch.setattr(proxy, "release_request_db_before_sse", AsyncMock())
    monkeypatch.setattr(proxy, "_record_proxy_spend", AsyncMock())
    app = FastAPI()
    app.include_router(proxy.router, prefix="/v1")
    app.dependency_overrides[proxy.inference_user] = lambda: SimpleNamespace(user_id="fixture-user")
    app.dependency_overrides[proxy.get_db] = lambda: None
    app.dependency_overrides[proxy.get_cost_event_repo] = lambda: None
    started = asyncio.Event()

    class Server(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets=sockets)
            started.set()

    server = Server(uvicorn.Config(app, host="127.0.0.1", port=0, lifespan="off",
                                   log_level="warning", timeout_graceful_shutdown=5))
    server.install_signal_handlers = lambda: None
    serving = asyncio.create_task(server.serve())
    clients = []
    try:
        await asyncio.wait_for(started.wait(), 10)
        port = server.servers[0].sockets[0].getsockname()[1]

        async def send(name):
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            clients.append(writer)
            body = json.dumps({"model": "surface-fixture", "stream": True,
                               "messages": [{"role": "user", "content": name}]}).encode()
            writer.write(b"POST /v1/inference/v1/chat/completions HTTP/1.1\r\n"
                         + b"Host: 127.0.0.1\r\nContent-Type: application/json\r\n"
                         + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode()
                         + body)
            await writer.drain()
            await asyncio.wait_for(received[name].wait(), 5)
            return reader, writer

        _, target = await send("target")
        peer_reader, _ = await send("peer")
        target.close()
        await target.wait_closed()
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(disconnected["target"].wait(), 3)
        assert disconnected["target"].is_set(), "Stopped client left its pre-first-byte upstream connected"
        assert not disconnected["peer"].is_set(), "Stopping target also disconnected peer"
        released["peer"].set()
        response = (await asyncio.wait_for(peer_reader.read(), 5)).decode()
        assert "200 OK" in response and '"content": "peer"' in response and "[DONE]" in response
        assert calls == ["target", "peer"], "Disconnect must not retry either request"
    finally:
        for event in released.values():
            event.set()
        for writer in clients:
            writer.close()
            with contextlib.suppress(ConnectionError):
                await writer.wait_closed()
        server.should_exit = True
        await asyncio.wait_for(serving, 10)
        upstream_server.close()
        await upstream_server.wait_closed()
        if handlers:
            await asyncio.wait_for(asyncio.gather(*list(handlers)), 5)
