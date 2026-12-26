"""LLM provider assembly."""

from __future__ import annotations

from agentcore.config.local import is_local_mode
from agentcore.core.errors import ModelSelectionError, ValidationError
from agentcore.llm.call_fence import observe_provider
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.magpie import MagpieError
from agentcore.llm.provider.dispatch import build_credential_leaf
from agentcore.llm.provider.magpie_dispatch import MagpieProtocolDispatchProvider
from agentcore.llm.provider.platform import PlatformProvider
from agentcore.llm.provider.protocol import LLMProvider
from agentcore.llm.provider.router import ProviderRouter
from agentcore.llm.resolve import ProviderPurpose

# Sibling catalog-miss path (inference proxy ValidationError) asks the user to
# re-pick a model. Same product semantics here when credentials are absent at
# build_* (no silent platform key) — invariant text stays in details. Copy does
# not name a client page: the same sentence is sent to every client.
_MISSING_LLM_CREDENTIALS_USER_MESSAGE = "当前模型不可用或凭据未就绪，请改选可用模型后再试。"


class MissingLLMCredentialsError(ValidationError):
    """``build_*`` called without explicit credentials (no silent platform key).

    User face is curated zh (re-pick a model). The English invariant that
    named the call site is stored under ``details["invariant"]`` for logs only.
    """

    def __init__(self, invariant: str = "", **kwargs):
        if invariant:
            kwargs.setdefault("invariant", invariant)
        super().__init__(_MISSING_LLM_CREDENTIALS_USER_MESSAGE, **kwargs)


_VENDOR_PROVIDERS: dict[str, tuple[str, str]] = {
    "kimi": ("moonshot_api_key", "moonshot_base_url"),
    "zhipu": ("zhipu_api_key", "zhipu_base_url"),
    "doubao": ("doubao_api_key", "doubao_base_url"),
}


def build_platform_provider(
    *,
    purpose: ProviderPurpose = "user_facing",
) -> LLMProvider:
    """Platform router leaf: credentials resolved per ``request.model`` (F3 一 key 一模型)."""
    _ = purpose
    if is_local_mode():
        raise MagpieError("policy_blocked", "本地版不使用平台模型或平台凭据。")
    return observe_provider(PlatformProvider())


def build_provider(
    credentials: LLMCredentials | None = None,
    *,
    purpose: ProviderPurpose = "user_facing",
    display_name: str | None = None,
) -> LLMProvider:
    """Build an upstream provider from resolved credentials.

    Credentials are authoritative — callers (billing gate, background resolve, BYOK
    settings probe) must pass them explicitly. ``credentials=None`` is rejected so
    user-facing paths cannot silently re-platform onto ``PLATFORM_API_KEY``.

    ``purpose`` is retained for call-site clarity only.

    Leaf ``name`` (log / pricing) stays ``credentials.source`` (``user``) or the
    platform leaf's fixed ``platform``. ``display_name`` is user-facing only:
    explicit arg → ``credentials.label`` → ``服务商``. Does **not** change
    ``credentials.source`` — turn-path pricing still binds from ``creds.source``.

    ``source=platform`` always yields :class:`PlatformProvider` (per-model key
    resolution). Pre-resolved platform ``api_key`` on ``credentials`` is not frozen
    into the leaf — the request's model id selects the key at call time so a single
    ``platform/`` router entry can serve multiple catalog models together
    (per-model credentials).

    Callers that need ambient call-level pricing should bind
    ``credential_source`` in log context (pipeline / proxy) from ``creds.source``.

    Every leaf is wrapped by :func:`observe_provider` so ``complete`` / ``stream``
    emit uniform ``llm.call`` / ``llm.call_failed`` (observation only — no retry).
    The fence also forwards leaf ``probe`` / ``probe_tools`` / ``list_models`` for
    BYOK connectivity tests.
    """
    _ = purpose  # call-site documentation only
    if credentials is None:
        raise MissingLLMCredentialsError(
            "build_provider requires explicit credentials; resolve via billing gate "
            "or platform_llm_credentials(model=…) — silent PLATFORM_API_KEY fallback "
            "is removed"
        )
    if credentials.source == "platform":
        return build_platform_provider(purpose=purpose)
    if credentials.source == "magpie":
        # 按 Magpie 目录声明的 native_endpoints 分流，不从模型 ID 猜测协议。
        return observe_provider(
            MagpieProtocolDispatchProvider(
                api_key=credentials.api_key,
                base_url=credentials.base_url,
                display_name="Magpie",
            )
        )
    log_name = credentials.source
    shown = (display_name or "").strip() or (credentials.label or "").strip() or "服务商"
    leaf: LLMProvider = build_credential_leaf(
        name=log_name,
        api_key=credentials.api_key,
        base_url=credentials.base_url,
        extra_headers=credentials.extra_headers,
        display_name=shown,
        vendor_id=credentials.vendor_id,
        provider_id=credentials.provider_id,
    )
    return observe_provider(leaf)


def _vendor_extras() -> dict[str, LLMProvider]:
    if is_local_mode():
        return {}
    from agentcore.config import settings

    extras: dict[str, LLMProvider] = {}
    for prefix, (key_attr, url_attr) in _VENDOR_PROVIDERS.items():
        api_key = getattr(settings, key_attr, "")
        if not api_key:
            continue
        extras[prefix] = observe_provider(
            build_credential_leaf(
                name=prefix,
                api_key=api_key,
                base_url=getattr(settings, url_attr),
                vendor_id={"kimi": "moonshot", "zhipu": "zhipu", "doubao": "doubao"}.get(
                    prefix, "custom"
                ),
            )
        )
    return extras


def build_router_around(
    default: LLMProvider,
    *,
    extra_providers: dict[str, LLMProvider] | None = None,
) -> ProviderRouter:
    """Wrap ``default`` with vendor extras + optional BYOK extras (worker cross-provider)."""
    if is_local_mode():
        if extra_providers:
            raise MagpieError("policy_blocked", "本地版禁止注入额外供应商路由。")
        return ProviderRouter(default=default, providers={})
    providers: dict[str, LLMProvider] = dict(_vendor_extras())
    if extra_providers:
        providers.update(extra_providers)
    return ProviderRouter(default=default, providers=providers)


async def build_turn_router(
    credentials: LLMCredentials | None = None,
    *,
    user_id: str | None = None,
    profiles: object | None = None,
    purpose: ProviderPurpose = "user_facing",
) -> ProviderRouter:
    """Build the turn ProviderRouter, injecting cross-provider / platform worker when needed.

    ``profiles.agent_provider_id`` (from ``model_selection.select_turn_profiles``)
    that differs from the turn's chat credentials causes that provider to be
    registered under its id so ``TurnProfiles.route_model_for("agent")`` can
    dispatch with a ``provider_id/model`` prefix. ``PLATFORM_PROVIDER_SENTINEL``
    registers :func:`build_platform_provider` (per-model credentials). Same-provider
    BYOK overrides need no extras.
    """
    if is_local_mode():
        from agentcore.db.base import async_session_factory
        from agentcore.llm.profiles import PLATFORM_PROVIDER_SENTINEL, TurnProfiles
        from agentcore.llm.resolve import ModelSelection, resolve_selection_credentials

        if credentials is None:
            raise MissingLLMCredentialsError("build_turn_router requires explicit credentials")
        extras: dict[str, LLMProvider] = {}
        marker = profiles.agent_provider_id if isinstance(profiles, TurnProfiles) else None
        if marker and marker != credentials.provider_id:
            if marker == PLATFORM_PROVIDER_SENTINEL or not user_id:
                raise ModelSelectionError(
                    "无法解析所选工作模型的服务商。",
                    field="provider_id",
                    reason="not_found",
                    slot="worker",
                )
            worker_model = profiles.model_for("agent")
            selection = ModelSelection(
                model=worker_model,
                origin="magpie" if marker == "@magpie" else "byok",
                provider_id=None if marker == "@magpie" else marker,
            )
            async with async_session_factory() as session:
                worker_creds = await resolve_selection_credentials(session, user_id, selection)
            extras[marker] = build_provider(worker_creds, purpose=purpose)
        default = build_provider(credentials, purpose=purpose)
        default_marker = "@magpie" if credentials.source == "magpie" else credentials.provider_id
        if default_marker:
            extras.setdefault(default_marker, default)
        return ProviderRouter(default=default, providers=extras)
    from agentcore.db.base import async_session_factory
    from agentcore.llm.profiles import PLATFORM_PROVIDER_SENTINEL, TurnProfiles
    from agentcore.llm.resolve import platform_llm_credentials, resolve_provider_credentials

    if credentials is None:
        raise MissingLLMCredentialsError(
            "build_turn_router requires explicit credentials (no silent platform key)"
        )

    extras: dict[str, LLMProvider] = {}
    turn_provider_id = credentials.provider_id
    agent_provider_id = getattr(profiles, "agent_provider_id", None) if profiles else None
    if (
        isinstance(profiles, TurnProfiles)
        and agent_provider_id
        and agent_provider_id != turn_provider_id
    ):
        if agent_provider_id == PLATFORM_PROVIDER_SENTINEL:
            worker_model = profiles.model_for("agent")
            if platform_llm_credentials(model=worker_model) is not None:
                extras[PLATFORM_PROVIDER_SENTINEL] = build_platform_provider(purpose=purpose)
        elif user_id:
            async with async_session_factory() as session:
                agent_creds = await resolve_provider_credentials(
                    session, user_id, agent_provider_id
                )
            if agent_creds is not None:
                extras[agent_provider_id] = build_provider(agent_creds, purpose=purpose)
    return build_router_around(
        build_provider(credentials, purpose=purpose),
        extra_providers=extras or None,
    )


def build_router(
    credentials: LLMCredentials | None = None,
    *,
    purpose: ProviderPurpose = "user_facing",
) -> ProviderRouter:
    if credentials is None:
        raise MissingLLMCredentialsError(
            "build_router requires explicit credentials (no silent platform key)"
        )
    default = build_provider(credentials, purpose=purpose)
    if is_local_mode():
        marker = "@magpie" if credentials.source == "magpie" else credentials.provider_id
        return ProviderRouter(default=default, providers={marker: default} if marker else {})
    return build_router_around(default)


def spawn_independent_llm(llm: LLMProvider) -> tuple[LLMProvider, bool]:
    """Spawn a client the coordination background drive owns and must close.

    Returns ``(client, owns)``. Production routers / OpenAI-compatible providers
    are cloned so turn teardown ``llm.close()`` cannot mark the worker instance
    closed. HTTP transport is origin-pooled and survives both close() calls.
    Test fakes without ``clone`` are returned as-is with ``owns=False``.
    """
    clone_fn = getattr(llm, "clone", None)
    if callable(clone_fn):
        return clone_fn(), True
    return llm, False
