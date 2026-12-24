"""Explicit cross-conversation send: real API/PG acceptance, never a model call.

Send targets another main conversation in the same workspace (folder); side-chat
↔ owner communication is automatic and never an explicit target.
"""

import asyncio
import importlib.util
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import func, inspect, select, text

import agentcore.db.base as db_base
from agentcore.api.routes.conversations import _helpers
from agentcore.db.models import (
    Conversation,
    ConversationDelivery,
    Message,
    TurnJournalRow,
    TurnLeaseRow,
    TurnQueueItem,
)
from agentcore.db.repositories.turn_queue import TurnQueueRepository
from agentcore.runtime.turn.durable import claim_durable_start, queued_turn_from_record
from agentcore.runtime.turn.queue import TurnQueue, turn_queue
from tests.integration.conftest import register_and_login


@pytest.fixture(autouse=True)
def _isolate_dispatch(monkeypatch, session_factory):
    from agentcore.conversation import midflight_persist

    monkeypatch.setattr(db_base, "async_session_factory", session_factory)
    monkeypatch.setattr(midflight_persist, "async_session_factory", session_factory)
    # Acceptance tests inspect the real durable FIFO, without starting a model.
    monkeypatch.setattr(TurnQueue, "schedule_drain", lambda *args, **kwargs: None)
    seen = []

    async def preflight(*, conv, **kwargs):
        seen.append(conv.id)
        return _helpers.TurnPreflightResult(credentials=None)

    monkeypatch.setattr(_helpers, "_preflight_turn_llm", preflight)
    yield seen
    for conversation_id in list(turn_queue._queues):
        turn_queue.clear(conversation_id)


async def _fixture(client, session_factory, *, local=False):
    """Two main conversations in one workspace (folder) — the explicit-send shape."""
    user_id = await register_and_login(client, "delivery-" + uuid.uuid4().hex[:8])
    if local:
        client.headers["X-Client-Device"] = "delivery-device-a"
    folder_body = (
        {
            "name": "投递工作区",
            "mode": "local",
            "local_root_id": "delivery-owned-root",
            "local_subpath": "project",
        }
        if local
        else {"name": "投递工作区", "mode": "cloud"}
    )
    response = await client.post("/v1/folders", json=folder_body)
    assert response.status_code in (200, 201), response.text
    folder = response.json()
    response = await client.post(
        "/v1/conversations",
        json={"title": "准确主目标", "delegate_mode": False, "folder_id": folder["id"]},
    )
    assert response.status_code == 201, response.text
    main = response.json()
    response = await client.post(
        "/v1/conversations",
        json={"title": "准确目标", "delegate_mode": True, "folder_id": folder["id"]},
    )
    assert response.status_code == 201, response.text
    peer = response.json()
    ids = [str(uuid.uuid4()), str(uuid.uuid4())]
    async with session_factory() as session:
        for conv, mid, content in zip((main, peer), ids, ("主选中内容", "目标选中内容"), strict=True):
            session.add(
                Message(id=mid, conversation_id=conv["id"], role="assistant", content=content)
            )
        await session.commit()
    return user_id, main, peer, ids


async def _preview(client, source, target, message_ids, **kwargs):
    body = {"target_conversation_id": target, "source_message_ids": message_ids, **kwargs}
    response = await client.post(f"/v1/conversations/{source}/deliveries/preview", json=body)
    assert response.status_code == 200, response.text
    return body, response.json()


async def _accept(client, source, body, preview, request_id=None, **kwargs):
    payload = {
        **body,
        "request_id": request_id or str(uuid.uuid4()),
        "preview_hash": preview["payload_hash"],
        "confirmed": True,
    }
    response = await client.post(f"/v1/conversations/{source}/deliveries", json=payload, **kwargs)
    return payload, response


@pytest.mark.parametrize("reverse", [False, True])
async def test_confirmed_delivery_is_one_durable_normal_user_input(
    client,
    session_factory,
    _isolate_dispatch,
    reverse,
):
    user, main, peer, mids = await _fixture(client, session_factory)
    source, target, mid = (peer, main, mids[1]) if reverse else (main, peer, mids[0])
    body, preview = await _preview(client, source["id"], target["id"], [mid])
    assert preview["target_conversation_id"] == target["id"]
    assert preview["target_title"] == target["title"]
    assert ("目标选中内容" if reverse else "主选中内容") in preview["content"]
    assert _isolate_dispatch == [], "Preview is not admission or execution"
    payload, accepted = await _accept(client, source["id"], body, preview)
    assert accepted.status_code == 202, accepted.text
    receipt = accepted.json()
    assert receipt["status"] == "queued"
    assert receipt["content"] == preview["content"]
    assert receipt["target_conversation_id"] == target["id"]
    assert _isolate_dispatch == [target["id"]]
    repeated = await client.post(f"/v1/conversations/{source['id']}/deliveries", json=payload)
    assert repeated.status_code == 202, repeated.text
    assert repeated.json()["user_message_id"] == receipt["user_message_id"]
    assert repeated.json()["message_id"] == receipt["message_id"]
    async with session_factory() as session:
        rows = (
            (
                await session.execute(
                    select(TurnQueueItem).where(
                        TurnQueueItem.conversation_id == target["id"],
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(rows) == 1
        assert rows[0].content == preview["content"]
        assert rows[0].user_message_id == receipt["user_message_id"]
        assert rows[0].message_id == receipt["message_id"]
        assert rows[0].user_id == user
        assert rows[0].engine == "cloud"
        assert (
            await session.execute(
                select(func.count())
                .select_from(Message)
                .where(
                    Message.conversation_id == target["id"],
                    Message.role == "user",
                )
            )
        ).scalar_one() == 0, "Acceptance must not double-write an optimistic user bubble"


async def test_preview_change_or_same_request_different_payload_is_rejected(
    client, session_factory
):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    request_id = str(uuid.uuid4())
    payload, accepted = await _accept(client, main["id"], body, preview, request_id)
    assert accepted.status_code == 202, accepted.text
    conflict = await client.post(
        f"/v1/conversations/{main['id']}/deliveries",
        json={
            **payload,
            "summary": "不同意图不能复用已接受 ID",
        },
    )
    assert conflict.status_code == 409, conflict.text
    async with session_factory() as session:
        message = await session.get(Message, mids[0])
        message.content = "确认后来源发生变化"
        await session.commit()
    _, stale = await _accept(client, main["id"], body, preview)
    assert stale.status_code == 409, stale.text
    query = await client.get(f"/v1/conversations/{main['id']}/deliveries/{request_id}")
    assert query.status_code == 200, query.text
    assert query.json()["message_id"] == accepted.json()["message_id"]
    assert "主选中内容" in query.json()["content"]


async def test_unconfirmed_unrelated_or_forged_source_has_no_queue_effect(client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    payload = {
        **body,
        "request_id": str(uuid.uuid4()),
        "preview_hash": preview["payload_hash"],
        "confirmed": False,
    }
    denied = await client.post(f"/v1/conversations/{main['id']}/deliveries", json=payload)
    assert denied.status_code == 422, denied.text
    forged = await client.post(
        f"/v1/conversations/{main['id']}/deliveries/preview",
        json={
            **body,
            "source_message_ids": [mids[1]],
        },
    )
    assert forged.status_code == 404, forged.text
    ordinary = await client.post("/v1/conversations", json={})
    unrelated = await client.post(
        f"/v1/conversations/{main['id']}/deliveries/preview",
        json={
            **body,
            "target_conversation_id": ordinary.json()["id"],
        },
    )
    assert unrelated.status_code == 409, unrelated.text
    async with session_factory() as session:
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0


async def test_foreign_owner_cannot_preview_or_query_receipt(client, new_client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    payload, accepted = await _accept(client, main["id"], body, preview)
    assert accepted.status_code == 202, accepted.text
    async with new_client() as other:
        await register_and_login(other, "delivery-foreign")
        for suffix, request_body in (("/preview", body), ("", payload)):
            result = await other.post(
                f"/v1/conversations/{main['id']}/deliveries{suffix}",
                json=request_body,
            )
            assert result.status_code == 404, result.text
        result = await other.get(
            f"/v1/conversations/{main['id']}/deliveries/{payload['request_id']}"
        )
        assert result.status_code == 404, result.text


async def test_archived_target_cannot_be_previewed_or_queued(client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory)
    response = await client.patch(f"/v1/conversations/{peer['id']}", json={"archived": True})
    assert response.status_code == 200, response.text
    response = await client.post(
        f"/v1/conversations/{main['id']}/deliveries/preview",
        json={
            "target_conversation_id": peer["id"],
            "source_message_ids": [mids[0]],
        },
    )
    assert response.status_code == 409, response.text
    async with session_factory() as session:
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0


async def test_concurrent_receipts_share_one_queue_and_stable_ids(client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    payload = {
        **body,
        "request_id": str(uuid.uuid4()),
        "preview_hash": preview["payload_hash"],
        "confirmed": True,
    }
    responses = await asyncio.gather(
        *(client.post(f"/v1/conversations/{main['id']}/deliveries", json=payload) for _ in range(2))
    )
    assert [r.status_code for r in responses] == [202, 202], [r.text for r in responses]
    assert responses[0].json()["message_id"] == responses[1].json()["message_id"]
    async with session_factory() as session:
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 1


async def test_offline_local_target_stays_durable_without_cloud_fifo(client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory, local=True)
    # Each bare conversation explicitly binds its own normal local container.
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    assert preview["engine"] == "sidecar"
    payload, accepted = await _accept(
        client, main["id"], body, preview, headers={"X-Client-Device": "delivery-device-a"}
    )
    assert accepted.status_code == 202, accepted.text
    assert accepted.json()["status"] == "accepted"
    assert accepted.json()["target_device_id"] == "delivery-device-a"
    async with session_factory() as session:
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0
    pending = await client.get(
        "/v1/conversations/deliveries/pending", headers={"X-Client-Device": "delivery-device-a"}
    )
    assert pending.status_code == 200, pending.text
    assert [row["request_id"] for row in pending.json()] == [payload["request_id"]]
    foreign_device = await client.get(
        "/v1/conversations/deliveries/pending", headers={"X-Client-Device": "delivery-device-b"}
    )
    assert foreign_device.status_code == 200, foreign_device.text
    assert foreign_device.json() == []
    async with session_factory() as session:
        assert await session.get(Conversation, peer["id"]) is not None


async def test_local_pending_keyset_pages_survive_claimed_cursor_without_cross_device_leak(
    client, session_factory
):
    user, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    async with session_factory() as session:
        original = await session.get(ConversationDelivery, response.json()["request_id"])
        data = {
            column.name: getattr(original, column.name)
            for column in ConversationDelivery.__table__.columns
        }
        await session.delete(original)
        await session.flush()
        for index in range(101):
            session.add(
                ConversationDelivery(
                    **{
                        **data,
                        "request_id": str(uuid.UUID(int=index + 1)),
                        "user_message_id": str(uuid.uuid4()),
                        "message_id": str(uuid.uuid4()),
                        "trace_id": uuid.uuid4().hex,
                    }
                )
            )
        await session.commit()
    first = await client.get("/v1/conversations/deliveries/pending")
    assert first.status_code == 200, first.text
    assert len(first.json()) == 100
    cursor = first.json()[-1]["request_id"]
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, cursor)
        row.status = "processing"
        await session.commit()
    second = await client.get("/v1/conversations/deliveries/pending", params={"after": cursor})
    assert second.status_code == 200, second.text
    assert [row["request_id"] for row in second.json()] == [str(uuid.UUID(int=101))]
    other = await client.get(
        "/v1/conversations/deliveries/pending",
        params={"after": cursor},
        headers={"X-Client-Device": "another-install"},
    )
    assert other.json() == []


async def test_online_local_accept_notifies_only_the_owning_device(client, session_factory):
    from agentcore.fulfill.hub import default_fulfiller_hub

    user, main, peer, mids = await _fixture(client, session_factory, local=True)
    hub = default_fulfiller_hub()
    owner = hub.register(user, "delivery-device-a", caps=["workspace"])
    other = hub.register(user, "forwarding-device-b", caps=["workspace"])
    try:
        body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
        assert owner._queue.empty()
        client.headers["X-Client-Device"] = "forwarding-device-b"
        _, response = await _accept(client, main["id"], body, preview)
        assert response.status_code == 202, response.text
        assert not owner._queue.empty(), "An online owner must learn that durable work was accepted"
        frame = owner._queue.get_nowait()
        assert frame == {"type": "conversation_delivery_pending"}
        assert other._queue.empty(), "No instruction or user content is broadcast to other devices"
        async with session_factory() as session:
            assert (
                await session.get(ConversationDelivery, response.json()["request_id"]) is not None
            )
    finally:
        hub.unregister(owner)
        hub.unregister(other)


async def test_local_accept_rollback_never_wakes_the_owner(client, session_factory, monkeypatch):
    from sqlalchemy.ext.asyncio import AsyncSession

    from agentcore.fulfill.hub import default_fulfiller_hub

    user, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    hub = default_fulfiller_hub()
    owner = hub.register(user, "delivery-device-a", caps=["workspace"])
    original = AsyncSession.commit

    async def fail_delivery_commit(self):
        if any(isinstance(row, ConversationDelivery) for row in self.new):
            raise RuntimeError("fixture: acceptance commit unavailable")
        await original(self)

    monkeypatch.setattr(AsyncSession, "commit", fail_delivery_commit)
    try:
        _, response = await _accept(client, main["id"], body, preview)
        assert response.status_code == 500, response.text
        assert owner._queue.empty(), "No notification is an acceptance substitute"
        async with session_factory() as session:
            assert (
                await session.execute(select(func.count()).select_from(ConversationDelivery))
            ).scalar_one() == 0
    finally:
        hub.unregister(owner)


@pytest.mark.parametrize("reuse", [False, True])
async def test_local_folder_creation_registers_its_device_even_on_reuse(
    client, session_factory, reuse
):
    from agentcore.db.models import WorkspaceRootDevice

    user_id = await register_and_login(client, "delivery-folder-" + uuid.uuid4().hex[:8])
    body = {
        "name": "local target",
        "mode": "local",
        "local_root_id": "folder-owned-root",
        "local_subpath": "project",
    }
    if reuse:
        original = await client.post("/v1/folders", json=body)
        assert original.status_code == 201, original.text
    created = await client.post(
        "/v1/folders", json=body, headers={"X-Client-Device": "folder-device"}
    )
    assert created.status_code == (200 if reuse else 201), created.text
    async with session_factory() as session:
        row = await session.get(WorkspaceRootDevice, (user_id, "folder-owned-root"))
        assert row is not None, "Normal folder registration must persist the offline owner"
        assert row.device_id == "folder-device"


async def test_local_preview_hash_binds_owner_and_subpath(client, session_factory):
    from agentcore.db.models import Folder, WorkspaceRootDevice

    user_id, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    assert preview.get("target_device_id") == "delivery-device-a"
    assert preview.get("local_subpath") == "project"
    async with session_factory() as session:
        owner = await session.get(WorkspaceRootDevice, (user_id, "delivery-owned-root"))
        owner.device_id = "changed-owner"
        await session.commit()
    _, refused = await _accept(client, main["id"], body, preview)
    assert refused.status_code == 409, refused.text
    _, second = await _preview(client, main["id"], peer["id"], [mids[0]])
    async with session_factory() as session:
        target = await session.get(Conversation, peer["id"])
        folder = await session.get(Folder, target.folder_id)
        folder.local_subpath = "moved-target"
        await session.commit()
    _, refused = await _accept(client, main["id"], body, second)
    assert refused.status_code == 409, refused.text


async def test_delivery_targets_are_same_workspace_main_conversations(client, session_factory):
    _, main, peer, _ = await _fixture(client, session_factory)
    side = (
        await client.post(
            "/v1/conversations",
            json={"title": "旁聊", "side_chat_owner_id": main["id"]},
        )
    ).json()
    other = await client.post("/v1/folders", json={"name": "别的工作区", "mode": "cloud"})
    assert other.status_code == 201, other.text
    foreign = (
        await client.post(
            "/v1/conversations",
            json={"title": "别处", "folder_id": other.json()["id"]},
        )
    ).json()
    bare = (await client.post("/v1/conversations", json={"title": "裸聊"})).json()

    response = await client.get(f"/v1/conversations/{main['id']}/delivery-targets")
    assert response.status_code == 200, response.text
    assert [row["id"] for row in response.json()] == [peer["id"]], (
        "Only other main conversations of the same workspace are send targets"
    )
    response = await client.get(f"/v1/conversations/{side['id']}/delivery-targets")
    assert response.status_code == 200, response.text
    assert [row["id"] for row in response.json()] == [peer["id"]], (
        "A side chat never offers its owner: that channel is automatic"
    )
    response = await client.get(f"/v1/conversations/{bare['id']}/delivery-targets")
    assert response.status_code == 200 and response.json() == [], (
        "A bare chat has no workspace → manual copy only"
    )
    assert foreign["id"] not in [row["id"] for row in response.json()]


async def test_explicit_send_rejects_self_side_chat_owner_and_cross_workspace(
    client, session_factory
):
    _, main, peer, mids = await _fixture(client, session_factory)
    side = (
        await client.post(
            "/v1/conversations",
            json={"title": "旁聊", "side_chat_owner_id": main["id"]},
        )
    ).json()
    other = await client.post("/v1/folders", json={"name": "别的工作区", "mode": "cloud"})
    foreign = (
        await client.post(
            "/v1/conversations",
            json={"title": "别处", "folder_id": other.json()["id"]},
        )
    ).json()
    bare = (await client.post("/v1/conversations", json={"title": "裸聊"})).json()
    for target in (main["id"], side["id"], foreign["id"], bare["id"]):
        response = await client.post(
            f"/v1/conversations/{main['id']}/deliveries/preview",
            json={"target_conversation_id": target, "source_message_ids": [mids[0]]},
        )
        assert response.status_code == 409, (target, response.text)
    response = await client.post(
        f"/v1/conversations/{side['id']}/deliveries/preview",
        json={"target_conversation_id": main["id"], "source_message_ids": [mids[0]]},
    )
    assert response.status_code == 409, response.text
    _, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    assert preview["target_conversation_id"] == peer["id"]


async def test_one_call_send_accepts_and_queues_with_idempotent_request_id(
    client, session_factory
):
    _, main, peer, mids = await _fixture(client, session_factory)
    request_id = str(uuid.uuid4())
    body = {
        "request_id": request_id,
        "target_conversation_id": peer["id"],
        "source_message_ids": [mids[0]],
    }
    response = await client.post(f"/v1/conversations/{main['id']}/deliveries/send", json=body)
    assert response.status_code == 202, response.text
    receipt = response.json()
    assert receipt["status"] == "queued"
    assert receipt["request_id"] == request_id
    assert receipt["target_conversation_id"] == peer["id"]
    assert "主选中内容" in receipt["content"]
    repeated = await client.post(f"/v1/conversations/{main['id']}/deliveries/send", json=body)
    assert repeated.status_code == 202, repeated.text
    assert repeated.json()["message_id"] == receipt["message_id"]
    async with session_factory() as session:
        rows = (
            (
                await session.execute(
                    select(TurnQueueItem).where(TurnQueueItem.conversation_id == peer["id"])
                )
            )
            .scalars()
            .all()
        )
        assert len(rows) == 1
        assert rows[0].content == receipt["content"]
    conflict = await client.post(
        f"/v1/conversations/{main['id']}/deliveries/send",
        json={**body, "target_conversation_id": main["id"]},
    )
    assert conflict.status_code == 409, conflict.text


async def test_local_delivery_uses_persisted_owner_not_the_forwarding_device(
    client, session_factory
):
    _, main, peer, mids = await _fixture(client, session_factory, local=True)
    # Another signed-in device re-opening the same workspace must not steal the root's inbox.
    rebound = await client.post(
        "/v1/folders",
        json={
            "name": "投递工作区",
            "mode": "local",
            "local_root_id": "delivery-owned-root",
            "local_subpath": "project",
        },
        headers={"X-Client-Device": "delivery-device-b"},
    )
    assert rebound.status_code in (200, 201), rebound.text
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, accepted = await _accept(
        client, main["id"], body, preview, headers={"X-Client-Device": "delivery-device-b"}
    )
    assert accepted.status_code == 202, accepted.text
    assert accepted.json()["target_device_id"] == "delivery-device-a"
    pending = await client.get(
        "/v1/conversations/deliveries/pending", headers={"X-Client-Device": "delivery-device-a"}
    )
    assert pending.status_code == 200, pending.text
    assert [row["request_id"] for row in pending.json()] == [accepted.json()["request_id"]]


async def test_local_delivery_without_a_registered_owner_requires_confirmation(
    client, session_factory
):
    from agentcore.db.models import WorkspaceRootDevice

    user_id, main, peer, mids = await _fixture(client, session_factory, local=True)
    async with session_factory() as session:
        owner = await session.get(WorkspaceRootDevice, (user_id, "delivery-owned-root"))
        await session.delete(owner)
        await session.commit()
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, accepted = await _accept(
        client, main["id"], body, preview, headers={"X-Client-Device": "not-the-owner"}
    )
    assert accepted.status_code == 202, accepted.text
    assert accepted.json()["status"] == "needs-confirmation"
    assert accepted.json()["target_device_id"] is None
    async with session_factory() as session:
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0


async def test_local_claim_is_owned_atomic_and_not_replayed(client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, accepted = await _accept(client, main["id"], body, preview)
    assert accepted.status_code == 202, accepted.text
    receipt = accepted.json()
    url = f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}/claim"
    args = {
        "payload_hash": receipt["payload_hash"],
        "local_root_id": "delivery-owned-root",
        "local_subpath": preview.get("local_subpath", ""),
    }
    wrong = await client.post(url, json=args, headers={"X-Client-Device": "delivery-device-b"})
    assert wrong.status_code == 409, wrong.text
    first, second = await asyncio.gather(client.post(url, json=args), client.post(url, json=args))
    assert sorted([first.status_code, second.status_code]) == [200, 409]
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        assert row.status == "processing"
        assert await session.get(Message, row.user_message_id) is None
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0


@pytest.mark.parametrize("changed", ["archived", "relationship", "engine", "subpath", "owner"])
async def test_local_claim_revalidates_confirmed_target(client, session_factory, changed):
    from agentcore.db.models import Folder, WorkspaceRootDevice

    user_id, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, accepted = await _accept(client, main["id"], body, preview)
    assert accepted.status_code == 202, accepted.text
    if changed == "archived":
        archived = await client.patch(f"/v1/conversations/{peer['id']}", json={"archived": True})
        assert archived.status_code == 200, archived.text
    else:
        async with session_factory() as session:
            target = await session.get(Conversation, peer["id"])
            folder = await session.get(Folder, target.folder_id)
            if changed == "relationship":
                target.folder_id = None
            elif changed == "engine":
                folder.local_root_id = None
            elif changed == "subpath":
                folder.local_subpath = "changed-path"
            else:
                owner = await session.get(WorkspaceRootDevice, (user_id, "delivery-owned-root"))
                owner.device_id = "changed-device"
            await session.commit()
    receipt = accepted.json()
    claimed = await client.post(
        f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}/claim",
        json={
            "payload_hash": receipt["payload_hash"],
            "local_root_id": "delivery-owned-root",
            "local_subpath": preview.get("local_subpath", ""),
        },
    )
    assert claimed.status_code == 409, claimed.text
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        assert row.status == "needs-confirmation"
        assert await session.get(Message, row.user_message_id) is None
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0


@pytest.mark.parametrize("damage", [None, "root", "message", "content", "engine"])
async def test_local_receipt_reconciles_its_existing_normal_fifo_not_elapsed_time(
    client,
    session_factory,
    damage,
):
    from agentcore.runtime.turn.durable import PostgresTurnQueueStore
    from agentcore.runtime.turn.queue import QueuedTurn

    user, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    receipt = response.json()
    response = await client.post(
        f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}/claim",
        json={
            "payload_hash": receipt["payload_hash"],
            "local_root_id": receipt["local_root_id"],
            "local_subpath": receipt["local_subpath"],
        },
    )
    assert response.status_code == 200, response.text
    queue_id = "normal-sidecar:" + str(uuid.uuid4())
    await PostgresTurnQueueStore(
        engine="cloud" if damage == "engine" else "sidecar",
        user_id=user,
        local_root_id="other-root" if damage == "root" else receipt["local_root_id"],
    ).upsert(
        peer["id"],
        QueuedTurn(
            queue_id=queue_id,
            user_id=user,
            content="different" if damage == "content" else receipt["content"],
            user_message_id=receipt["user_message_id"],
            message_id=str(uuid.uuid4()) if damage == "message" else receipt["message_id"],
            trace_id=receipt["trace_id"],
        ),
        1,
    )
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        row.updated_at = datetime.now(UTC) - timedelta(minutes=10)
        await session.commit()
    response = await client.get(
        f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}"
    )
    assert response.status_code == 200, response.text
    assert response.json()["status"] == ("needs-confirmation" if damage else "queued")
    async with session_factory() as session:
        assert await session.get(TurnQueueItem, queue_id) is not None, (
            "Receipt reads never dequeue work"
        )


async def test_local_queued_receipt_projects_a_fresh_normal_lease_without_replay(
    client, session_factory
):
    user, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    receipt = response.json()
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        row.status = "queued"
        row.updated_at = datetime.now(UTC) - timedelta(minutes=10)
        session.add(
            TurnLeaseRow(
                message_id=row.message_id,
                conversation_id=peer["id"],
                user_id=user,
                owner_id="normal-local-worker",
            )
        )
        await session.commit()
    response = await client.get(
        f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}"
    )
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "processing"
    async with session_factory() as session:
        assert await session.get(Message, receipt["message_id"]) is None
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0


async def test_local_queued_receipt_without_fifo_or_lease_requires_confirmation(
    client, session_factory
):
    _, main, peer, mids = await _fixture(client, session_factory, local=True)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    receipt = response.json()
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        row.status = "queued"
        row.updated_at = datetime.now(UTC) - timedelta(minutes=10)
        await session.commit()
    response = await client.get(
        f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}"
    )
    assert response.json()["status"] == "needs-confirmation"
    assert response.json()["message_id"] == receipt["message_id"]


async def test_failed_queue_write_rolls_back_acceptance_and_memory(
    client, session_factory, monkeypatch
):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    original = TurnQueueRepository.upsert

    async def fail_after_insert(self, **kwargs):
        await original(self, **kwargs)
        await self._session.flush()
        raise RuntimeError("fixture: transaction interrupted before acceptance")

    monkeypatch.setattr(TurnQueueRepository, "upsert", fail_after_insert)
    _, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 500
    async with session_factory() as session:
        assert (
            await session.execute(select(func.count()).select_from(ConversationDelivery))
        ).scalar_one() == 0
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0
    assert turn_queue.depth(peer["id"]) == 0


async def test_cloud_claim_atomically_enters_processing_once(client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    receipt = response.json()
    async with session_factory() as session:
        record = await session.get(TurnQueueItem, "delivery:" + receipt["request_id"])
        item = queued_turn_from_record(record)
    claimed = await asyncio.gather(claim_durable_start(item), claim_durable_start(item))
    assert sorted(claimed) == [False, True], "Only one drain may cross the durable claim boundary"
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        assert row.status == "processing"
        assert await session.get(TurnQueueItem, item.queue_id) is None
        assert row.message_id == item.message_id
        assert row.user_message_id == item.user_message_id
        assert row.trace_id == item.trace_id


@pytest.mark.parametrize("outcome", ["complete", "failed", "journal", "uncertain", "live"])
async def test_receipt_reconciles_stable_turn_without_replay(client, session_factory, outcome):
    user, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    payload, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    receipt = response.json()
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        row.status = "processing"
        row.updated_at = datetime.now(UTC) - timedelta(minutes=10)
        record = await session.get(TurnQueueItem, "delivery:" + row.request_id)
        await session.delete(record)
        if outcome in {"complete", "failed"}:
            session.add(
                Message(
                    id=row.message_id,
                    conversation_id=peer["id"],
                    role="assistant",
                    content="durable result",
                    trace_id=row.trace_id,
                    usage={"status": outcome},
                )
            )
        elif outcome == "journal":
            session.add(
                TurnJournalRow(
                    turn_id=row.message_id,
                    conversation_id=peer["id"],
                    seq=1,
                    kind="turn_end",
                    payload={"finish_reason": "stop"},
                    trace_id=row.trace_id,
                )
            )
        elif outcome == "live":
            session.add(
                TurnLeaseRow(
                    message_id=row.message_id,
                    conversation_id=peer["id"],
                    user_id=user,
                    owner_id="isolated-active-worker",
                )
            )
        await session.commit()
    result = await client.get(f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}")
    assert result.status_code == 200, result.text
    assert (
        result.json()["status"]
        == {
            "complete": "completed",
            "failed": "failed",
            "journal": "completed",
            "uncertain": "needs-confirmation",
            "live": "processing",
        }[outcome]
    )
    repeated = await client.post(f"/v1/conversations/{main['id']}/deliveries", json=payload)
    assert repeated.status_code == 202, repeated.text
    assert repeated.json()["message_id"] == receipt["message_id"]
    async with session_factory() as session:
        assert (
            await session.execute(select(func.count()).select_from(TurnQueueItem))
        ).scalar_one() == 0


async def test_normal_cloud_driver_persists_the_accepted_message_and_trace_ids(
    client, session_factory, monkeypatch, tmp_path
):
    import importlib
    import inspect

    from agentcore.config import settings
    from agentcore.conversation import turn_runner, turns

    # These modules imported the factory before the request-scoped DB override.
    # Keep the normal driver/persistence real, but inside this test's PG schema.
    for name in (
        "conversation.turns",
        "conversation.common",
        "conversation.compaction",
        "conversation.chat_context",
        "conversation.store.cloud",
    ):
        module = importlib.import_module(turns.__package__.split(".", 1)[0] + "." + name)
        monkeypatch.setattr(module, "async_session_factory", session_factory)
    cloud_store = importlib.import_module(turns.__package__ + ".store.cloud")
    monkeypatch.setattr(cloud_store, "telemetry_session_factory", session_factory)
    # Keep paths under Windows MAX_PATH without using a shared/non-worktree dir.
    data_dir = Path(__file__).resolve().parents[4] / "tmp" / ("dv-" + uuid.uuid4().hex[:8])
    assert not data_dir.exists()
    monkeypatch.setattr(settings, "data_dir", str(data_dir))
    from agentcore.runtime.events import FinishReason
    from agentcore.runtime.turn.durable import set_drain_credential_resolver
    from agentcore.runtime.turn.queue import _start_queued_turn
    from agentcore.runtime.turn.runs import turn_runs

    assert "message_id" in inspect.signature(turns.stream_chat).parameters
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    receipt = response.json()
    async with session_factory() as session:
        record = await session.get(TurnQueueItem, "delivery:" + receipt["request_id"])
        item = queued_turn_from_record(record)
    assert await claim_durable_start(item) is True

    async def fixture_credentials(*_args):
        return None, None

    async def model_boundary(**kwargs):
        return {
            "finish_reason": FinishReason.END_TURN,
            "content": "isolated pipeline result",
            "cost_runs": [],
            "message_id": kwargs["message_id"],
        }

    # The last model/pipeline boundary is synthetic. Persistence, queue driver,
    # target configuration, user-message creation and assistant row are real.
    set_drain_credential_resolver(fixture_credentials)
    monkeypatch.setattr(turn_runner, "run_chat_pipeline", model_boundary)
    await _start_queued_turn(peer["id"], item)
    running = turn_runs.get(peer["id"])
    assert running is not None
    await running.task
    async with session_factory() as session:
        user_message = await session.get(Message, receipt["user_message_id"])
        assistant = await session.get(Message, receipt["message_id"])
        assert user_message is not None and user_message.role == "user"
        assert (
            user_message.conversation_id == peer["id"]
            and user_message.content == receipt["content"]
        )
        assert assistant is not None and assistant.role == "assistant"
        assert assistant.conversation_id == peer["id"]
        assert assistant.content == "isolated pipeline result"
        assert assistant.trace_id == receipt["trace_id"]


async def test_withdrawn_delivery_is_persistently_cancelled_not_replayed(
    client, session_factory, monkeypatch
):
    from agentcore.conversation import midflight_persist

    monkeypatch.setattr(midflight_persist, "async_session_factory", session_factory)
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    payload, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    request_id = response.json()["request_id"]
    cancelled = await client.post(
        f"/v1/conversations/{peer['id']}/queued-turns/delivery:{request_id}/cancel"
    )
    assert cancelled.status_code == 200, cancelled.text
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, request_id)
        assert row.status == "failed"
        assert await session.get(TurnQueueItem, "delivery:" + request_id) is None
    repeated = await client.post(f"/v1/conversations/{main['id']}/deliveries", json=payload)
    assert repeated.status_code == 202 and repeated.json()["status"] == "failed"
    assert turn_queue.depth(peer["id"]) == 0


async def test_accepted_snapshot_cannot_be_edited_without_new_confirmation(client, session_factory):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    queue_id = "delivery:" + response.json()["request_id"]
    edited = await client.post(
        f"/v1/conversations/{peer['id']}/queued-turns/{queue_id}/edit",
        json={"content": "未经重新确认的新正文"},
    )
    assert edited.status_code == 409, edited.text
    assert turn_queue.find_pending(peer["id"], queue_id).content == preview["content"]


@pytest.mark.parametrize(
    "field,value",
    [
        ("attachments", [{"id": "forged-attachment"}]),
        ("agent_mentions", [{"agent_id": "forged-mention"}]),
        ("requires_tools", True),
    ],
)
async def test_delivery_claim_rejects_unconfirmed_queue_overrides(
    client, session_factory, field, value
):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    receipt = response.json()
    async with session_factory() as session:
        item = queued_turn_from_record(
            await session.get(TurnQueueItem, "delivery:" + receipt["request_id"])
        )
    setattr(item, field, value)
    assert await claim_durable_start(item) is False
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        assert row.status == "queued", (
            "Reject a damaged projection without destroying the accepted snapshot"
        )
        assert await session.get(TurnQueueItem, item.queue_id) is not None


@pytest.mark.parametrize("change", ["archived", "unrelated", "local", "side_chat"])
async def test_cloud_claim_revalidates_the_live_target_before_execution(
    client, session_factory, change
):
    from agentcore.db.models import Folder

    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    receipt = response.json()
    async with session_factory() as session:
        item = queued_turn_from_record(
            await session.get(TurnQueueItem, "delivery:" + receipt["request_id"])
        )
        target = await session.get(Conversation, peer["id"])
        if change == "archived":
            target.archived_by_folder_delete = True
        elif change == "unrelated":
            target.folder_id = None
        elif change == "side_chat":
            target.side_chat_owner_id = main["id"]
        else:
            folder = await session.get(Folder, target.folder_id)
            folder.local_root_id = "now-local-not-cloud"
        await session.commit()
    assert await claim_durable_start(item) is False, (
        "Accepted input cannot outlive target admission"
    )
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        assert row.status == "needs-confirmation"
        assert await session.get(TurnQueueItem, item.queue_id) is None
        assert await session.get(Message, row.user_message_id) is None


@pytest.mark.parametrize(
    "finish,usage,expected",
    [
        ("paused", {"status": "running", "paused": True}, "processing"),
        ("interrupted", None, "failed"),
        ("error", {"status": "complete", "error": {"code": "FIXTURE"}}, "failed"),
        ("unknown_future_kind", None, "needs-confirmation"),
    ],
)
async def test_receipt_terminal_kind_does_not_misreport_pause_or_failure_as_success(
    client,
    session_factory,
    finish,
    usage,
    expected,
):
    _, main, peer, mids = await _fixture(client, session_factory)
    body, preview = await _preview(client, main["id"], peer["id"], [mids[0]])
    _, response = await _accept(client, main["id"], body, preview)
    assert response.status_code == 202, response.text
    receipt = response.json()
    async with session_factory() as session:
        row = await session.get(ConversationDelivery, receipt["request_id"])
        row.status = "processing"
        row.updated_at = datetime.now(UTC) - timedelta(minutes=10)
        await session.delete(await session.get(TurnQueueItem, "delivery:" + row.request_id))
        session.add(
            TurnJournalRow(
                turn_id=row.message_id,
                conversation_id=peer["id"],
                seq=1,
                kind="turn_end",
                trace_id=row.trace_id,
                payload={"finish_reason": finish},
            )
        )
        if usage is not None:
            session.add(
                Message(
                    id=row.message_id,
                    conversation_id=peer["id"],
                    role="assistant",
                    content="durable partial",
                    trace_id=row.trace_id,
                    usage=usage,
                )
            )
        await session.commit()
    result = await client.get(f"/v1/conversations/{main['id']}/deliveries/{receipt['request_id']}")
    assert result.status_code == 200, result.text
    assert result.json()["status"] == expected


async def test_delivery_migration_upgrades_existing_database_without_touching_conversations(
    client, session_factory
):
    _, main, peer, _ = await _fixture(client, session_factory)
    path = (
        Path(__file__).parents[2]
        / "agentcore/db/migrations/versions"
        / "f9d3e5b7a1c2_conversation_deliveries.py"
    )
    assert path.is_file(), "Existing databases require the durable acceptance table upgrade"
    spec = importlib.util.spec_from_file_location("delivery_migration", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.down_revision == "e8c2d4a6f9b1"

    def upgrade(connection):
        with Operations.context(MigrationContext.configure(connection)):
            module.upgrade()
        schema = inspect(connection)
        assert "workspace_root_devices" in schema.get_table_names()
        assert "local_subpath" in {
            col["name"] for col in schema.get_columns("conversation_deliveries")
        }

    async with session_factory() as session:
        await session.execute(text("DROP TABLE conversation_deliveries"))
        await session.execute(text("DROP TABLE workspace_root_devices"))
        await (await session.connection()).run_sync(upgrade)
        await session.commit()
        assert await session.get(Conversation, main["id"]) is not None
        assert await session.get(Conversation, peer["id"]) is not None
        assert (
            await session.execute(select(func.count()).select_from(ConversationDelivery))
        ).scalar_one() == 0
