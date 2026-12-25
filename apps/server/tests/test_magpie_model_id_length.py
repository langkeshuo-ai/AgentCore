"""A model accepted by Magpie discovery must fit the profile API and database."""

import pytest
from pydantic import ValidationError

from agentcore.api.schemas.llm_model_profiles import ModelProfileSlot
from agentcore.db.models.llm_profiles import LlmModelProfile


def test_full_magpie_id_fits_profile_api_and_both_database_slots():
    model = "route/" + "x" * 2042
    slot = ModelProfileSlot(origin="magpie", provider_id=None, model=model)
    assert slot.model == model
    for name in ("main_model", "worker_model"):
        assert LlmModelProfile.__table__.columns[name].type.length >= len(model)


def test_profile_rejects_ids_above_discovery_bound():
    with pytest.raises(ValidationError):
        ModelProfileSlot(origin="magpie", provider_id=None, model="x" * 2049)
