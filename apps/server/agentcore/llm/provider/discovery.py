"""Model discovery (``GET /models``) for the OpenAI-compatible provider."""

from __future__ import annotations

from typing import Any

import httpx

from agentcore.core.errors import (
    InferenceTokenExpiredError,
    LLMAuthError,
    LLMError,
    LLMInvalidResponseError,
)
from agentcore.core.task_cancel import raise_if_task_cancelled
from agentcore.llm.errors import body_preview, is_balance_exhausted
from agentcore.llm.provider.error_mapping_types import (
    insufficient_balance_error,
    typed_client_error,
)
from agentcore.llm.provider.network import probe_connect_error


async def list_models(provider: Any) -> list[str]:
    """Discover the endpoint's real model ids via the OpenAI-standard ``GET /models``.

    Returns the ``data[].id`` list (order preserved, de-duped). Raises ``LLMError``
    on any transport / non-2xx / malformed-body failure so the caller (the model
    catalog) can degrade gracefully instead of surfacing a 500 — this is a
    best-effort discovery probe, never a turn-critical path.
    """
    try:
        response = await provider._client.get(
            "/models", headers=provider._auth_headers() or None
        )
    except httpx.HTTPError as e:
        raise_if_task_cancelled(e)
        raise probe_connect_error(provider._display_name, e) from e
    code = response.status_code
    if 400 <= code < 500:
        typed = typed_client_error(provider._name, status=code, body=response.content)
        if typed is not None:
            raise typed
    if code in (401, 403):
        if provider._is_inference_hop:
            raise InferenceTokenExpiredError(
                upstream_status=code,
                upstream_body_preview=body_preview(response.content),
            )
        if is_balance_exhausted(response.content):
            raise insufficient_balance_error(
                provider_name=provider._name,
                display_name=provider._display_name,
                status=code,
                body=response.content,
            )
        raise LLMAuthError(
            provider_name=provider._name,
            display_name=provider._display_name,
            upstream_status=code,
            upstream_body_preview=body_preview(response.content),
        )
    if code == 402:
        raise insufficient_balance_error(
            provider_name=provider._name,
            display_name=provider._display_name,
            status=code,
            body=response.content,
        )
    if code >= 400:
        raise LLMError(f"{provider._display_name} 列出模型失败（HTTP {code}）")
    try:
        data = response.json()
    except ValueError as e:
        raise LLMInvalidResponseError(
            f"{provider._display_name} 模型列表响应格式无效"
        ) from e
    items = data.get("data") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise LLMError(f"{provider._display_name} 模型列表响应缺少 data 字段")
    ids: list[str] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        model_id = str(item.get("id") or "").strip()
        if model_id and model_id not in seen:
            seen.add(model_id)
            ids.append(model_id)
    return ids
