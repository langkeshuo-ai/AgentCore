"""Inference token provider/model snapshot: mint, decode, and proxy pinning.

A turn mints its inference token once. The token carries the resolved
provider/model selection; the proxy uses that frozen snapshot for every LLM
call of the running turn instead of re-reading the conversation/account default.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from jose import jwt

from agentcore.api.routes.inference import proxy, token
from agentcore.config import settings
from agentcore.core.errors import (
    AuthenticationError,
    BYOKKeyMissingError,
    ValidationError,
)
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.magpie import MagpieError
from agentcore.llm.resolve import ModelConfig, ModelSelection
from agentcore.security.tokens import (
    InferenceSelectionSnapshot,
    InferenceTokenClaims,
    create_inference_token,
    decode_inference_token,
    decode_inference_token_claims,
    inference_claims_from_authorization,
)


def _raw_token(claims: dict) -> str:
    now = datetime.now(UTC)
    payload = {
        "sub": "u1",
        "type": "inference",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=5)).timestamp()),
        **claims,
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


# --- token claims roundtrip / strict validation ------------------------------


def test_inference_token_snapshot_roundtrip():
    snap = InferenceSelectionSnapshot("byok", "prov-1", "team/model")
    raw = create_inference_token("u1", selection=snap)
    claims = decode_inference_token_claims(raw)
    assert claims == InferenceTokenClaims("u1", snap)
    assert decode_inference_token(raw) == "u1"


def test_inference_token_without_snapshot_is_legacy_compatible():
    raw = create_inference_token("u1")
    claims = decode_inference_token_claims(raw)
    assert claims.user_id == "u1"
    assert claims.selection is None
    assert decode_inference_token(raw) == "u1"


def test_claims_from_authorization_header():
    assert inference_claims_from_authorization(None) is None
    assert inference_claims_from_authorization("Basic abc") is None
    raw = create_inference_token(
        "u1", selection=InferenceSelectionSnapshot("magpie", None, "opaque/team/model")
    )
    assert inference_claims_from_authorization(f"Bearer {raw}") == InferenceTokenClaims(
        "u1", InferenceSelectionSnapshot("magpie", None, "opaque/team/model")
    )


@pytest.mark.parametrize(
    "sel",
    [
        "not-a-dict",
        {"origin": "byok", "provider_id": None, "model": "m"},
        {"origin": "byok", "provider_id": "", "model": "m"},
        {"origin": "magpie", "provider_id": "p", "model": "m"},
        {"origin": "platform", "provider_id": "p", "model": "m"},
        {"origin": "unknown", "provider_id": None, "model": "m"},
        {"origin": "byok", "provider_id": "p", "model": ""},
        {"origin": "byok", "provider_id": "p", "model": " m"},
        {"origin": "byok", "provider_id": "p", "model": 123},
        {"origin": "byok", "provider_id": "p"},
    ],
)
def test_invalid_snapshot_claims_reject_token(sel):
    raw = _raw_token({"sel": sel})
    with pytest.raises(AuthenticationError):
        decode_inference_token_claims(raw)
    with pytest.raises(AuthenticationError):
        decode_inference_token(raw)


def test_snapshot_claims_require_inference_type_and_subject():
    snap = {"origin": "byok", "provider_id": "p", "model": "m"}
    with pytest.raises(AuthenticationError):
        decode_inference_token_claims(_raw_token({"type": "access", "sel": snap}))
    with pytest.raises(AuthenticationError):
        decode_inference_token_claims(_raw_token({"sub": "", "sel": snap}))


# --- mint freezes the resolved selection -------------------------------------


async def test_mint_freezes_conversation_selection(monkeypatch):
    selection = ModelSelection("team/model", "byok", "prov-1")
    conv = SimpleNamespace(id="c1")

    class _ConvRepo:
        def __init__(self, _session):
            pass

        async def get_by_id(self, cid, *, user_id):
            assert (cid, user_id) == ("c1", "u1")
            return conv

    monkeypatch.setattr("agentcore.db.repositories.ConversationRepository", _ConvRepo)
    monkeypatch.setattr(
        token, "resolve_conversation_model_selection", AsyncMock(return_value=selection)
    )
    monkeypatch.setattr(
        token, "enforce_inference_token_mint_rate_limit", AsyncMock()
    )
    resp = await token.mint_inference_token(
        SimpleNamespace(user_id="u1"),
        session=None,
        body=token.InferenceTokenRequest(conversation_id="c1"),
    )
    assert resp.model == "team/model"
    claims = decode_inference_token_claims(resp.token)
    assert claims == InferenceTokenClaims(
        "u1", InferenceSelectionSnapshot("byok", "prov-1", "team/model")
    )


async def test_mint_freezes_account_default_selection(monkeypatch):
    selection = ModelSelection("opaque/team/model", "magpie", None)
    monkeypatch.setattr(
        "agentcore.llm.resolve.resolve_account_default_model",
        AsyncMock(return_value=selection),
    )
    monkeypatch.setattr(
        token, "enforce_inference_token_mint_rate_limit", AsyncMock()
    )
    resp = await token.mint_inference_token(SimpleNamespace(user_id="u1"), session=None)
    assert resp.model == "opaque/team/model"
    claims = decode_inference_token_claims(resp.token)
    assert claims == InferenceTokenClaims(
        "u1", InferenceSelectionSnapshot("magpie", None, "opaque/team/model")
    )


# --- proxy uses the frozen snapshot ------------------------------------------


async def test_proxy_uses_snapshot_after_default_changes(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setattr(
        "agentcore.db.repositories.ConversationRepository.get_by_id",
        AsyncMock(return_value=SimpleNamespace(id="c1")),
    )
    # The live account/conversation now resolves elsewhere; the snapshot must win
    # without even consulting it.
    monkeypatch.setattr(
        "agentcore.llm.resolve.resolve_account_default_model",
        AsyncMock(side_effect=AssertionError("must not re-resolve account default")),
    )
    monkeypatch.setattr(
        proxy,
        "resolve_conversation_model_selection",
        AsyncMock(side_effect=AssertionError("must not re-resolve conversation")),
    )
    seen: dict = {}

    async def _preflight(**kw):
        seen.update(kw)
        return LLMCredentials(
            api_key="sk-old",
            base_url="https://old.invalid/v1",
            default_model=kw["model"],
            source="user",
            provider_id=kw["provider_id"],
        )

    monkeypatch.setattr(proxy, "preflight_llm_credentials", _preflight)
    snap = InferenceSelectionSnapshot("byok", "prov-old", "old/model")
    cfg = await proxy._resolve_inference_credentials(
        None,
        None,
        SimpleNamespace(user_id="u1"),
        conversation_id="c1",
        selection_snapshot=snap,
    )
    assert (cfg.model, cfg.provider_id, cfg.source) == (
        "old/model",
        "prov-old",
        "byok",
    )
    assert seen["model_origin"] == "byok"
    assert seen["provider_id"] == "prov-old"
    assert seen["model"] == "old/model"


async def test_proxy_explicit_route_key_wins_over_snapshot(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setattr(
        "agentcore.db.repositories.ConversationRepository.get_by_id",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        "agentcore.llm.catalog.validate_model_choice", AsyncMock(return_value=True)
    )
    seen: dict = {}

    async def _preflight(**kw):
        seen.update(kw)
        return LLMCredentials(
            api_key="sk-node",
            base_url="https://node.invalid/v1",
            default_model=kw["model"],
            source="user",
            provider_id=kw["provider_id"],
        )

    monkeypatch.setattr(proxy, "preflight_llm_credentials", _preflight)
    snap = InferenceSelectionSnapshot("byok", "prov-old", "old/model")
    cfg = await proxy._resolve_inference_credentials(
        None,
        None,
        SimpleNamespace(user_id="u1"),
        requested_model="@byok/prov-new/new-model",
        selection_snapshot=snap,
    )
    assert (cfg.model, cfg.provider_id) == ("new-model", "prov-new")
    assert seen["provider_id"] == "prov-new"
    assert seen["model"] == "new-model"


async def test_proxy_snapshot_provider_gone_fails_closed_without_magpie(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    from agentcore.billing import gate
    from agentcore.db.repositories import UserRepository

    monkeypatch.setattr(
        "agentcore.db.repositories.ConversationRepository.get_by_id",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        UserRepository,
        "get_by_id",
        AsyncMock(return_value=SimpleNamespace(user_id="u1", status="active")),
    )
    monkeypatch.setattr(
        gate, "resolve_user_llm_credentials", AsyncMock(return_value=None)
    )
    magpie_credentials = AsyncMock(
        side_effect=AssertionError("must not fall back to Magpie")
    )
    monkeypatch.setattr(
        "agentcore.llm.magpie.magpie_connection",
        SimpleNamespace(credentials=magpie_credentials),
    )
    with pytest.raises(BYOKKeyMissingError):
        await proxy._resolve_inference_credentials(
            None,
            None,
            SimpleNamespace(user_id="u1"),
            selection_snapshot=InferenceSelectionSnapshot("byok", "prov-gone", "m1"),
        )
    magpie_credentials.assert_not_awaited()


async def test_proxy_snapshot_magpie_model_gone_fails_closed(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    from agentcore.db.repositories import UserRepository

    monkeypatch.setattr(
        "agentcore.db.repositories.ConversationRepository.get_by_id",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        UserRepository,
        "get_by_id",
        AsyncMock(return_value=SimpleNamespace(user_id="u1", status="active")),
    )
    monkeypatch.setattr(
        "agentcore.llm.magpie.magpie_connection",
        SimpleNamespace(
            credentials=AsyncMock(side_effect=MagpieError("model unavailable"))
        ),
    )
    with pytest.raises(MagpieError):
        await proxy._resolve_inference_credentials(
            None,
            None,
            SimpleNamespace(user_id="u1"),
            selection_snapshot=InferenceSelectionSnapshot("magpie", None, "gone/model"),
        )


async def test_proxy_local_snapshot_platform_origin_rejected(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setattr(
        "agentcore.db.repositories.ConversationRepository.get_by_id",
        AsyncMock(return_value=None),
    )
    with pytest.raises(ValidationError):
        await proxy._resolve_inference_credentials(
            None,
            None,
            SimpleNamespace(user_id="u1"),
            selection_snapshot=InferenceSelectionSnapshot("platform", None, "glm"),
        )


async def test_proxy_without_snapshot_keeps_live_resolution(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setattr(
        "agentcore.db.repositories.ConversationRepository.get_by_id",
        AsyncMock(return_value=SimpleNamespace(id="c1")),
    )
    live = AsyncMock(
        return_value=ModelSelection("live/model", "byok", "prov-live")
    )
    monkeypatch.setattr(proxy, "resolve_conversation_model_selection", live)

    async def _preflight(**kw):
        return LLMCredentials(
            api_key="sk",
            base_url="https://x.invalid/v1",
            default_model=kw["model"],
            source="user",
            provider_id=kw["provider_id"],
        )

    monkeypatch.setattr(proxy, "preflight_llm_credentials", _preflight)
    cfg = await proxy._resolve_inference_credentials(
        None,
        None,
        SimpleNamespace(user_id="u1"),
        conversation_id="c1",
    )
    assert (cfg.model, cfg.provider_id) == ("live/model", "prov-live")
    live.assert_awaited_once()


async def test_frozen_byok_snapshot_survives_broken_profile_knob_lookup(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    from agentcore.llm.model_profiles import LlmModelProfileService

    monkeypatch.setattr(
        LlmModelProfileService,
        "expand",
        AsyncMock(side_effect=MagpieError("unavailable")),
    )
    effort = await proxy._resolve_profile_reasoning_effort(
        None,
        "u1",
        None,
        selected_model="old/model",
        selected_origin="byok",
        selected_provider_id="prov-old",
    )
    assert effort is None


async def test_route_forwards_token_snapshot_to_resolver(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    from fastapi.responses import JSONResponse
    from starlette.requests import Request

    raw = create_inference_token(
        "u1", selection=InferenceSelectionSnapshot("byok", "prov-old", "old/model")
    )
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/v1/inference/v1/chat/completions",
        "headers": [(b"authorization", f"Bearer {raw}".encode())],
        "query_string": b"",
    }

    async def receive():
        import asyncio

        await asyncio.Event().wait()

    request = Request(scope, receive=receive)

    async def _json():
        return {
            "stream": False,
            "messages": [{"role": "user", "content": "hi"}],
            "model": "old/model",
        }

    request.json = _json  # type: ignore[method-assign]
    captured: dict = {}

    async def _resolve(_session, _cost_repo, _user, **kw):
        captured.update(kw)
        return ModelConfig(
            model="old/model",
            base_url="https://old.invalid/v1",
            api_key="sk-old",
            source="byok",
            purpose="chat",
            provider_id="prov-old",
        )

    monkeypatch.setattr(proxy, "_resolve_inference_credentials", _resolve)
    monkeypatch.setattr(proxy, "enforce_inference_proxy_rate_limit", AsyncMock())
    monkeypatch.setattr(
        proxy, "_resolve_profile_reasoning_effort", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(proxy, "build_provider", lambda _creds: SimpleNamespace())
    monkeypatch.setattr(proxy, "release_request_db_before_sse", AsyncMock())
    monkeypatch.setattr(
        "agentcore.llm.credentials.bind_credential_pricing_context",
        lambda *_a, **_k: None,
    )

    async def _forward_unary(_provider, _request, **_kw):
        return JSONResponse({"ok": True})

    monkeypatch.setattr(proxy, "_forward_unary", _forward_unary)
    resp = await proxy.inference_chat_completions(
        request=request,
        user=SimpleNamespace(user_id="u1"),
        session=None,
        cost_repo=None,
    )
    assert resp.status_code == 200
    assert captured["selection_snapshot"] == InferenceSelectionSnapshot(
        "byok", "prov-old", "old/model"
    )
