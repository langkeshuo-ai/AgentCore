"""Persistent side chats use real Conversation rows, not draft or cloned turns."""

import importlib.util
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import func, select, text

import agentcore.db.base as db_base
from agentcore.db.models import Conversation, FolderMember, Message, TurnJournalRow, TurnQueueItem
from tests.integration.conftest import register_and_login


@pytest.fixture(autouse=True)
def _scope_background_sessions(monkeypatch, session_factory):
    monkeypatch.setattr(db_base, "async_session_factory", session_factory)


async def _create(client, **body):
    response = await client.post("/v1/conversations", json=body)
    assert response.status_code == 201, response.text
    return response.json()


async def _count(session_factory, model):
    async with session_factory() as session:
        return (await session.execute(select(func.count()).select_from(model))).scalar_one()


async def test_blank_side_chats_have_separate_durable_ids_without_execution(client, session_factory):
    await register_and_login(client, "side-empty")
    first = await _create(client, title="主一")
    second = await _create(client, title="主二")
    before = {model: await _count(session_factory, model)
              for model in (Message, TurnJournalRow, TurnQueueItem)}
    sides = [await _create(client, title="旁聊", side_chat_owner_id=owner["id"],
                           client_request_id=f"side-{i}")
             for i, owner in enumerate((first, first, second))]
    assert len({row["id"] for row in sides}) == 3
    for row, owner in zip(sides, (first, first, second), strict=True):
        assert row["side_chat_owner_id"] == owner["id"]
        assert row["parent_conversation_id"] is None
        assert row.get("side_chat_saved") is False
        assert row["message_count"] == 0
    for model, count in before.items():
        assert await _count(session_factory, model) == count
    async with session_factory() as session:
        for row in sides:
            saved = await session.get(Conversation, row["id"])
            assert saved.side_chat_owner_id == row["side_chat_owner_id"]
            assert saved.side_chat_saved is False


async def test_save_to_sidebar_twice_keeps_identity_config_and_history(client, session_factory):
    await register_and_login(client, "side-save")
    owner = await _create(client, title="主")
    side = await _create(client, title="独立", side_chat_owner_id=owner["id"],
                         delegate_mode=True)
    before = {model: await _count(session_factory, model)
              for model in (Conversation, Message, TurnJournalRow, TurnQueueItem)}
    for _ in range(2):
        response = await client.post(f'/v1/conversations/{side["id"]}/save-to-sidebar')
        assert response.status_code == 200, response.text
        assert response.json()["id"] == side["id"]
        assert response.json()["side_chat_saved"] is True
        assert response.json()["side_chat_owner_id"] == owner["id"]
        assert response.json()["parent_conversation_id"] is None
        assert response.json()["delegate_mode"] is True
    for model, count in before.items():
        assert await _count(session_factory, model) == count
    async with session_factory() as session:
        persisted = await session.get(Conversation, side["id"])
        assert persisted.side_chat_saved is True
    grouped = await client.get("/v1/conversations/grouped")
    assert grouped.status_code == 200, grouped.text
    rows = grouped.json()["ungrouped"]
    assert [row["id"] for row in rows].count(side["id"]) == 1
    assert next(row for row in rows if row["id"] == side["id"])["side_chat_saved"] is True


async def test_side_configuration_is_own_persisted_configuration(client):
    await register_and_login(client, "side-config")
    owner = await _create(client, title="主", delegate_mode=False)
    first = await _create(client, side_chat_owner_id=owner["id"])
    second = await _create(client, side_chat_owner_id=owner["id"])
    changed = await client.patch(f'/v1/conversations/{first["id"]}', json={
        "delegate_mode": True, "title": "只改旁一",
    })
    assert changed.status_code == 200, changed.text
    for row, enabled in ((owner, False), (first, True), (second, False)):
        current = await client.get(f'/v1/conversations/{row["id"]}')
        assert current.status_code == 200, current.text
        assert current.json()["delegate_mode"] is enabled
    assert changed.json()["side_chat_saved"] is False


async def test_save_foreign_side_is_not_granted_by_accepted_editor_visibility(
    client, new_client, session_factory,
):
    await register_and_login(client, "side-private-owner")
    folder = await client.post("/v1/folders", json={
        "name": "共享项目", "mode": "local", "local_root_id": "side-fixture",
    })
    assert folder.status_code == 201, folder.text
    owner = await _create(client, folder_id=folder.json()["id"])
    side = await _create(client, side_chat_owner_id=owner["id"])
    async with new_client() as other:
        editor_id = await register_and_login(other, "side-private-editor")
        async with session_factory() as session:
            session.add(FolderMember(folder_id=folder.json()["id"], user_id=editor_id,
                                     role="editor", state="accepted"))
            await session.commit()
        visible = await other.get(f'/v1/conversations/{side["id"]}')
        assert visible.status_code == 200, visible.text
        denied = await other.post(f'/v1/conversations/{side["id"]}/save-to-sidebar')
        assert denied.status_code == 404, denied.text
    current = await client.get(f'/v1/conversations/{side["id"]}')
    assert current.json().get("side_chat_saved") is False


async def test_save_ordinary_conversation_is_not_a_side_chat_alias(client):
    await register_and_login(client, "side-ordinary")
    ordinary = await _create(client)
    result = await client.post(f'/v1/conversations/{ordinary["id"]}/save-to-sidebar')
    assert result.status_code == 409, result.text


async def test_deleting_owner_keeps_side_history_and_recovers_sidebar_visibility(
    client, session_factory,
):
    await register_and_login(client, "side-owner-delete")
    owner = await _create(client)
    side = await _create(client, side_chat_owner_id=owner["id"])
    async with session_factory() as session:
        session.add(Message(conversation_id=side["id"], role="user", content="保留旁聊历史"))
        await session.commit()
    removed = await client.delete(f'/v1/conversations/{owner["id"]}')
    assert removed.status_code == 200, removed.text
    current = await client.get(f'/v1/conversations/{side["id"]}')
    assert current.status_code == 200, current.text
    assert current.json().get("side_chat_saved") is True
    assert current.json()["side_chat_owner_id"] == owner["id"]
    # Detail summaries do not count messages; grouped is the counted projection.
    grouped = await client.get("/v1/conversations/grouped")
    assert grouped.status_code == 200, grouped.text
    restored_row = next(row for row in grouped.json()["ungrouped"] if row["id"] == side["id"])
    assert restored_row["message_count"] == 1
    async with session_factory() as session:
        assert (await session.execute(select(Message.content).where(
            Message.conversation_id == side["id"],
        ))).scalar_one() == "保留旁聊历史"


async def test_saved_visibility_migration_preserves_existing_conversations(client, session_factory):
    await register_and_login(client, "side-migration")
    legacy = await _create(client, title="原记录")
    path = (Path(__file__).parents[2] / "agentcore/db/migrations/versions"
            / "e8c2d4a6f9b1_side_chat_saved.py")
    assert path.is_file(), "Saved visibility needs an upgrade for existing databases"
    spec = importlib.util.spec_from_file_location("side_saved_migration", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.down_revision == "d7b1c9e3f2a4"

    def upgrade(connection):
        with Operations.context(MigrationContext.configure(connection)):
            module.upgrade()

    async with session_factory() as session:
        await session.execute(text("ALTER TABLE conversations DROP COLUMN side_chat_saved"))
        await (await session.connection()).run_sync(upgrade)
        await session.commit()
        persisted = await session.get(Conversation, legacy["id"])
        assert persisted.title == "原记录"
        assert persisted.side_chat_saved is False
