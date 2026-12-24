"""Magpie protocol dispatch: follow catalog-declared native endpoints per request.

[INPUT]: Cached Magpie catalog native_endpoints; OpenAICompatibleProvider; OpenAIResponsesProvider.
[OUTPUT]: MagpieProtocolDispatchProvider selecting /responses or /chat/completions per model.
[POS]: Magpie egress leaf built by factory; never guesses protocol from opaque model IDs.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable

from agentcore.llm import magpie
from agentcore.llm.magpie import require_local_egress
from agentcore.llm.provider.openai_compatible import OpenAICompatibleProvider
from agentcore.llm.provider.protocol import LLMChunk, LLMRequest, LLMResponse
from agentcore.llm.provider.responses import OpenAIResponsesProvider


def _cached_native_endpoints(model: str) -> tuple[str, ...]:
    return magpie.magpie_connection.cached_native_endpoints(model)


class MagpieProtocolDispatchProvider:
    """Per-request Magpie leaf: responses-only models use /responses, others chat."""

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        display_name: str | None = None,
        native_endpoints_lookup: Callable[[str], tuple[str, ...]] | None = None,
    ) -> None:
        require_local_egress(name="magpie", base_url=base_url, api_key=api_key)
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._display_name = (display_name or "").strip() or "Magpie"
        self._native_endpoints_lookup = native_endpoints_lookup or _cached_native_endpoints
        self._chat: OpenAICompatibleProvider | None = None
        self._responses: OpenAIResponsesProvider | None = None

    @property
    def name(self) -> str:
        return "magpie"

    @property
    def display_name(self) -> str:
        return self._display_name

    @property
    def base_url(self) -> str:
        return self._base_url

    def _leaf_kwargs(self) -> dict:
        return {
            "name": "magpie",
            "api_key": self._api_key,
            "base_url": self._base_url,
            "display_name": self._display_name,
        }

    def _chat_leaf(self) -> OpenAICompatibleProvider:
        if self._chat is None:
            self._chat = OpenAICompatibleProvider(**self._leaf_kwargs())
        return self._chat

    def _responses_leaf(self) -> OpenAIResponsesProvider:
        if self._responses is None:
            self._responses = OpenAIResponsesProvider(**self._leaf_kwargs())
        return self._responses

    def _leaf(self, model: str) -> OpenAICompatibleProvider | OpenAIResponsesProvider:
        endpoints = self._native_endpoints_lookup(model)
        if "/v1/responses" in endpoints and "/v1/chat/completions" not in endpoints:
            return self._responses_leaf()
        return self._chat_leaf()

    def clone(self) -> MagpieProtocolDispatchProvider:
        return MagpieProtocolDispatchProvider(
            api_key=self._api_key,
            base_url=self._base_url,
            display_name=self._display_name,
            native_endpoints_lookup=self._native_endpoints_lookup,
        )

    async def complete(self, request: LLMRequest) -> LLMResponse:
        return await self._leaf(request.model).complete(request)

    def stream(self, request: LLMRequest) -> AsyncIterator[LLMChunk]:
        return self._leaf(request.model).stream(request)

    async def probe(self, *, model: str) -> None:
        await self._leaf(model).probe(model=model)

    async def probe_tools(self, *, model: str) -> bool | None:
        return await self._leaf(model).probe_tools(model=model)

    async def list_models(self) -> list[str]:
        return await self._chat_leaf().list_models()

    async def close(self) -> None:
        if self._chat is not None:
            await self._chat.close()
        if self._responses is not None:
            await self._responses.close()
