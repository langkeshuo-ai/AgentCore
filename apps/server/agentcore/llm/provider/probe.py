"""Connectivity and tool-support probes for the OpenAI-compatible provider."""

from __future__ import annotations

import json
from typing import Any, Literal

import httpx

from agentcore.core.errors import LLMError
from agentcore.core.task_cancel import raise_if_task_cancelled
from agentcore.llm.errors import (
    body_preview,
    client_error_message,
    is_auth_rejection,
    is_balance_exhausted,
    upstream_client_error,
)
from agentcore.llm.provider.error_mapping_types import (
    insufficient_balance_error,
    typed_client_error,
)
from agentcore.llm.provider.network import probe_connect_error
from agentcore.llm.provider.wire import _PROBE_TOOLS_MAX_TOKENS, _PROBE_TOOLS_RETRY
from agentcore.llm.provider.wire_dialect import resolve_wire_dialect
from agentcore.llm.provider.wire_rejections import _is_tools_unsupported_rejection


async def probe(provider: Any, *, model: str, log: Any) -> None:
    dialect = resolve_wire_dialect(model, base_url=provider._base_url)
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": "ping"}],
        "stream": False,
    }
    dialect.apply_token_limit(payload, 1)
    try:
        response = await provider._client.post(
            "/chat/completions",
            json=payload,
            headers=provider._request_headers() or None,
        )
    except httpx.HTTPError as e:
        raise_if_task_cancelled(e)
        raise probe_connect_error(provider._display_name, e) from e
    code = response.status_code
    # 429 = authenticated but throttled — treat as reachable without body parse.
    if code == 429:
        return
    if code < 300:
        require_chat_completions_body(provider, response.content)
        return
    if 400 <= code < 500:
        typed = typed_client_error(provider._name, status=code, body=response.content)
        if typed is not None:
            raise typed
    if code in (401, 403):
        preview = body_preview(response.content)
        log.warning(
            "llm.client_error",
            provider=provider._name,
            status_code=code,
            body_preview=preview,
        )
        if is_balance_exhausted(response.content):
            raise insufficient_balance_error(
                provider_name=provider._name,
                display_name=provider._display_name,
                status=code,
                body=response.content,
            )
        if is_auth_rejection(code, response.content):
            raise LLMError(
                f"{provider._display_name} API Key 无效或无权限（鉴权失败），请检查后重试",
                upstream_status=code,
                upstream_body_preview=preview,
            )
        raise upstream_client_error(
            client_error_message(provider._display_name, code, response.content),
            status=code,
            body=response.content,
        )
    if code == 402:
        raise insufficient_balance_error(
            provider_name=provider._name,
            display_name=provider._display_name,
            status=code,
            body=response.content,
        )
    if code == 404:
        # Must read body: model-id 404s (Not found the model / resource_not_found)
        # must not be mislabelled as a bad base_url.
        raise LLMError(
            client_error_message(provider._display_name, code, response.content)
        )
    if code >= 500:
        raise LLMError(f"上游模型服务暂时不可用（{code}），请稍后再试")
    raise LLMError(f"{provider._display_name} 连通测试失败（HTTP {code}）")


def require_chat_completions_body(provider: Any, content: bytes | str | None) -> None:
    """Reject 2xx HTML / non-JSON / non-chat shells that used to soft-green probe."""
    if isinstance(content, bytes):
        text = content.decode("utf-8", errors="replace").strip()
    else:
        text = (content or "").strip()
    if not text:
        raise LLMError(
            f"{provider._display_name} 连通测试返回空响应。"
            "请确认 Base URL 是 API 根（控制台域名会补 /v1）与 API Key。"
        )
    lowered = text[:2000].lower()
    if "<html" in lowered or "<!doctype" in lowered or '<div id="root"' in lowered:
        raise LLMError(
            f"{provider._display_name} 连通测试返回了网页而非模型接口。"
            "请确认 Base URL 是 API 根（控制台域名会补 /v1）。"
        )
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise LLMError(
            f"{provider._display_name} 连通测试响应不是合法 JSON。"
            "请确认 Base URL 是 API 根（控制台域名会补 /v1）。"
        ) from e
    if not isinstance(data, dict):
        raise LLMError(f"{provider._display_name} 连通测试响应格式无效（非对象）")
    if data.get("error"):
        err = data["error"]
        err_text = err if isinstance(err, str) else json.dumps(err, ensure_ascii=False)
        raise LLMError(
            f"{provider._display_name} 连通测试被上游拒绝：{err_text[:200]}"
        )
    choices = data.get("choices")
    if not isinstance(choices, list):
        raise LLMError(
            f"{provider._display_name} 连通测试响应缺少 choices，不是 chat completions。"
            "请检查 Base URL 是否指向 OpenAI 兼容接口（通常含 /v1）。"
        )


async def probe_tools(provider: Any, *, model: str) -> bool | None:
    """Probe whether the endpoint *accepts* tool calling (three-state).

    - ``True``: strong evidence — response included ``tool_calls``
    - ``False``: 4xx body clearly rejects tools / tools parameters
    - ``None``: unknown — 2xx without tool_calls, timeout, network, 429,
      auth errors, or any ambiguous failure (never pretend False)

    Strategy: try ``tool_choice="required"`` first; on HTTP 400 when the
    dialect allows (``retry_forced_tool_choice_on_400``, e.g. DeepSeek V4)
    fall back to omitting tool_choice.
    """
    outcome = await probe_tools_once(provider, model=model, tool_choice="required")
    if outcome == _PROBE_TOOLS_RETRY:
        outcome = await probe_tools_once(provider, model=model, tool_choice=None)
    if outcome == _PROBE_TOOLS_RETRY:
        return None
    return outcome


async def probe_tools_once(
    provider: Any, *, model: str, tool_choice: str | None
) -> bool | None | Literal["retry_without_required"]:
    dialect = resolve_wire_dialect(model, base_url=provider._base_url)
    payload: dict = {
        "model": model,
        "messages": [{"role": "user", "content": "Call the dummy tool."}],
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": "dummy_probe",
                    "description": "Connectivity probe",
                    "parameters": {"type": "object", "properties": {}},
                },
            }
        ],
        "stream": False,
    }
    dialect.apply_token_limit(payload, _PROBE_TOOLS_MAX_TOKENS)
    if tool_choice is not None:
        payload["tool_choice"] = tool_choice
    try:
        response = await provider._client.post(
            "/chat/completions",
            json=payload,
            headers=provider._request_headers() or None,
        )
    except (httpx.TimeoutException, httpx.HTTPError):
        return None
    code = response.status_code
    if code == 429 or code >= 500:
        return None
    if 200 <= code < 300:
        try:
            data = response.json()
        except ValueError:
            return None
        choices = data.get("choices") or []
        if not choices:
            return None
        message = choices[0].get("message") or {}
        return True if message.get("tool_calls") else None
    # Dialect-gated: forced tool_choice 400 → retry without it.
    if (
        code == 400
        and tool_choice == "required"
        and dialect.retry_forced_tool_choice_on_400
    ):
        return _PROBE_TOOLS_RETRY
    try:
        body = response.text or ""
    except Exception:  # noqa: BLE001 — body read is best-effort for classification
        body = ""
    if _is_tools_unsupported_rejection(code, body):
        return False
    return None
