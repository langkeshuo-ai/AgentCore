"""Generic OpenAI-compatible LLM provider — the single production implementation."""

from __future__ import annotations

import asyncio  # noqa: F401 — tests patch openai_compatible.asyncio.sleep
import time
from collections.abc import AsyncIterator
from urllib.parse import urlsplit

from agentcore.core.errors import LLMUpstreamError
from agentcore.core.logging import get_logger
from agentcore.llm.http_pool import acquire_llm_http_client
from agentcore.llm.provider import pool
from agentcore.llm.provider import probe as probe_module
from agentcore.llm.provider.cooldown_gate import cooldown_key, cooldown_slot_key
from agentcore.llm.provider.discovery import list_models as discover_models
from agentcore.llm.provider.error_mapping import raise_for_status as _raise_http_status
from agentcore.llm.provider.network import finalize_upstream_error
from agentcore.llm.provider.protocol import LLMChunk, LLMRequest, LLMResponse
from agentcore.llm.provider.retry import (  # noqa: F401
    _BACKOFF_MULTIPLIER,
    _CONNECT_INITIAL_BACKOFF,
    _CONNECT_MAX_RETRIES,
    _INITIAL_BACKOFF,
    _IO_ATTEMPT_CEILING,
    _MAX_RETRIES,
    _MAX_RETRY_AFTER,
    _RATE_LIMIT_MAX_RETRIES,
    RetryPolicy,
    _cooldown_fields,
    _error_cooldown,
    _no_retry_reason,
    _parse_retry_after,
    _rate_limit_should_retry,
    _retry_wait,
)
from agentcore.llm.provider.stream_runner import run_stream
from agentcore.llm.provider.transport import (
    HttpTransport,
    resolve_display_name,
    validate_extra_headers,
)
from agentcore.llm.provider.unary import parse_response, request_with_retry
from agentcore.llm.provider.wire import (  # noqa: F401
    _PROBE_TOOLS_MAX_TOKENS,
    _PROBE_TOOLS_RETRY,
    WireContext,
    WirePayloadBuilder,
    _reasoning_text,
    _usage_from,
)
from agentcore.llm.provider.wire_rejections import (  # noqa: F401
    _is_images_unsupported_rejection,
    _is_tools_unsupported_rejection,
    _note_images_rejected,
    _payload_has_image_url,
)

logger = get_logger(__name__)

# Re-exported transport helpers: native_leaf / anthropic and tests import them here.
_leaf_http_headers = HttpTransport.leaf_http_headers
_outbound_call_headers = HttpTransport.outbound_call_headers
_request_attribution_headers = HttpTransport.request_attribution_headers

_RETRY_POLICY = RetryPolicy()


class OpenAICompatibleProvider:
    """OpenAI-compatible ``/chat/completions`` provider."""

    def __init__(
        self,
        *,
        name: str,
        api_key: str,
        base_url: str,
        extra_headers: dict[str, str] | None = None,
        display_name: str | None = None,
        provider_id: str | None = None,
    ) -> None:
        from agentcore.llm.magpie import require_local_egress

        require_local_egress(name=name, base_url=base_url, api_key=api_key, provider_id=provider_id)
        self._provider_id = provider_id
        from agentcore.config.local import is_local_mode

        # Only Magpie and the scoped API hop own opaque IDs and request replay.
        self._gateway_owned = name == "magpie" or (is_local_mode() and provider_id is None)
        self._name = name
        # User-facing label for error copy. Logs / pricing keep ``_name``.
        # Never fall back to internal credential sources ``user`` / ``platform``.
        self._display_name = resolve_display_name(name, display_name)
        from agentcore.llm.credentials import require_http_header_safe_api_key

        self._api_key = require_http_header_safe_api_key(api_key)
        self._base_url = base_url.rstrip("/")
        self._extra_headers = validate_extra_headers(extra_headers)
        self._closed = False
        self._wire = WirePayloadBuilder()
        self._client = acquire_llm_http_client(self._base_url)
        self._cooldown_key = cooldown_key(self._name, self._api_key, self._base_url)

    def _cooldown_slot(self, scenario: str) -> str:
        """Credential key plus scenario lane (turn vs title vs compaction)."""
        return cooldown_slot_key(self._cooldown_key, scenario)

    @property
    def name(self) -> str:
        return self._name

    @property
    def display_name(self) -> str:
        return self._display_name

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def _is_inference_hop(self) -> bool:
        """True when this leaf talks to our own cloud proxy instead of a vendor."""
        try:
            path = urlsplit(self._base_url).path.rstrip("/")
        except ValueError:
            return False
        return path.endswith("/v1/inference/v1")

    @property
    def _credential_source(self) -> str | None:
        """Who funds this leaf's key — the platform-vs-BYOK CTA split (平台LLM接入 §二).

        ``None`` on the inference hop: the sidecar's local carrier defaults its
        source to ``user`` whoever actually pays, so the payer is only knowable
        from the cloud's own envelope (``inference_envelope_error``). Guessing
        there would brand a BYOK wall as a platform one.
        """
        if self._is_inference_hop:
            return None
        if self._name == "magpie":
            return "magpie"
        return "platform" if self._name == "platform" else "user"

    def _note_images_rejected(self, model_id: str) -> None:
        _note_images_rejected(model_id)

    def _enforce_declared_tool_surface(self, payload: dict) -> None:
        """Fail locally when this pool member declared a cap the assembled tools exceed."""
        self._wire.enforce_declared_tool_surface(
            payload, uses_platform_pool=pool.uses_platform_pool(self),
            api_key=self._api_key, base_url=self._base_url,
        )

    def _platform_account_remaining(self) -> float:
        return pool.platform_account_remaining(self)

    def _auth_headers(self) -> dict[str, str]:
        return HttpTransport.leaf_http_headers(
            api_key=self._api_key, base_url=self._base_url, extra=self._extra_headers,
        )

    def _request_headers(self) -> dict[str, str]:
        """Auth + billing/session. The pooled client has no tenant secrets."""
        return {**self._auth_headers(), **HttpTransport.outbound_call_headers(self._base_url)}

    def clone(self) -> OpenAICompatibleProvider:
        """Independent instance (own close flag); HTTP transport is origin-pooled."""
        return OpenAICompatibleProvider(
            name=self._name, api_key=self._api_key, base_url=self._base_url,
            extra_headers=self._extra_headers, display_name=self._display_name,
            provider_id=self._provider_id,
        )

    async def complete(self, request: LLMRequest) -> LLMResponse:
        payload = self._build_payload(request, stream=False)
        start = time.monotonic()
        data = await request_with_retry(
            self, payload, scenario=request.scenario,
            patience=request.retry_patience_seconds,
            monotonic=time.monotonic, log=logger,
        )
        latency_ms = int((time.monotonic() - start) * 1000)
        return parse_response(
            data, request=request, base_url=self._base_url,
            latency_ms=latency_ms, log=logger,
        )

    async def stream(self, request: LLMRequest) -> AsyncIterator[LLMChunk]:
        async for chunk in run_stream(self, request, monotonic=time.monotonic, log=logger):
            yield chunk

    def _build_payload(self, request: LLMRequest, *, stream: bool) -> dict:
        return self._wire.build(
            request, stream=stream,
            ctx=WireContext(
                gateway_owned=self._gateway_owned, base_url=self._base_url,
                is_inference_hop=self._is_inference_hop,
            ),
        )

    def _raise_for_status(
        self, status_code: int, backoff: float, headers, *, body: bytes | None = None,
        attempt: int = 0, scenario: str = "chat", retry_ceiling: float | None = None,
        payload: dict | None = None,
    ) -> None:
        _raise_http_status(
            self, status_code, backoff, headers, body=body, attempt=attempt,
            scenario=scenario, retry_ceiling=retry_ceiling, payload=payload, log=logger,
        )

    def _can_retry_attempt(self, attempt: int, *, max_attempts: int | None = None) -> bool:
        return _RETRY_POLICY.can_retry_attempt(
            attempt, max_attempts=max_attempts, gateway_owned=self._gateway_owned,
        )

    def _try_omit_temperature_once(
        self, payload: dict, status_code: int, body: bytes | None, *, stream: bool,
    ) -> bool:
        """Strip ``temperature`` and signal one retry when upstream rejects it."""
        return self._wire.try_omit_temperature_once(
            payload, status_code, body, gateway_owned=self._gateway_owned,
            provider_name=self._name, stream=stream, log=logger,
        )

    def _finalize_upstream_error(self, err: LLMUpstreamError, attempt: int) -> None:
        finalize_upstream_error(err, attempt, provider_name=self._name)

    async def probe(self, *, model: str) -> None:
        await probe_module.probe(self, model=model, log=logger)

    async def probe_tools(self, *, model: str) -> bool | None:
        return await probe_module.probe_tools(self, model=model)

    async def list_models(self) -> list[str]:
        return await discover_models(self)

    def _ensure_client_open(self) -> None:
        """Fail fast when *this instance* was closed. The pooled transport stays up."""
        HttpTransport.ensure_client_open(self._closed)

    @staticmethod
    def _translate_closed_client(exc: BaseException) -> BaseException:
        return HttpTransport.translate_closed_client(exc)

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        await HttpTransport.close_client(self._client, self._base_url)
