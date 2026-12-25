"""Same raw model names must not share a payer or profile parameters."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from agentcore.api.routes.inference.proxy import _resolve_profile_reasoning_effort
from agentcore.llm.credentials import LLMCredentials
from agentcore.llm.model_profiles import LlmModelProfileService
from agentcore.llm.model_selection import turn_profiles_for_turn
from agentcore.llm.resolve import ModelSelection

PID = "11111111-1111-4111-8111-111111111111"
OTHER_PID = "22222222-2222-4222-8222-222222222222"


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")
    monkeypatch.setenv("LOCAL_NETWORK_POLICY", "magpie_managed")


@pytest.mark.parametrize("source,provider_id,origin", [("user", PID, "byok"), ("magpie", None, "magpie")])
def test_credential_fallback_keeps_explicit_main_identity(source, provider_id, origin):
    credentials = LLMCredentials(
        api_key="fixture-not-real", base_url="http://127.0.0.1:9/v1",
        default_model="same/model", source=source, provider_id=provider_id,
    )
    profile = turn_profiles_for_turn(llm_credentials=credentials)
    assert profile.model == "same/model"
    assert (profile.main_origin, profile.main_provider_id) == (origin, provider_id)
    assert turn_profiles_for_turn(profile, replace(credentials, default_model="other")) is profile


def test_unspecified_proxy_credentials_do_not_guess_provider_from_raw_uuid():
    credentials = LLMCredentials(
        api_key="fixture-ticket", base_url="http://127.0.0.1:9/v1/inference/v1",
        default_model=f"{PID}/opaque", source="user",
    )
    profile = turn_profiles_for_turn(llm_credentials=credentials)
    assert profile.model == f"{PID}/opaque"
    assert (profile.main_origin, profile.main_provider_id) == (None, None)


@pytest.mark.parametrize("profile_origin,profile_pid,selected_origin,selected_pid,expected", [
    ("magpie", None, "byok", PID, None),
    ("byok", PID, "magpie", None, None),
    ("byok", PID, "byok", OTHER_PID, None),
    ("byok", PID, "byok", PID, "high"),
    ("magpie", None, "magpie", None, "high"),
])
async def test_proxy_profile_knobs_require_exact_model_identity(
    monkeypatch, profile_origin, profile_pid, selected_origin, selected_pid, expected,
):
    monkeypatch.setattr(LlmModelProfileService, "expand", AsyncMock(return_value=SimpleNamespace(
        main=ModelSelection("same/model", profile_origin, profile_pid), reasoning_effort="high",
    )))
    effort = await _resolve_profile_reasoning_effort(
        None, "owner", None, selected_model="same/model",
        selected_origin=selected_origin, selected_provider_id=selected_pid,
    )
    assert effort == expected


async def test_proxy_profile_knobs_byok_ignores_old_magpie_error(monkeypatch):
    from agentcore.llm.magpie import MagpieError

    monkeypatch.setattr(
        LlmModelProfileService,
        "expand",
        AsyncMock(side_effect=MagpieError("empty_catalog")),
    )
    effort = await _resolve_profile_reasoning_effort(
        None,
        "owner",
        None,
        selected_model="same/model",
        selected_origin="byok",
        selected_provider_id=PID,
    )
    assert effort is None
