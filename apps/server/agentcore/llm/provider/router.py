"""ProviderRouter — dispatch LLM calls by ``provider/model`` prefix."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import replace

from agentcore.core.logging import get_logger
from agentcore.llm.provider.protocol import LLMChunk, LLMProvider, LLMRequest, LLMResponse

logger = get_logger(__name__)

_PREFIX_SEP = "/"


class ProviderRouter:
    def __init__(
        self, *, default: LLMProvider, providers: dict[str, LLMProvider] | None = None
    ) -> None:
        self._default = default
        self._providers: dict[str, LLMProvider] = dict(providers or {})

    @property
    def available_prefixes(self) -> frozenset[str]:
        return frozenset(self._providers)

    @property
    def base_url(self) -> str | None:
        url = getattr(self._default, "base_url", None)
        return str(url) if url else None

    def _route(self, model: str) -> tuple[LLMProvider, str]:
        from agentcore.config.local import is_local_mode

        if is_local_mode():
            from agentcore.core.errors import ValidationError
            from agentcore.llm.model_ref import parse_model_input

            parsed = parse_model_input(model)
            if parsed.kind == "ref":
                prefix = "@magpie" if parsed.origin == "magpie" else parsed.provider_id
                if parsed.origin == "platform" or not prefix:
                    raise ValidationError("本地版不使用平台模型。")
                provider = self._providers.get(prefix)
                if provider is None:
                    raise ValidationError("所选模型来源未就绪，禁止切换到默认服务商。")
                return provider, parsed.model
            if parsed.kind == "bad_ref":
                raise ValidationError("模型引用无效，请重新选择。")
            # A bare model, including UUID/... and vendor-like prefixes, is opaque.
            return self._default, model
        if _PREFIX_SEP in model:
            prefix, _, rest = model.partition(_PREFIX_SEP)
            provider = self._providers.get(prefix)
            if provider is not None and rest:
                return provider, rest
        return self._default, model

    async def complete(self, request: LLMRequest) -> LLMResponse:
        provider, model = self._route(request.model)
        if model != request.model:
            request = replace(request, model=model)
        return await provider.complete(request)

    async def stream(self, request: LLMRequest) -> AsyncIterator[LLMChunk]:
        provider, model = self._route(request.model)
        if model != request.model:
            request = replace(request, model=model)
        inner = provider.stream(request)
        try:
            async for chunk in inner:
                yield chunk
        finally:
            aclose = getattr(inner, "aclose", None)
            if aclose is not None:
                await aclose()

    def clone(self) -> ProviderRouter:
        """Independent router + leaf clients (coordination background drive ownership)."""

        def _clone_leaf(provider: LLMProvider) -> LLMProvider:
            clone_fn = getattr(provider, "clone", None)
            if callable(clone_fn):
                return clone_fn()
            return provider

        return ProviderRouter(
            default=_clone_leaf(self._default),
            providers={k: _clone_leaf(v) for k, v in self._providers.items()},
        )

    async def close(self) -> None:
        for provider in (self._default, *self._providers.values()):
            close = getattr(provider, "close", None)
            if close is None:
                continue
            try:
                await close()
            except Exception as e:  # noqa: BLE001
                logger.warning("llm.router.close_failed", error=str(e))

    def register(self, prefix: str, provider: LLMProvider) -> None:
        """Register (or replace) an extra provider under ``prefix`` for debate multi-model."""
        key = (prefix or "").strip()
        if not key:
            return
        self._providers[key] = provider
