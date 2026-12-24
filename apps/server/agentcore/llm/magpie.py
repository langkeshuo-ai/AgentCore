"""Read-only discovery and model admission for the local Magpie gateway.

Contract: https://usemagpie.ai/docs/integrate. The gateway owns suppliers and
secrets. Only its documented settings port is read; no config is ever written.

[INPUT]: Local network policy, documented settings port, loopback gateway HTTP.
[OUTPUT]: Validated catalog, chat-model admission, opaque credentials and status.
[POS]: Local Magpie discovery boundary shared by catalog, profiles and resolve.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
"""

from __future__ import annotations

import asyncio
import copy
import json
import os
import time
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from agentcore.config.local import is_local_mode, local_network_policy
from agentcore.core.error_codes import ErrorCode
from agentcore.core.errors import LLMError
from agentcore.core.net import outbound_async_client
from agentcore.llm.credentials import LLMCredentials

_MESSAGES = {
    "unavailable": "暂时无法连接本机 Magpie，请确认 Magpie 已运行后重试。",
    "incompatible": "本机服务不是兼容的 Magpie，或模型目录格式无效。",
    "auth_required": "Magpie 拒绝了连接，请在 Magpie 中检查访问权限。",
    "empty_catalog": "Magpie 中没有可用的聊天模型，请在 Magpie 中启用模型。",
    "policy_blocked": "严格本地策略无法证明所有上游及 fallback 均在本机，已在发送前阻止请求。",
    "ready": "Magpie 已连接；模型可能按 Magpie 的既有路由访问云端。",
}
_APPLICATION_KEY = "magpie-agentcore"  # Public attribution, not a supplier secret.


class MagpieError(LLMError):
    status_code = 424

    def __init__(self, state: str, message: str | None = None, **kwargs):
        self.state = state if state in _MESSAGES and state != "ready" else "incompatible"
        self.code = ErrorCode(f"MAGPIE_{self.state.upper()}")
        super().__init__(message or _MESSAGES[self.state], credential_source="magpie", **kwargs)


def loopback_origin(value: str) -> str:
    """Accept only a plain HTTP origin with a literal loopback host.

    Wildcard *bind* addresses from runtime metadata normalize to IPv4 loopback;
    they never become dial targets. No DNS, userinfo, path, query or fragment.
    """
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError as exc:
        raise ValueError("Invalid local gateway origin") from exc
    if (
        parts.scheme != "http"
        or parts.username is not None
        or parts.password is not None
        or parts.path not in ("", "/")
        or parts.query
        or parts.fragment
        or not port
        or any(ord(char) < 33 for char in value)
    ):
        raise ValueError("Expected a plain loopback HTTP origin")
    host = parts.hostname
    if host in {"127.0.0.1", "localhost", "0.0.0.0", "::"}:
        return f"http://127.0.0.1:{port}"
    if host == "::1":
        return f"http://[::1]:{port}"
    raise ValueError("Remote gateway addresses are forbidden")


def require_local_egress(
    *, name: str, base_url: str, api_key: str, provider_id: str | None = None
) -> None:
    """Allow selected BYOK, Magpie or the scoped Sidecar hop; never platform keys."""
    if not is_local_mode():
        return
    try:
        parts = urlsplit(base_url)
        if (
            parts.scheme not in {"http", "https"}
            or not parts.hostname
            or parts.username is not None
            or parts.password is not None
            or parts.query
            or parts.fragment
        ):
            raise ValueError("Expected a plain HTTP API root")
        _ = parts.port
        if name == "user" and provider_id and api_key:
            if local_network_policy() != "magpie_managed":
                raise MagpieError("policy_blocked", "严格本地策略无法验证此供应商的下游路由。")
            return
        loopback_origin(base_url.removesuffix(parts.path))
    except ValueError as exc:
        raise MagpieError("policy_blocked", "模型地址不符合本地网络策略。") from exc
    # Sidecar keeps its existing scoped ticket and talks only to the local API.
    # Product authentication and model/network admission still run at that API.
    if name == "user" and parts.path.rstrip("/") == "/v1/inference/v1" and api_key:
        return
    if (
        name == "magpie"
        and parts.path.rstrip("/") == "/v1"
        and api_key == _APPLICATION_KEY
        and local_network_policy() == "magpie_managed"
    ):
        return
    raise MagpieError(
        "policy_blocked", "本地版仅允许已选择的 Magpie、自建服务商或本地 API 推理窄票链路。"
    )


def _settings_ports() -> list[int]:
    base = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    path = base / "magpie" / "settings.json"
    try:
        with path.open("rb") as stream:
            raw = stream.read(65537)
    except FileNotFoundError:
        return [3425]
    except OSError as exc:
        raise MagpieError("unavailable") from exc
    try:
        if len(raw) > 65536:
            raise ValueError("Oversized settings")
        data = json.loads(raw)
        port = data.get("port", 3425) if isinstance(data, dict) else None
        if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
            raise ValueError("Invalid gateway port")
    except (ValueError, UnicodeError) as exc:
        raise MagpieError("incompatible") from exc
    # A stale documented port can fall back only to Magpie's documented port.
    # Both candidates still need a fresh identity check, never a port scan.
    return list(dict.fromkeys((port, 3425)))


async def discover_ports() -> list[int]:
    return await asyncio.to_thread(_settings_ports)


def is_chat_model(row: dict) -> bool:
    # The chat-only endpoint omits kind. OpenAI's type="model" is not a kind.
    # Unknown explicit kinds still fail closed.
    kind = row.get("kind", "chat")
    return isinstance(kind, str) and kind in {"chat", "text"}


_NATIVE_ENDPOINTS = frozenset({"/v1/chat/completions", "/v1/responses", "/v1/messages"})


def native_endpoints(row: dict) -> tuple[str, ...]:
    """Return the supported native endpoints declared by one catalog row.

    Only a list of strings is valid. Missing or malformed declarations fail
    closed to an empty tuple so callers keep the legacy chat default.
    """
    raw = row.get("native_endpoints") if isinstance(row, dict) else None
    if not isinstance(raw, list) or not all(isinstance(item, str) for item in raw):
        return ()
    return tuple(dict.fromkeys(item for item in raw if item in _NATIVE_ENDPOINTS))


class MagpieConnection:
    def __init__(self, *, client: httpx.AsyncClient | None = None):
        self._client = client
        self._owns_client = client is None
        self._lock = asyncio.Lock()
        self._expires = 0.0
        self._rows: list[dict] = []
        self._origin: str | None = None
        self._version: str | None = None
        self._error: MagpieError | None = None

    def _admit(self) -> None:
        if not is_local_mode():
            raise MagpieError("policy_blocked", "Magpie 接入仅适用于独立本地运行模式。")
        if local_network_policy() != "magpie_managed":
            raise MagpieError("policy_blocked")

    async def _json(self, origin: str, path: str) -> dict:
        if self._client is None:
            self._client = outbound_async_client(timeout=httpx.Timeout(2.0), follow_redirects=False)
        # Per-request redirect denial also protects the injected production seam.
        async with self._client.stream(
            "GET",
            origin + path,
            headers={"Authorization": f"Bearer {_APPLICATION_KEY}"},
            follow_redirects=False,
            timeout=2.0,
        ) as response:
            if response.status_code in (401, 403):
                raise MagpieError("auth_required")
            # Timeout/throttling does not establish a protocol/version mismatch.
            # Reuse bounded discovery recovery; never replay inference here.
            if response.status_code in (408, 429) or response.status_code >= 500:
                raise MagpieError("unavailable")
            if response.status_code != 200:
                raise MagpieError("incompatible")
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > 2 * 1024 * 1024:
                    raise MagpieError("incompatible")
        try:
            data = json.loads(body)
        except (ValueError, UnicodeError) as exc:
            raise MagpieError("incompatible") from exc
        if not isinstance(data, dict):
            raise MagpieError("incompatible")
        return data

    async def _refresh(self) -> None:
        self._admit()
        async with self._lock:
            if time.monotonic() < self._expires:
                if self._error:
                    raise self._error
                return
            self._rows, self._origin, self._version = [], None, None
            last = MagpieError("unavailable")
            try:
                async with asyncio.timeout(10):
                    ports = await discover_ports()
                    for port in ports[:2]:
                        if (
                            isinstance(port, bool)
                            or not isinstance(port, int)
                            or not 1 <= port <= 65535
                        ):
                            raise MagpieError("incompatible")
                        origin = loopback_origin(f"http://127.0.0.1:{port}")
                        try:
                            identity = await self._json(origin, "/api/hello")
                            if identity.get("name") != "magpie":
                                raise MagpieError("incompatible")
                            # Only chat is in scope; kind=all also contains non-chat IDs.
                            data = await self._json(origin, "/v1/models")
                            rows = data.get("data")
                            if not isinstance(rows, list) or len(rows) > 10000:
                                raise MagpieError("incompatible")
                            ids: set[str] = set()
                            for row in rows:
                                model = row.get("id") if isinstance(row, dict) else None
                                if (
                                    not isinstance(model, str)
                                    or not model
                                    or model != model.strip()
                                    or len(model) > 2048
                                    or any(ord(c) < 32 for c in model)
                                    or model in ids
                                ):
                                    raise MagpieError("incompatible")
                                ids.add(model)
                            self._rows, self._origin = rows, origin
                            version = identity.get("version")
                            self._version = version if isinstance(version, str) else None
                            self._error = None
                            self._expires = time.monotonic() + 60
                            return
                        except httpx.HTTPError:
                            last = MagpieError("unavailable")
                        except MagpieError as exc:
                            last = exc
                            # Authentication rejection is never evaded by a second port.
                            if exc.state == "auth_required":
                                break
            except TimeoutError:
                last = MagpieError("unavailable")
            except MagpieError as exc:
                last = exc
            self._error, self._expires = last, time.monotonic() + 3
            raise last

    async def models(self) -> list[dict]:
        await self._refresh()
        return copy.deepcopy(self._rows)

    def cached_native_endpoints(self, model: str) -> tuple[str, ...]:
        """Read native endpoints from the cached catalog only; never performs I/O."""
        for row in self._rows:
            if isinstance(row, dict) and row.get("id") == model:
                return native_endpoints(row)
        return ()

    async def require_model(self, model: str | None) -> str:
        rows = [row for row in await self.models() if is_chat_model(row)]
        if not rows:
            raise MagpieError("empty_catalog")
        if model is None or model == "":
            if len(rows) == 1:
                return rows[0]["id"]
        elif any(row["id"] == model for row in rows):
            return model
        raise MagpieError(
            "policy_blocked", "请从 Magpie 当前目录重新选择聊天模型；不会替换旧选择。"
        )

    async def credentials(self, model: str) -> LLMCredentials:
        selected = await self.require_model(model)
        assert self._origin is not None  # Validated together with the cached catalog.
        return LLMCredentials(
            api_key=_APPLICATION_KEY,
            base_url=self._origin + "/v1",
            default_model=selected,
            source="magpie",
            vendor_id="magpie",
            label="Magpie",
        )

    async def status(self) -> dict:
        if not is_local_mode():
            return {
                "backend": "configured",
                "state": "disabled",
                "version": None,
                "model_count": 0,
                "network_policy": "magpie_managed",
                "message": "当前使用托管版模型配置。",
            }
        state = "ready"
        try:
            rows = await self.models()
            if not any(is_chat_model(row) for row in rows):
                state = "empty_catalog"
        except MagpieError as exc:
            state = exc.state
        return {
            "backend": "magpie",
            "state": state,
            "version": self._version,
            "model_count": sum(is_chat_model(row) for row in self._rows) if state == "ready" else 0,
            "network_policy": local_network_policy(),
            "message": _MESSAGES[state],
        }

    async def close(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None
        self._expires = 0
        self._rows, self._origin, self._version, self._error = [], None, None, None


magpie_connection = MagpieConnection()


async def default_chat_model(connection: MagpieConnection | None = None) -> str:
    """Stable first available chat model for a mainless fresh local default.

    Catalog order is deterministic (same gateway response → same id). Never used
    to replace an explicit selection; Magpie faults and empty catalogs raise the
    existing MagpieError states so callers keep their empty state + guide.
    """
    conn = connection or magpie_connection
    rows = [row for row in await conn.models() if is_chat_model(row)]
    if not rows:
        raise MagpieError("empty_catalog")
    return str(rows[0]["id"])
