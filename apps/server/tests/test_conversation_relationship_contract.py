"""Organizational parents and side-chat owners are not execution identities.

Missing schema fields currently discard these identities. PostgreSQL concurrency
and persistence have separate integration tests; these tests do not claim them.
"""
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from pydantic import ValidationError
from sqlalchemy import CheckConstraint

from agentcore.api.schemas.conversations import (
    CreateConversationRequest,
    UpdateConversationRequest,
    conversation_summary_from_orm,
)
from agentcore.db.models import Conversation

PARENT = "11111111-1111-4111-8111-111111111111"
OWNER = "22222222-2222-4222-8222-222222222222"
CHILD = "33333333-3333-4333-8333-333333333333"


def test_create_preserves_distinct_parent_and_side_chat_owner():
    request = CreateConversationRequest.model_validate({
        "title": "空白子会话",
        "parent_conversation_id": PARENT,
        "side_chat_owner_id": OWNER,
    })
    wire = request.model_dump(mode="json")
    assert wire.get("parent_conversation_id") == PARENT
    assert wire.get("side_chat_owner_id") == OWNER
    assert "run_id" not in wire
    assert "execution_id" not in wire


@pytest.mark.parametrize("field", ["parent_conversation_id", "side_chat_owner_id"])
def test_relationship_ids_reject_non_uuid_instead_of_reaching_database(field):
    with pytest.raises(ValidationError):
        CreateConversationRequest.model_validate({field: "not-a-conversation-id"})


def test_patch_distinguishes_omitted_parent_from_explicit_detach():
    assert "parent_conversation_id" not in UpdateConversationRequest().model_fields_set
    detach = UpdateConversationRequest.model_validate({"parent_conversation_id": None})
    assert "parent_conversation_id" in detach.model_fields_set
    assert detach.model_dump().get("parent_conversation_id") is None


def test_summary_round_trips_relationships_without_inventing_legacy_parent():
    now = datetime(2026, 12, 7, tzinfo=UTC)
    base = dict(
        id=CHILD, title="独立输入", created_at=now, updated_at=now,
        permission_axes={"boundary": "read"},
    )
    linked = conversation_summary_from_orm(SimpleNamespace(
        **base, parent_conversation_id=PARENT, side_chat_owner_id=OWNER,
    )).model_dump(mode="json")
    assert linked.get("parent_conversation_id") == PARENT
    assert linked.get("side_chat_owner_id") == OWNER
    legacy = conversation_summary_from_orm(SimpleNamespace(**base)).model_dump(mode="json")
    assert legacy.get("parent_conversation_id") is None
    assert legacy.get("side_chat_owner_id") is None


def test_relationship_foreign_keys_do_not_delete_independent_children():
    for name in ("parent_conversation_id", "side_chat_owner_id"):
        assert name in Conversation.__table__.columns
        column = Conversation.__table__.columns[name]
        assert column.nullable
        foreign_keys = list(column.foreign_keys)
        assert len(foreign_keys) == 1
        assert foreign_keys[0].target_fullname == "conversations.id"
        assert foreign_keys[0].ondelete == "SET NULL"
    checks = {
        constraint.name for constraint in Conversation.__table__.constraints
        if isinstance(constraint, CheckConstraint)
    }
    assert "ck_conversations_parent_not_self" in checks
    assert "ck_conversations_side_owner_not_self" in checks
