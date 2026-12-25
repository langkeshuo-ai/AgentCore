"""Real PostgreSQL coverage for moving a started conversation between folders.

The move is a PATCH of the conversation's own ``folder_id`` (explicit null =
back to 快速对话). It changes only membership: messages, title and the rest of
the row stay untouched, and workspace files are never relocated.
"""

import httpx
from sqlalchemy import update

from agentcore.db.models import Conversation
from agentcore.db.repositories import MessageRepository
from tests.integration.conftest import register_and_login


async def _create(client: httpx.AsyncClient, **body) -> dict:
    response = await client.post("/v1/conversations", json=body)
    assert response.status_code == 201, response.text
    return response.json()


async def _folder(client: httpx.AsyncClient, name: str) -> str:
    response = await client.post(
        "/v1/folders", json={"name": name, "mode": "cloud"}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _move(client: httpx.AsyncClient, conversation_id: str, folder_id):
    return await client.patch(
        f"/v1/conversations/{conversation_id}", json={"folder_id": folder_id}
    )


async def _grouped(client: httpx.AsyncClient) -> dict:
    response = await client.get("/v1/conversations/grouped")
    assert response.status_code == 200, response.text
    return response.json()


async def _seed_turns(session_factory, conversation_id: str) -> None:
    async with session_factory() as session:
        messages = MessageRepository(session)
        await messages.create(
            conversation_id=conversation_id, role="user", content="开始做事"
        )
        await messages.create(
            conversation_id=conversation_id, role="assistant", content="已经完成"
        )


async def _invite_and_accept(
    owner_client: httpx.AsyncClient,
    member_client: httpx.AsyncClient,
    folder_id: str,
    member_id: str,
    role: str,
) -> None:
    response = await owner_client.post(
        f"/v1/folders/{folder_id}/invites",
        json={"user_id": member_id, "role": role},
    )
    assert response.status_code == 201, response.text
    response = await member_client.post(
        f"/v1/folders/{folder_id}/invites/accept"
    )
    assert response.status_code == 200, response.text


async def test_started_bare_conversation_moves_into_folder_and_messages_survive(
    client, session_factory
):
    await register_and_login(client, "move-started")
    folder_id = await _folder(client, "目标文件夹")
    conv = await _create(client, title="已经开始的对话")
    await _seed_turns(session_factory, conv["id"])

    response = await _move(client, conv["id"], folder_id)
    assert response.status_code == 200, response.text
    assert response.json()["folder_id"] == folder_id
    assert response.json()["title"] == "已经开始的对话"

    grouped = await _grouped(client)
    [group] = [g for g in grouped["folders"] if g["id"] == folder_id]
    assert [c["id"] for c in group["conversations"]] == [conv["id"]]
    assert group["conversations"][0]["message_count"] == 2
    assert conv["id"] not in [c["id"] for c in grouped["ungrouped"]]

    # Other PATCH fields still leave the project alone when folder_id is omitted.
    renamed = await client.patch(
        f"/v1/conversations/{conv['id']}", json={"title": "仍在项目里"}
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["title"] == "仍在项目里"
    assert renamed.json()["folder_id"] == folder_id


async def test_conversation_can_change_folder_and_return_to_quick_chat(client):
    await register_and_login(client, "move-switch")
    first = await _folder(client, "项目一")
    second = await _folder(client, "项目二")
    conv = await _create(client, title="要换项目的对话")

    assert (await _move(client, conv["id"], first)).status_code == 200
    moved = await _move(client, conv["id"], second)
    assert moved.status_code == 200, moved.text
    assert moved.json()["folder_id"] == second

    grouped = await _grouped(client)
    by_id = {g["id"]: [c["id"] for c in g["conversations"]] for g in grouped["folders"]}
    assert by_id[first] == []
    assert by_id[second] == [conv["id"]]

    detached = await _move(client, conv["id"], None)
    assert detached.status_code == 200, detached.text
    assert detached.json()["folder_id"] is None
    grouped = await _grouped(client)
    assert [c["id"] for c in grouped["ungrouped"]] == [conv["id"]]

    # Same-folder PATCH is an idempotent no-op for an owned chat.
    assert (await _move(client, conv["id"], first)).status_code == 200
    again = await _move(client, conv["id"], first)
    assert again.status_code == 200, again.text
    assert again.json()["folder_id"] == first


async def test_invalid_target_returns_404_or_422_before_any_other_field_changes(
    client, session_factory
):
    await register_and_login(client, "move-invalid")
    conv = await _create(client, title="原标题")

    missing = "00000000-0000-0000-0000-000000000000"
    response = await client.patch(
        f"/v1/conversations/{conv['id']}",
        json={"title": "不应落库", "folder_id": missing},
    )
    assert response.status_code == 404, response.text
    response = await _move(client, conv["id"], "not-a-uuid")
    assert response.status_code == 422, response.text

    current = await client.get(f"/v1/conversations/{conv['id']}")
    assert current.json()["title"] == "原标题"
    assert current.json()["folder_id"] is None

    deleted = await client.post("/v1/folders", json={"name": "将被删除", "mode": "cloud"})
    deleted_id = deleted.json()["id"]
    removed = await client.delete(f"/v1/folders/{deleted_id}")
    assert removed.status_code == 200, removed.text
    response = await _move(client, conv["id"], deleted_id)
    assert response.status_code == 404, response.text
    current = await client.get(f"/v1/conversations/{conv['id']}")
    assert current.json()["folder_id"] is None


async def test_shared_folder_move_respects_desk_role_and_conversation_creator(
    client, new_client
):
    await register_and_login(client, "move-desk-owner")
    shared_id = await _folder(client, "共享项目")
    private_id = await _folder(client, "仅所有者的项目")
    owned_in_shared = await _create(
        client, title="创建者在共享桌里的对话", folder_id=shared_id
    )

    async with new_client() as editor:
        editor_id = await register_and_login(editor, "move-desk-editor")
        await _invite_and_accept(client, editor, shared_id, editor_id, "editor")
        editor_bare = await _create(editor, title="编辑自己的空白对话")

        # An editor may move their own chat into a folder they can write.
        accepted = await _move(editor, editor_bare["id"], shared_id)
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["folder_id"] == shared_id

        # …but cannot take over another creator's conversation.
        rejected = await _move(editor, owned_in_shared["id"], None)
        assert rejected.status_code == 403, rejected.text
        still_there = await client.get(f"/v1/conversations/{owned_in_shared['id']}")
        assert still_there.json()["folder_id"] == shared_id

        # …and cannot file it into a desk they are not a member of.
        hidden = await _move(editor, editor_bare["id"], private_id)
        assert hidden.status_code == 404, hidden.text
        unchanged = await editor.get(f"/v1/conversations/{editor_bare['id']}")
        assert unchanged.json()["folder_id"] == shared_id

        # The desk owner sees an editor's thread, but still may not move it.
        owner_rejected = await _move(client, editor_bare["id"], private_id)
        assert owner_rejected.status_code == 403, owner_rejected.text
        still_there = await editor.get(f"/v1/conversations/{editor_bare['id']}")
        assert still_there.json()["folder_id"] == shared_id

    async with new_client() as viewer:
        viewer_id = await register_and_login(viewer, "move-desk-viewer")
        await _invite_and_accept(client, viewer, shared_id, viewer_id, "viewer")
        viewer_bare = await _create(viewer, title="只读成员自己的空白对话")
        forbidden = await _move(viewer, viewer_bare["id"], shared_id)
        assert forbidden.status_code == 403, forbidden.text
        unchanged = await viewer.get(f"/v1/conversations/{viewer_bare['id']}")
        assert unchanged.json()["folder_id"] is None


async def test_conversation_with_parent_child_or_side_chat_cannot_be_moved(client):
    await register_and_login(client, "move-relations")
    folder_id = await _folder(client, "目标项目")
    bare = await _create(client, title="独立待移动")
    parent = await _create(client, title="父会话")
    child = await _create(client, title="子会话", parent_conversation_id=parent["id"])
    owner = await _create(client, title="旁聊宿主")
    side = await _create(client, title="旁聊", side_chat_owner_id=owner["id"])

    for blocked in (parent, child, owner, side):
        response = await _move(client, blocked["id"], folder_id)
        assert response.status_code == 409, (blocked["title"], response.text)
        current = await client.get(f"/v1/conversations/{blocked['id']}")
        assert current.json()["folder_id"] is None

    # An unrelated (not yet attached) chat still moves fine.
    ok = await _move(client, bare["id"], folder_id)
    assert ok.status_code == 200, ok.text
    assert ok.json()["folder_id"] == folder_id


async def test_archived_by_folder_delete_and_non_chat_rows_are_rejected(
    client, session_factory
):
    await register_and_login(client, "move-guarded-rows")
    folder_id = await _folder(client, "目标项目")
    archived = await _create(client, title="随文件夹归档的对话")
    hidden = await _create(client, title="隐藏宿主")

    async with session_factory() as session:
        await session.execute(
            update(Conversation)
            .where(Conversation.id == archived["id"])
            .values(archived_by_folder_delete=True)
        )
        await session.execute(
            update(Conversation).where(Conversation.id == hidden["id"]).values(mode="handoff")
        )
        await session.commit()

    for row in (archived, hidden):
        response = await _move(client, row["id"], folder_id)
        assert response.status_code == 409, (row["title"], response.text)
        current = await client.get(f"/v1/conversations/{row['id']}")
        assert current.json()["folder_id"] is None
