"""Cloud inference proxy for the on-machine sidecar — token mint + LLM passthrough."""

from fastapi import APIRouter

from agentcore.api.routes.inference import proxy, token, web_search

router = APIRouter(tags=["inference"])
router.include_router(token.router)
router.include_router(proxy.router)
router.include_router(web_search.router)

_EXPORTS: dict[str, tuple[str, str]] = {
    "settings": ("agentcore.config", "settings"),
    "decode_inference_token": ("agentcore.security.tokens", "decode_inference_token"),
    "async_session_factory": ("agentcore.db.base", "async_session_factory"),
    "CostEventRepository": ("agentcore.db.repositories", "CostEventRepository"),
    "resolve_user_llm_credentials": ("agentcore.llm.resolve", "resolve_user_llm_credentials"),
    "enforce_quota": ("agentcore.conversation.quota", "enforce_quota"),
    "QuotaLimits": ("agentcore.conversation.quota", "QuotaLimits"),
    "ROLE_CAPTAIN": ("agentcore.runtime.costing", "ROLE_CAPTAIN"),
    "inference_user": ("agentcore.api.routes.inference.token", "inference_user"),
    "_resolve_inference_credentials": (
        "agentcore.api.routes.inference.proxy",
        "_resolve_inference_credentials",
    ),
    "usage_from_deepseek": ("agentcore.api.routes.inference.proxy", "usage_from_deepseek"),
    "_record_proxy_spend": ("agentcore.api.routes.inference.proxy", "_record_proxy_spend"),
    "_forward_unary": ("agentcore.api.routes.inference.proxy", "_forward_unary"),
    "_forward_stream": ("agentcore.api.routes.inference.proxy", "_forward_stream"),
}

__all__ = [
    "router",
    "settings",
    "decode_inference_token",
    "async_session_factory",
    "CostEventRepository",
    "resolve_user_llm_credentials",
    "enforce_quota",
    "QuotaLimits",
    "ROLE_CAPTAIN",
    "inference_user",
    "_resolve_inference_credentials",
    "usage_from_deepseek",
    "_record_proxy_spend",
    "_forward_unary",
    "_forward_stream",
]


def __getattr__(name: str):
    target = _EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    from importlib import import_module

    module = import_module(target[0])
    value = getattr(module, target[1])
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
