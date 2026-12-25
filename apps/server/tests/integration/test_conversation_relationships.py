"""Real PostgreSQL coverage: independent conversation rows, not delegated runs.

Run only with an explicitly isolated TEST_DATABASE_URL. Unit/SQLite assertions
are not substitutes for these transactional and durable ownership checks.
"""
import asyncio
import importlib.util
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import func, select, text

import agentcore.db.base as db_base
from agentcore.db.models import Conversation, FolderMember, Message, TurnJournalRow, TurnQueueItem
from agentcore.db.repositories.conversations import ConversationRepository
from tests.integration.conftest import register_and_login


@pytest.fixture(autouse=True)
def _scope_background_sessions(monkeypatch, session_factory):
    # Deletion also clears durable external grants through a short-lived session.
    # Exercise that real SQL against this test's schema, not an empty public schema.
    monkeypatch.setattr(db_base, "async_session_factory", session_factory)


async def _create(client, **body):
    response = await client.post("/v1/conversations", json=body)
    assert response.status_code == 201, response.text
    return response.json()


async def _count(session_factory, model):
    async with session_factory() as session:
        return (await session.execute(select(func.count()).select_from(model))).scalar_one()


async def test_child_is_an_empty_durable_conversation_and_not_an_execution(client, session_factory):
    await register_and_login(client, "relation-empty")
    parent = await _create(client, title="主会话")
    before = {model: await _count(session_factory, model)
              for model in (Message, TurnJournalRow, TurnQueueItem)}
    child = await _create(client, title="独立调研", parent_conversation_id=parent["id"])
    assert child["id"] != parent["id"]
    assert child.get("parent_conversation_id") == parent["id"]
    assert child.get("side_chat_owner_id") is None
    assert child["message_count"] == 0
    for model, count in before.items():
        assert await _count(session_factory, model) == count
    # A fresh session, not the request's identity map, must read the relation.
    async with session_factory() as session:
        persisted = await session.get(Conversation, child["id"])
        assert persisted.parent_conversation_id == parent["id"]


async def test_detach_side_chat_preserves_id_history_config_project_and_fifo(client, session_factory):
    user_id = await register_and_login(client, "relation-detach")
    folder = await client.post("/v1/folders", json={
        "name": "项目", "mode": "local", "local_root_id": "detach-root",
    })
    assert folder.status_code == 201, folder.text
    owner = await _create(client, folder_id=folder.json()["id"])
    side = await _create(client, title="旁聊", parent_conversation_id=owner["id"],
                         side_chat_owner_id=owner["id"], delegate_mode=True)
    async with session_factory() as session:
        message = Message(conversation_id=side["id"], role="user", content="保留历史")
        queued = TurnQueueItem(queue_id="detach-queued", conversation_id=side["id"],
                               user_id=user_id, position=1, content="仍待消费",
                               engine="sidecar", local_root_id="detach-root",
                               message_id="fixed-assistant", trace_id="fixed-trace")
        session.add_all([message, queued])
        await session.commit()
        message_id = message.id
    before = {model: await _count(session_factory, model)
              for model in (Conversation, Message, TurnJournalRow, TurnQueueItem)}
    for _ in range(2):
        response = await client.post(f'/v1/conversations/{side["id"]}/detach-side-chat')
        assert response.status_code == 200, response.text
        assert response.json()["id"] == side["id"]
        assert response.json()["parent_conversation_id"] is None
        assert response.json()["side_chat_owner_id"] is None
        assert response.json()["side_chat_saved"] is True
    async with session_factory() as session:
        persisted = await session.get(Conversation, side["id"])
        assert persisted.folder_id == side["folder_id"]
        assert persisted.local_container_root_id == side["local_container_root_id"]
        assert persisted.title == "旁聊"
        assert persisted.delegate_mode is True
        assert persisted.assembly_id == side["assembly_id"]
        assert persisted.deleted_at is None
        assert (await session.get(Message, message_id)).content == "保留历史"
        queued = await session.get(TurnQueueItem, "detach-queued")
        assert (queued.conversation_id, queued.engine, queued.position,
                queued.local_root_id, queued.message_id, queued.trace_id) == (
                    side["id"], "sidecar", 1, "detach-root", "fixed-assistant", "fixed-trace")
    for model, count in before.items():
        assert await _count(session_factory, model) == count
    grouped = await client.get("/v1/conversations/grouped")
    assert grouped.status_code == 200, grouped.text
    rows = grouped.json()["ungrouped"] + [
        row for folder in grouped.json()["folders"] for row in folder["conversations"]
    ]
    assert any(row["id"] == side["id"] and row["side_chat_owner_id"] is None for row in rows)


@pytest.mark.parametrize("shared_editor", [False, True])
async def test_detach_side_chat_is_owner_only(client, new_client, session_factory, shared_editor):
    await register_and_login(client, "relation-detach-owner")
    folder = await client.post("/v1/folders", json={
        "name": "共享项目", "mode": "local", "local_root_id": "detach-shared",
    })
    assert folder.status_code == 201, folder.text
    owner = await _create(client, folder_id=folder.json()["id"])
    side = await _create(client, side_chat_owner_id=owner["id"])
    async with new_client() as other:
        other_id = await register_and_login(other, "relation-detach-other")
        if shared_editor:
            async with session_factory() as session:
                session.add(FolderMember(folder_id=folder.json()["id"], user_id=other_id,
                                         role="editor", state="accepted"))
                await session.commit()
        response = await other.post(f'/v1/conversations/{side["id"]}/detach-side-chat')
    assert response.status_code == 404, response.text
    current = await client.get(f'/v1/conversations/{side["id"]}')
    assert current.json()["side_chat_owner_id"] == owner["id"]
    assert current.json()["side_chat_saved"] is False


async def test_legacy_unrelated_rows_are_never_guessed_from_activity(client):
    await register_and_login(client, "relation-legacy")
    first = await _create(client, title="一")
    second = await _create(client, title="二")
    for row in (first, second):
        assert row.get("parent_conversation_id") is None
        assert row.get("side_chat_owner_id") is None


async def test_parent_and_side_chat_owner_remain_distinct(client):
    await register_and_login(client, "relation-two-kinds")
    parent = await _create(client, title="组织父级")
    owner = await _create(client, title="旁聊归属")
    child = await _create(client, parent_conversation_id=parent["id"],
                          side_chat_owner_id=owner["id"])
    response = await client.get(f'/v1/conversations/{child["id"]}')
    assert response.status_code == 200, response.text
    assert response.json()["parent_conversation_id"] == parent["id"]
    assert response.json()["side_chat_owner_id"] == owner["id"]


async def test_cross_owner_parent_is_rejected_without_creating_a_row(client, new_client, session_factory):
    await register_and_login(client, "relation-owner-a")
    parent = await _create(client)
    before = await _count(session_factory, Conversation)
    async with new_client() as other:
        await register_and_login(other, "relation-owner-b")
        response = await other.post("/v1/conversations", json={"parent_conversation_id": parent["id"]})
    assert response.status_code == 404, response.text
    assert await _count(session_factory, Conversation) == before


async def test_missing_and_self_parent_reject_before_any_title_write(client):
    await register_and_login(client, "relation-invalid")
    child = await _create(client, title="保留")
    for target, expected in (("11111111-1111-4111-8111-111111111111", 404), (child["id"], 409)):
        response = await client.patch(f'/v1/conversations/{child["id"]}',
                                      json={"title": "不该写入", "parent_conversation_id": target})
        assert response.status_code == expected, response.text
        current = await client.get(f'/v1/conversations/{child["id"]}')
        assert current.json()["title"] == "保留"


async def test_cross_owner_side_chat_owner_is_not_a_permission_alias(client, new_client):
    await register_and_login(client, "relation-side-a")
    owner = await _create(client)
    async with new_client() as other:
        await register_and_login(other, "relation-side-b")
        response = await other.post("/v1/conversations", json={"side_chat_owner_id": owner["id"]})
    assert response.status_code == 404, response.text


async def test_child_inherits_birth_project_and_cannot_attach_across_projects(client):
    await register_and_login(client, "relation-project")
    folder_response = await client.post("/v1/folders", json={"name": "项目", "mode": "local", "local_root_id": "fixture-root", "local_subpath": "fixture-project"})
    assert folder_response.status_code == 201, folder_response.text
    folder_id = folder_response.json()["id"]
    parent = await _create(client, folder_id=folder_id)
    child = await _create(client, parent_conversation_id=parent["id"])
    assert child["folder_id"] == folder_id
    bare = await _create(client)
    response = await client.patch(f'/v1/conversations/{bare["id"]}',
                                  json={"parent_conversation_id": parent["id"]})
    assert response.status_code == 409, response.text
    unchanged = await client.get(f'/v1/conversations/{bare["id"]}')
    assert unchanged.json()["folder_id"] is None
    assert unchanged.json()["parent_conversation_id"] is None


async def test_cycle_rejection_and_explicit_detach_preserve_independent_rows(client):
    await register_and_login(client, "relation-cycle")
    parent = await _create(client)
    child = await _create(client, parent_conversation_id=parent["id"])
    response = await client.patch(f'/v1/conversations/{parent["id"]}',
                                  json={"parent_conversation_id": child["id"]})
    assert response.status_code == 409, response.text
    response = await client.patch(f'/v1/conversations/{child["id"]}',
                                  json={"parent_conversation_id": None})
    assert response.status_code == 200, response.text
    assert response.json()["parent_conversation_id"] is None


async def test_concurrent_opposite_reparents_cannot_commit_a_cycle(client):
    await register_and_login(client, "relation-race")
    first = await _create(client)
    second = await _create(client)
    responses = await asyncio.gather(
        client.patch(f'/v1/conversations/{first["id"]}', json={"parent_conversation_id": second["id"]}),
        client.patch(f'/v1/conversations/{second["id"]}', json={"parent_conversation_id": first["id"]}),
    )
    assert sorted(response.status_code for response in responses) == [200, 409]


async def test_graph_lock_waits_then_rechecks_committed_ancestors(client, session_factory):
    user_id = await register_and_login(client, "relation-lock-wait")
    first = await _create(client)
    second = await _create(client)
    async with session_factory() as holder:
        await ConversationRepository(holder).set_parent(
            first["id"], second["id"], user_id=user_id, commit=False,
        )
        holder_pid = (await holder.execute(text("SELECT pg_backend_pid()"))).scalar_one()
        waiting = asyncio.create_task(client.patch(
            f'/v1/conversations/{second["id"]}',
            json={"parent_conversation_id": first["id"]},
        ))
        observed_wait = False
        try:
            # Observe the *production* advisory lock, not a guessed sleep window.
            async with asyncio.timeout(5):
                async with session_factory() as observer:
                    while not waiting.done():
                        observed_wait = (await observer.execute(text("""
                            SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity
                                WHERE application_name = current_setting('application_name')
                                  AND wait_event_type = 'Lock' AND wait_event = 'advisory'
                                  AND :holder_pid = ANY(pg_blocking_pids(pid))
                            )
                        """), {"holder_pid": holder_pid})).scalar_one()
                        if observed_wait:
                            break
                        # Clear the observer's stats snapshot between condition polls.
                        await observer.commit()
                        await asyncio.sleep(0.01)
            assert observed_wait, "Reparent must wait on the owner's production graph lock"
        finally:
            await holder.commit()
            response = await asyncio.wait_for(waiting, timeout=5)
        assert response.status_code == 409, response.text
    current = await client.get(f'/v1/conversations/{second["id"]}')
    assert current.json()["parent_conversation_id"] is None


@pytest.mark.parametrize("field", ["parent_conversation_id", "side_chat_owner_id"])
async def test_accepted_editor_visibility_does_not_grant_relationship_ownership(
    client, new_client, session_factory, field,
):
    await register_and_login(client, "relation-desk-owner")
    folder = await client.post("/v1/folders", json={
        "name": "共享项目", "mode": "local", "local_root_id": "fixture-shared",
    })
    assert folder.status_code == 201, folder.text
    parent = await _create(client, folder_id=folder.json()["id"])
    child = await _create(client, title="保留", folder_id=folder.json()["id"])
    async with new_client() as editor:
        editor_id = await register_and_login(editor, "relation-desk-editor")
        async with session_factory() as session:
            session.add(FolderMember(folder_id=folder.json()["id"], user_id=editor_id,
                                     role="editor", state="accepted"))
            await session.commit()
        visible = await editor.get(f'/v1/conversations/{parent["id"]}')
        assert visible.status_code == 200, visible.text
        before = await _count(session_factory, Conversation)
        created = await editor.post("/v1/conversations", json={field: parent["id"]})
        assert created.status_code == 404, created.text
        assert await _count(session_factory, Conversation) == before
        if field == "parent_conversation_id":
            changed = await editor.patch(f'/v1/conversations/{child["id"]}', json={
                "title": "不该写入", field: parent["id"],
            })
            assert changed.status_code == 404, changed.text
    unchanged = await client.get(f'/v1/conversations/{child["id"]}')
    assert unchanged.json()["title"] == "保留"
    assert unchanged.json()["parent_conversation_id"] is None


async def test_explicit_null_project_and_mixed_project_relationships_conflict(client):
    await register_and_login(client, "relation-explicit-project")
    folder = await client.post("/v1/folders", json={
        "name": "项目", "mode": "local", "local_root_id": "fixture-project",
    })
    assert folder.status_code == 201, folder.text
    parent = await _create(client, folder_id=folder.json()["id"])
    bare_owner = await _create(client)
    explicit_null = await client.post("/v1/conversations", json={
        "parent_conversation_id": parent["id"], "folder_id": None,
    })
    assert explicit_null.status_code == 409, explicit_null.text
    mixed = await client.post("/v1/conversations", json={
        "parent_conversation_id": parent["id"], "side_chat_owner_id": bare_owner["id"],
    })
    assert mixed.status_code == 409, mixed.text


async def test_relationship_create_retry_retains_first_id_and_edges(client, session_factory):
    await register_and_login(client, "relation-idempotency")
    first = await _create(client)
    second = await _create(client)
    body = {"client_request_id": "relationship-create-once", "parent_conversation_id": first["id"],
            "side_chat_owner_id": second["id"]}
    child = await _create(client, **body)
    repeat = await _create(client, **{**body, "parent_conversation_id": second["id"]})
    assert repeat["id"] == child["id"]
    assert repeat["parent_conversation_id"] == first["id"]
    assert repeat["side_chat_owner_id"] == second["id"]
    assert await _count(session_factory, Conversation) == 3


async def test_parent_archive_or_soft_delete_does_not_remove_child(client):
    await register_and_login(client, "relation-orphan")
    parent = await _create(client)
    child = await _create(client, parent_conversation_id=parent["id"])
    archived = await client.patch(f'/v1/conversations/{parent["id"]}', json={"archived": True})
    assert archived.status_code == 200, archived.text
    live_child = await client.get(f'/v1/conversations/{child["id"]}')
    assert live_child.status_code == 200
    assert live_child.json()["archived"] is False
    deleted = await client.delete(f'/v1/conversations/{parent["id"]}')
    assert deleted.status_code == 200, deleted.text
    live_child = await client.get(f'/v1/conversations/{child["id"]}')
    assert live_child.status_code == 200
    assert live_child.json()["parent_conversation_id"] == parent["id"]


async def test_relationship_migration_preserves_legacy_rows_and_detaches_hard_deleted_parent(client, session_factory):
    await register_and_login(client, "relation-migration")
    legacy = await _create(client, title="历史会话")
    migration = (Path(__file__).parents[2] / "agentcore/db/migrations/versions"
                 / "d7b1c9e3f2a4_conversation_relationships.py")
    assert migration.is_file(), "Relationship migration must accompany the ORM change"
    spec = importlib.util.spec_from_file_location("relationship_migration", migration)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.down_revision == "c6a9e2f4b8d1"

    def upgrade(connection):
        with Operations.context(MigrationContext.configure(connection)):
            module.upgrade()

    async with session_factory() as session:
        # This fixture schema belongs to this test. Restore the pre-feature shape.
        await session.execute(text("ALTER TABLE conversations DROP COLUMN parent_conversation_id"))
        await session.execute(text("ALTER TABLE conversations DROP COLUMN side_chat_owner_id"))
        connection = await session.connection()
        await connection.run_sync(upgrade)
        await session.commit()
        persisted = await session.get(Conversation, legacy["id"])
        assert persisted.title == "历史会话"
        assert persisted.parent_conversation_id is None
        assert persisted.side_chat_owner_id is None
    child = await _create(client, parent_conversation_id=legacy["id"], side_chat_owner_id=legacy["id"])
    async with session_factory() as session:
        await session.execute(text("DELETE FROM conversations WHERE id = :id"), {"id": legacy["id"]})
        await session.commit()
    response = await client.get(f'/v1/conversations/{child["id"]}')
    assert response.status_code == 200, response.text
    assert response.json()["parent_conversation_id"] is None
    assert response.json()["side_chat_owner_id"] is None
