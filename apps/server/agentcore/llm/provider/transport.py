"""HTTP transport helpers for the OpenAI-compatible provider.

Client lifecycle stays on the provider (``self._client`` is swapped by pool
failover and tests); this module owns header assembly and closed-client
translation so the orchestrator stays thin.
"""

from __future__ import annotations

from agentcore.core.errors import LLMClientClosedError, is_llm_client_closed_error
from agentcore.llm.http_pool import peek_llm_http_client
from agentcore.llm.opencode_headers import opencode_client_headers, opencode_session_headers


def resolve_display_name(name: str, display_name: str | None) -> str:
    """User-facing label for error copy; never fall back to credential sources."""
    shown = (display_name or "").strip()
    if shown:
        return shown
    if name == "platform":
        return "平台"
    if name == "user":
        return "服务商"
    return name


def validate_extra_headers(
    extra_headers: dict[str, str] | None,
) -> dict[str, str] | None:
    headers = dict(extra_headers) if extra_headers else None
    if headers:
        for _hk, hv in headers.items():
            try:
                str(hv).encode("ascii")
            except UnicodeEncodeError as e:
                from agentcore.core.errors import ValidationError

                raise ValidationError(
                    "自定义请求头含有非 ASCII 字符，无法发送。请检查服务商额外 Header。"
                ) from e
    return headers


class HttpTransport:
    """Stateless transport helpers shared by unary, stream, probe and discovery."""

    @staticmethod
    def request_attribution_headers() -> dict[str, str]:
        """Merge billing attribution headers when talking to the cloud inference proxy.

        No-op (empty) when log context has no run stamps — BYOK / direct upstream
        calls ignore unknown headers; the cloud proxy uses them for cost_calls.
        """
        try:
            from agentcore.billing.attribution import attribution_headers_from_context

            return attribution_headers_from_context()
        except Exception:  # noqa: BLE001 — never let billing headers break LLM I/O
            return {}

    @staticmethod
    def leaf_http_headers(
        *,
        api_key: str,
        base_url: str,
        extra: dict[str, str] | None,
    ) -> dict[str, str]:
        """Per-request auth + UA. Session is added separately; do not freeze onto the pool."""
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            **opencode_client_headers(base_url),
        }
        if extra:
            headers.update(extra)
        return headers

    @staticmethod
    def outbound_call_headers(base_url: str) -> dict[str, str]:
        """Per-POST headers: billing attribution + OpenCode session (no-op off Go/Zen)."""
        return {
            **HttpTransport.request_attribution_headers(),
            **opencode_session_headers(base_url),
        }

    @staticmethod
    def ensure_client_open(closed: bool) -> None:
        """Fail fast when *this instance* was closed. The pooled transport stays up."""
        if closed:
            raise LLMClientClosedError()

    @staticmethod
    def translate_closed_client(exc: BaseException) -> BaseException:
        if is_llm_client_closed_error(exc) and not isinstance(exc, LLMClientClosedError):
            msg = str(exc).strip()
            return LLMClientClosedError(msg) if msg else LLMClientClosedError()
        return exc

    @staticmethod
    async def close_client(client: object, base_url: str) -> None:
        """Close a non-pooled client; the shared origin pool stays open."""
        pooled = peek_llm_http_client(base_url)
        if client is pooled:
            return
        try:
            if not client.is_closed:  # type: ignore[attr-defined]
                await client.aclose()  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001 — test mock / already-closed transport
            return
