"""Anthropic Messages API leaf — ``POST /messages`` for OpenCode Zen/Go Claude ids."""

from __future__ import annotations

import httpx

from agentcore.core.errors import LLMError
from agentcore.core.logging import get_logger
from agentcore.llm.provider.anthropic_messages import (
    ANTHROPIC_VERSION,
    AnthropicSseAssembler,
    ParsedUnaryMessage,
    _anthropic_error_message,
    build_messages_payload,
    parse_unary_message,
    usage_from_anthropic,
)
from agentcore.llm.provider.native_leaf import NativeLeafBase
from agentcore.llm.provider.openai_compatible import _leaf_http_headers
from agentcore.llm.provider.protocol import LLMRequest, TokenUsage

_MESSAGES_PATH = "/messages"

logger = get_logger(__name__)


class AnthropicMessagesProvider(NativeLeafBase):
    """OpenCode ``/messages`` leaf. Same credentials as the chat/completions sibling."""

    _logger = logger
    path = _MESSAGES_PATH
    sse_assembler = AnthropicSseAssembler

    def _call_headers(self, payload: dict | None = None) -> dict[str, str]:
        from agentcore.tools.defer_loading import anthropic_tool_search_headers

        headers = {
            **super()._call_headers(),
            "anthropic-version": ANTHROPIC_VERSION,
        }
        if payload:
            headers.update(anthropic_tool_search_headers(payload))
        return headers

    def _headers_for(self, payload: dict | None) -> dict[str, str]:
        return self._call_headers(payload)

    def _build_payload(self, request: LLMRequest, *, stream: bool) -> dict:
        return build_messages_payload(request, stream=stream, vendor_id=self._vendor_id)

    def _parse_unary(self, data: dict) -> ParsedUnaryMessage:
        return parse_unary_message(data)

    def _usage_from(self, usage_raw: dict | None) -> TokenUsage:
        return usage_from_anthropic(usage_raw)

    def _check_error_payload(self, data: dict) -> None:
        if data.get("error") or data.get("type") == "error":
            raise LLMError(_anthropic_error_message(data))

    def _probe_payload(self, model: str) -> dict:
        return {
            "model": model,
            "max_tokens": 16,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": False,
        }

    def _probe_tools_payload(self, model: str) -> dict:
        return {
            "model": model,
            "max_tokens": 256,
            "messages": [{"role": "user", "content": "ping"}],
            "tools": [
                {
                    "name": "noop",
                    "description": "probe",
                    "input_schema": {"type": "object", "properties": {}},
                }
            ],
            "stream": False,
        }

    async def list_models(self) -> list[str]:
        try:
            response = await self._client.get(
                "/models",
                headers={
                    **_leaf_http_headers(
                        api_key=self._api_key,
                        base_url=self._base_url,
                        extra=self._extra_headers,
                    ),
                    "anthropic-version": ANTHROPIC_VERSION,
                },
            )
        except httpx.HTTPError:
            return []
        if response.status_code >= 400:
            return []
        try:
            data = response.json()
        except ValueError:
            return []
        rows = data.get("data") if isinstance(data, dict) else None
        if not isinstance(rows, list):
            return []
        ids: list[str] = []
        seen: set[str] = set()
        for row in rows:
            mid = row.get("id") if isinstance(row, dict) else None
            if isinstance(mid, str) and mid and mid not in seen:
                seen.add(mid)
                ids.append(mid)
        return ids
