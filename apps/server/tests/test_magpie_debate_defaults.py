"""Local debate defaults must use catalog identities, never hosted heuristics."""

from __future__ import annotations

import pytest

from agentcore.llm.catalog import ModelCatalog, ModelCatalogCurrent, ModelCatalogEntry
from agentcore.runtime.debate import models
from agentcore.runtime.debate.types import DebateConfig, DebateForm, DebateSide


@pytest.fixture(autouse=True)
def _local_mode(monkeypatch):
    monkeypatch.setenv("AGENTCORE_ENV", "local")

    def forbidden(*_args, **_kwargs):
        pytest.fail("local defaults must not consult platform allowlists or supplier heuristics")

    monkeypatch.setattr("agentcore.billing.preference.platform_model_allowlist", forbidden)
    monkeypatch.setattr(models, "_is_deepseek_family", forbidden)


def _entry(mid: str, *, available: bool = True, origin: str = "magpie") -> ModelCatalogEntry:
    return ModelCatalogEntry(
        id=mid,
        origin=origin,  # type: ignore[arg-type]
        display_name=mid,
        vendor="",
        available=available,
        provider_id="p" if origin == "byok" else None,
    )


def _catalog(*entries: ModelCatalogEntry) -> ModelCatalog:
    return ModelCatalog(
        current=ModelCatalogCurrent(id="not-a-default", origin="magpie"),
        byok_configured=False,
        models=list(entries),
    )


def _config(**kwargs) -> DebateConfig:
    return DebateConfig(
        motion="m",
        form=DebateForm.DEBATE,
        sides=[
            DebateSide(key="a", name="pro", stance="for"),
            DebateSide(key="b", name="con", stance="against"),
        ],
        **kwargs,
    )


def test_matchup_uses_exactly_two_distinct_available_magpie_identities():
    cat = _catalog(
        _entry("platform/deepseek/opaque"),
        _entry("tenant/opaque/second"),
        _entry("tenant/opaque/second"),
        _entry("removed", available=False),
        _entry("hosted-a", origin="platform"),
        _entry("hosted-b", origin="platform"),
        _entry("deepseek-chat", origin="byok"),
    )
    before = repr(cat)
    assert models.resolve_default_matchup(cat) == (
        models.ModelIdentity("platform/deepseek/opaque", "magpie"),
        models.ModelIdentity("tenant/opaque/second", "magpie"),
    )
    assert repr(cat) == before
    assert all(not row.capabilities for row in cat.models)


@pytest.mark.parametrize("ids", [[], ["only"], ["only", "only"], ["a", "b", "deepseek"]])
def test_matchup_rejects_nonunique_default_cardinality(ids):
    cat = _catalog(
        *(_entry(mid) for mid in ids),
        _entry("hosted-a", origin="platform"),
        _entry("hosted-b", origin="platform"),
    )
    assert models.resolve_default_matchup(cat) is None


def test_moderator_follows_available_explicit_turn_main_without_name_bias():
    turn = models.ModelIdentity("tenant/selected/opaque", "magpie")
    resolution = models.resolve_moderator_identity(
        catalog=_catalog(_entry("deepseek"), _entry(turn.model)),
        debater_identities=[turn, turn],
        turn_main=turn,
    )
    assert resolution.identity == turn
    assert resolution.same_model_debate is False


def test_moderator_accepts_explicit_magpie_ref_turn_main():
    resolution = models.resolve_moderator_identity(
        catalog=_catalog(_entry("a"), _entry("tenant/chosen")),
        debater_identities=[],
        turn_main=models.ModelIdentity("@magpie/tenant/chosen"),
    )
    assert resolution.identity == models.ModelIdentity("tenant/chosen", "magpie")


def test_moderator_without_turn_allows_only_sole_magpie_identity():
    resolution = models.resolve_moderator_identity(
        catalog=_catalog(
            _entry("tenant/sole"),
            _entry("tenant/sole"),
            _entry("removed", available=False),
            _entry("deepseek", origin="platform"),
        ),
        debater_identities=[],
        turn_main=models.ModelIdentity(),
    )
    assert resolution.identity == models.ModelIdentity("tenant/sole", "magpie")
    assert resolution.same_model_debate is True


@pytest.mark.parametrize(
    "turn",
    [
        models.ModelIdentity(),
        models.ModelIdentity("removed", "magpie"),
        models.ModelIdentity("missing", "magpie"),
        models.ModelIdentity("a", "platform"),
        models.ModelIdentity("a"),
        models.ModelIdentity("a", "magpie", "invalid-provider"),
    ],
)
def test_moderator_never_arbitrarily_selects_from_multiple_candidates(turn):
    resolution = models.resolve_moderator_identity(
        catalog=_catalog(_entry("a"), _entry("b"), _entry("removed", available=False)),
        debater_identities=[models.ModelIdentity("a", "magpie")],
        turn_main=turn,
    )
    assert resolution.identity.is_empty()


@pytest.mark.parametrize("mid", ["missing", "removed"])
def test_invalid_explicit_turn_does_not_fall_back_to_sole_candidate(mid):
    resolution = models.resolve_moderator_identity(
        catalog=_catalog(_entry("sole"), _entry("removed", available=False)),
        debater_identities=[],
        turn_main=models.ModelIdentity(mid, "magpie"),
    )
    assert resolution.identity.is_empty()


@pytest.mark.asyncio
async def test_prepare_cross_model_uses_opaque_pair_and_turn_moderator():
    cfg = _config()
    err = await models.prepare_debate_model_plan(
        cfg,
        user_id="u",
        turn_model="platform/opaque/second",
        turn_origin="magpie",
        catalog=_catalog(_entry("tenant/first"), _entry("platform/opaque/second")),
        cross_model=True,
    )
    assert err == ""
    assert [(s.model, s.origin) for s in cfg.sides] == [
        ("tenant/first", "magpie"),
        ("platform/opaque/second", "magpie"),
    ]
    assert cfg.moderator_route == "@magpie/platform/opaque/second"
    assert cfg.moderator_origin == "magpie"
    assert cfg.same_model_debate is False


@pytest.mark.asyncio
@pytest.mark.parametrize("ids", [[], ["sole"], ["a", "b", "deepseek"]])
async def test_prepare_cross_model_failure_only_offers_explicit_magpie_refs(ids):
    cfg = _config()
    err = await models.prepare_debate_model_plan(
        cfg,
        user_id="u",
        turn_model="",
        catalog=_catalog(
            *(_entry(mid) for mid in ids),
            _entry("unavailable", available=False),
            _entry("hosted", origin="platform"),
        ),
        cross_model=True,
    )
    assert "cross_model" in err and "@magpie/" in err
    assert not any(word in err.lower() for word in ["byok", "allowlist", "deepseek"])
    assert [row["ref"] for row in cfg.model_candidates] == [f"@magpie/{mid}" for mid in ids]
    assert all(not side.model for side in cfg.sides)
    assert cfg.moderator_route == ""


@pytest.mark.asyncio
@pytest.mark.parametrize("ids", [[], ["a", "b"], ["a", "b", "deepseek"]])
async def test_prepare_requires_moderator_selection_when_no_unique_default(ids):
    cfg = _config()
    err = await models.prepare_debate_model_plan(
        cfg,
        user_id="u",
        turn_model="",
        catalog=_catalog(
            *(_entry(mid) for mid in ids),
            _entry("removed", available=False),
            _entry("hosted", origin="platform"),
        ),
    )
    assert "moderator_model" in err and "@magpie/" in err
    assert [row["ref"] for row in cfg.model_candidates] == [f"@magpie/{mid}" for mid in ids]
    assert cfg.moderator_model == cfg.moderator_route == ""


@pytest.mark.asyncio
async def test_prepare_without_catalog_cannot_assume_turn_is_available():
    cfg = _config()
    err = await models.prepare_debate_model_plan(
        cfg, user_id="u", turn_model="unknown", turn_origin="magpie"
    )
    assert err
    assert cfg.moderator_model == cfg.moderator_route == ""


@pytest.mark.asyncio
async def test_prepare_sole_magpie_default_without_turn():
    cfg = _config()
    err = await models.prepare_debate_model_plan(
        cfg, user_id="u", turn_model="", catalog=_catalog(_entry("tenant/sole"))
    )
    assert err == ""
    assert cfg.moderator_route == "@magpie/tenant/sole"
    assert cfg.moderator_origin == "magpie"
    assert cfg.same_model_debate is True


@pytest.mark.asyncio
async def test_explicit_refs_allow_selection_from_larger_catalog():
    cfg = _config(moderator_model="@magpie/c")
    cfg.sides[0] = DebateSide(key="a", name="pro", stance="for", model="@magpie/a")
    cfg.sides[1] = DebateSide(key="b", name="con", stance="against", model="@magpie/b")
    err = await models.prepare_debate_model_plan(
        cfg,
        user_id="u",
        turn_model="",
        catalog=_catalog(*(_entry(mid) for mid in ["a", "b", "c"])),
        cross_model=True,
    )
    assert err == ""
    assert [s.model for s in cfg.sides] == ["a", "b"]
    assert cfg.moderator_route == "@magpie/c"


@pytest.mark.asyncio
@pytest.mark.parametrize("where", ["side", "moderator"])
@pytest.mark.parametrize("mid", ["missing", "removed"])
async def test_explicit_invalid_or_removed_selection_remains_invalid(where, mid):
    cfg = _config()
    if where == "side":
        cfg.sides[0] = DebateSide(key="a", name="pro", stance="for", model=f"@magpie/{mid}")
    else:
        cfg.moderator_model = f"@magpie/{mid}"
    err = await models.prepare_debate_model_plan(
        cfg,
        user_id="u",
        turn_model="sole",
        turn_origin="magpie",
        catalog=_catalog(_entry("sole"), _entry("removed", available=False)),
    )
    assert err and mid in err
    assert cfg.moderator_route == ""


def test_local_mentions_do_not_expand_supplier_families():
    result = models.resolve_model_mention("DeepSeek", _catalog(_entry("deepseek-chat")))
    assert not result.ok
    assert [row["ref"] for row in result.candidates] == ["@magpie/deepseek-chat"]


def test_local_exact_mention_remains_available_without_capability_guesses():
    result = models.resolve_model_mention("tenant/opaque", _catalog(_entry("tenant/opaque")))
    assert result.ok
    assert result.identity == models.ModelIdentity("tenant/opaque", "magpie")


def test_local_same_model_defaults_still_require_available_catalog():
    assert models.debate_needs_model_catalog(_config(), cross_model=False)


@pytest.mark.asyncio
async def test_prepare_accepts_production_opaque_turn_route_without_origin():
    cfg = _config()
    err = await models.prepare_debate_model_plan(
        cfg,
        user_id="u",
        turn_model="platform/opaque/main",
        catalog=_catalog(_entry("other"), _entry("platform/opaque/main")),
    )
    assert err == ""
    assert cfg.moderator_model == "platform/opaque/main"
    assert cfg.moderator_route == "@magpie/platform/opaque/main"
    assert cfg.moderator_origin == "magpie"
