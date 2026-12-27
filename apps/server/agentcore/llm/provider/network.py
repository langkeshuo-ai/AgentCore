"""Transport-failure translation for the OpenAI-compatible provider."""

from __future__ import annotations

from dataclasses import replace

import httpx

from agentcore.core.errors import LLMError, LLMTimeoutError, LLMUpstreamError
from agentcore.llm.errors import upstream_error


def is_dns_failure(exc: BaseException) -> bool:
    """True when the transport failure is hostname resolution (not TCP/TLS)."""
    detail = str(exc).strip().lower()
    return any(
        needle in detail
        for needle in (
            "name or service not known",
            "getaddrinfo failed",
            "nodename nor servname",
            "temporary failure in name resolution",
            "errno -2",
        )
    )


def probe_connect_error(display_name: str, exc: httpx.HTTPError) -> LLMError:
    """User-facing connect error for settings「测试连接」/ model discovery."""
    if isinstance(exc, httpx.TimeoutException):
        return LLMTimeoutError(f"连接 {display_name} 超时，请检查网络后重试")
    if is_dns_failure(exc):
        return LLMError(
            f"无法连接 {display_name}：域名无法解析。"
            "请确认 Base URL 拼写正确，且为公网可达地址"
            "（公司内网域名通常无法从云端访问）"
        )
    return LLMError(
        f"无法连接 {display_name}：端点不可达，请确认 Base URL 可从公网访问"
    )


def network_error_to_llm(provider_name: str, exc: httpx.HTTPError) -> LLMError:
    """Map transport failures without replaying a gateway-owned request."""
    if provider_name == "magpie":
        from agentcore.llm.magpie import MagpieError

        return MagpieError("unavailable")
    if isinstance(exc, httpx.TimeoutException):
        return LLMTimeoutError("连接上游模型服务超时，请检查网络后重试")
    if is_dns_failure(exc):
        return upstream_error(
            "上游域名无法解析；请确认 Base URL 为公网可达地址"
            "（公司内网域名通常无法从云端访问）",
            status=502,
            body=str(exc).strip().encode() or b"dns",
            provider=provider_name,
        )
    detail = str(exc).strip() or type(exc).__name__
    return upstream_error(
        "上游模型服务连接中断，请稍后再试",
        status=502,
        body=detail.encode(),
        provider=provider_name,
    )


def timeout_error(
    provider_name: str, display_name: str, exc: httpx.TimeoutException
) -> LLMError:
    if provider_name == "magpie":
        return network_error_to_llm(provider_name, exc)
    return LLMTimeoutError(f"连接 {display_name} 超时，请检查网络后重试")


def is_connect_failure(exc: BaseException) -> bool:
    """True for httpx connect-class failures (not read / write timeouts)."""
    return isinstance(exc, (httpx.ConnectTimeout, httpx.ConnectError))


def finalize_upstream_error(
    err: LLMUpstreamError, attempt: int, *, provider_name: str
) -> None:
    upstream = err.upstream
    if upstream is not None:
        upstream = replace(upstream, attempts=attempt + 1)
    raise upstream_error(
        err.message,
        status=err.details.get("upstream_status", 500),
        body=err.details.get("upstream_body_preview"),
        retry_attempts=attempt + 1,
        provider=provider_name,
        upstream=upstream,
    ) from err
