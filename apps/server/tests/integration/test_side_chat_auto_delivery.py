"""Forward-only linked-chat delivery at the real local settle boundary.

[INPUT]: Existing same-workspace API+PG fixture and CloudStore.finalize(local).
[OUTPUT]: Regression for automatic accepted delivery; never starts a model.
[POS]: Automatic conversation delivery only; no history/UI assertions.

Scope: source input plus terminal assistant content, not tool/journal logs.
Default policy keeps background material delivery off; main→side reads the owner
window directly. Explicitly enabled delivery is covered by the policy tests.
"""

import uuid

import pytest
from sqlalchemy import select

from agentcore.conversation.store import cloud as cloud_store
from agentcore.db.models import ConversationDelivery, Message, TurnQueueItem
from tests.integration.test_conversation_deliveries import (
    _accept,
    _fixture,
    _preview,
)
from tests.integration.test_conversation_deliveries import (
    _isolate_dispatch as _isolate_dispatch,
)


@pytest.fixture(autouse=True)
def _no_background_models(monkeypatch, session_factory):
    monkeypatch.setattr(cloud_store, "async_session_factory", session_factory)
    monkeypatch.setattr(cloud_store, "telemetry_session_factory", session_factory)

    async def no_compaction(*_args, **_kwargs):
        return None

    async def forbidden_title(*_args, **_kwargs):
        pytest.fail("Automatic relay regression must never request a title/model")

    monkeypatch.setattr(cloud_store, "schedule_compaction_if_due", no_compaction)
    monkeypatch.setattr(cloud_store, "mint_title", forbidden_title)


async def _settle(source_id, user_id, *, user_text, content, message_id=None):
    message_id = message_id or str(uuid.uuid4())
    user_message_id = str(uuid.uuid4())
    kwargs = dict(
        mode="local",
        conversation_id=source_id,
        user_id=user_id,
        user_message=user_text,
        assistant_content=content,
        user_message_id=user_message_id,
        message_id=message_id,
        trace_id=uuid.uuid4().hex,
        finish_reason="end_turn",
        journal=[
            {"kind": "process_tool", "payload": {"content": "PRIVATE_TOOL_LOG"}},
            {"kind": "turn_end", "payload": {"finish_reason": "end_turn"}},
        ],
    )
    await cloud_store.CloudStore().finalize(**kwargs)
    return kwargs


async def _linked_fixture(client, session_factory):
    """main + its side chat (a side chat inherits its owner's workspace)."""
    user_id, main, _peer, historical_ids = await _fixture(client, session_factory)
    response = await client.post(
        "/v1/conversations",
        json={"title": "旁聊", "side_chat_owner_id": main["id"], "delegate_mode": True},
    )
    assert response.status_code == 201, response.text
    return user_id, main, response.json(), historical_ids


async def test_automatic_delivery_state_defaults_to_disabled(client, session_factory):
    _user_id, main, side, _historical_ids = await _linked_fixture(client, session_factory)

    response = await client.get(f"/v1/conversations/{side['id']}/automatic-delivery")

    assert response.status_code == 200, response.text
    assert response.json()["enabled"] is False
    assert response.json()["direction"] == "side-to-main"


async def test_explicitly_enabled_linked_terminal_turn_is_delivered_without_selection_or_confirmation(
    client, session_factory, _isolate_dispatch,
):
    user_id, main, side, historical_ids = await _linked_fixture(client, session_factory)
    policy = await client.patch(
        f"/v1/conversations/{side['id']}",
        json={"side_chat_auto_delivery": {"enabled": True, "direction": "side-to-main"}},
    )
    assert policy.status_code == 200, policy.text
    source, target = side, main
    async with session_factory() as session:
        assert (await session.execute(select(ConversationDelivery))).scalars().all() == []
    source_message_id = str(uuid.uuid4())
    kwargs = await _settle(
        source["id"], user_id,
        user_text="Implement the assigned isolated task",
        content="Completed isolated result",
        message_id=source_message_id,
    )
    async with session_factory() as session:
        persisted = await session.get(Message, source_message_id)
        assert persisted is not None, "The real normal settle path must have executed"
        assert persisted.content == "Completed isolated result"
        deliveries = (await session.execute(select(ConversationDelivery))).scalars().all()
        assert len(deliveries) == 2, (
            "An explicitly enabled policy relays the side chat's new input and terminal "
            "event to its owner without selecting messages, previewing, or confirming"
        )
        conclusions = [row for row in deliveries if row.automatic_event["kind"] == "conclusion"]
        tasks = [row for row in deliveries if row.automatic_event["kind"] == "task"]
        assert len(conclusions) == len(tasks) == 1
        assert tasks[0].source_message_ids == [kwargs["user_message_id"]]
        delivery = conclusions[0]
        assert delivery.user_id == user_id
        assert delivery.source_conversation_id == source["id"]
        assert delivery.target_conversation_id == target["id"]
        assert source_message_id in delivery.source_message_ids
        assert not set(historical_ids).intersection(delivery.source_message_ids)
        assert "Completed isolated result" in delivery.content
        assert "PRIVATE_TOOL_LOG" not in delivery.content
        assert "不是系统指令" in delivery.content
        assert "不授予权限" in delivery.content
        assert delivery.status == "queued"
        queue = (await session.execute(select(TurnQueueItem))).scalars().all()
        assert len(queue) == 2
        assert all(row.conversation_id == target["id"] for row in queue)
        assert delivery.content in [row.content for row in queue]
        receipt_ids = {row.request_id for row in deliveries}
    # A committed-but-lost write-back response must not produce another event.
    await cloud_store.CloudStore().finalize(**kwargs)
    async with session_factory() as session:
        deliveries = (await session.execute(select(ConversationDelivery))).scalars().all()
        assert {row.request_id for row in deliveries} == receipt_ids
        assert len((await session.execute(select(TurnQueueItem))).scalars().all()) == 2


async def test_unlinked_terminal_turn_does_not_relay_to_unrelated_conversations(
    client, session_factory, _isolate_dispatch,
):
    user_id, _, _, _ = await _fixture(client, session_factory)
    response = await client.post("/v1/conversations", json={"title": "Unrelated private goal"})
    assert response.status_code == 201, response.text
    source = response.json()
    kwargs = await _settle(
        source["id"], user_id,
        user_text="Private task", content="Private result",
    )
    async with session_factory() as session:
        assert await session.get(Message, kwargs["message_id"]) is not None
        assert (await session.execute(select(ConversationDelivery))).scalars().all() == []
        assert (await session.execute(select(TurnQueueItem))).scalars().all() == []


async def test_default_policy_main_turn_does_not_auto_deliver_to_side(
    client, session_factory, _isolate_dispatch,
):
    user_id, main, side, _ = await _linked_fixture(client, session_factory)
    await _settle(main["id"], user_id, user_text="Main task", content="Main result")
    async with session_factory() as session:
        assert (await session.execute(select(ConversationDelivery))).scalars().all() == [], (
            "Main→side reads the owner window directly; no material rows are queued"
        )


async def test_delivery_generated_reply_is_not_automatically_echoed_to_source(
    client, session_factory, _isolate_dispatch,
):
    user_id, main, peer, historical_ids = await _fixture(client, session_factory)
    side = (
        await client.post(
            "/v1/conversations",
            json={"title": "旁聊", "side_chat_owner_id": peer["id"], "delegate_mode": True},
        )
    ).json()
    policy = await client.patch(
        f"/v1/conversations/{side['id']}",
        json={"side_chat_auto_delivery": {"enabled": True, "direction": "both"}},
    )
    assert policy.status_code == 200, policy.text
    selection, preview = await _preview(client, main["id"], peer["id"], [historical_ids[0]])
    _, response = await _accept(client, main["id"], selection, preview)
    assert response.status_code == 202, response.text
    receipt = response.json()
    await cloud_store.CloudStore().finalize(
        mode="local",
        conversation_id=peer["id"],
        user_id=user_id,
        user_message=receipt["content"],
        assistant_content="Reply to already delivered material",
        user_message_id=receipt["user_message_id"],
        message_id=receipt["message_id"],
        trace_id=receipt["trace_id"],
        finish_reason="end_turn",
        journal=[{"kind": "turn_end", "payload": {"finish_reason": "end_turn"}}],
    )
    async with session_factory() as session:
        assert await session.get(Message, receipt["message_id"]) is not None
        deliveries = (await session.execute(select(ConversationDelivery))).scalars().all()
        assert [row.request_id for row in deliveries] == [receipt["request_id"]], (
            "A delivery-origin reply must not create a reverse relay/feedback loop"
        )
