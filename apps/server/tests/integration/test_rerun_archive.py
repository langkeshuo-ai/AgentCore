"""Regression: regenerate archives its destructive tail before truncation."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from sqlalchemy import select, update

from agentcore.db.models import Conversation, Message
from agentcore.db.repositories import MessageRepository, TurnArchiveRepository
from tests.integration.conftest import register_and_login


async def test_delete_after_persists_tail_archive(session_factory):
    cid = str(uuid4())
    keep, drop = str(uuid4()), str(uuid4())
    t0 = datetime(2026, 1, 1, tzinfo=UTC)
    async with session_factory() as s:
        s.add(Conversation(id=cid, user_id=str(uuid4())))
        await s.flush()
        await MessageRepository(s).create(
            conversation_id=cid, role="user", content="keep", message_id=keep
        )
        await MessageRepository(s).create(
            conversation_id=cid,
            role="assistant",
            content="old result",
            attachments=[{"name": "artifact.txt", "path": "runs/old/artifact.txt"}],
            message_id=drop,
        )
        await s.execute(update(Message).where(Message.id == keep).values(created_at=t0))
        await s.execute(
            update(Message).where(Message.id == drop).values(created_at=t0 + timedelta(minutes=1))
        )
        await s.commit()

    async with session_factory() as s:
        assert await MessageRepository(s).delete_after(cid, after_created_at=t0) == 1

    async with session_factory() as s:
        archives = await TurnArchiveRepository(s).list_for_conversation(cid)
        assert len(archives) == 1
        assert archives[0]["messages"][0]["id"] == drop
        assert archives[0]["messages"][0]["content"] == "old result"
        assert archives[0]["messages"][0]["attachments"][0]["path"] == "runs/old/artifact.txt"


async def test_turn_archive_api_lists_details_and_copies(client, session_factory):
    await register_and_login(client, "archiveapi")
    cid = (await client.post("/v1/conversations", json={"title": "源对话"})).json()["id"]
    async with session_factory() as session:
        repo = MessageRepository(session)
        keep = await repo.create(conversation_id=cid, role="user", content="旧问题")
        await repo.create(
            conversation_id=cid,
            role="assistant",
            content="旧答案",
            attachments=[{"name": "a.txt", "path": "runs/old/a.txt"}],
        )
        await session.execute(
            update(Message).where(Message.id == keep.id).values(created_at=datetime(2026, 1, 1, tzinfo=UTC))
        )
        await repo.delete_after(cid, after_created_at=keep.created_at)

    listed = await client.get(f"/v1/conversations/{cid}/turn-archives")
    assert listed.status_code == 200, listed.text
    archive = listed.json()[0]
    assert archive["message_count"] == 1
    detail = await client.get(f"/v1/conversations/{cid}/turn-archives/{archive['id']}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["messages"][0]["content"] == "旧答案"
    copied = await client.post(
        f"/v1/conversations/{cid}/turn-archives/{archive['id']}/copy",
        json={"title": "历史分支"},
    )
    assert copied.status_code == 201, copied.text
    assert copied.json()["id"] != cid
    assert copied.json()["message_count"] == 1
    async with session_factory() as session:
        copied_messages = await MessageRepository(session).list_all_for_conversation(copied.json()["id"])
    assert [m.content for m in copied_messages] == ["旧答案"]


async def test_delete_after_keeps_tail_when_archive_fails(session_factory, monkeypatch):
    cid = str(uuid4())
    drop = str(uuid4())
    t0 = datetime(2026, 1, 1, tzinfo=UTC)
    async with session_factory() as s:
        s.add(Conversation(id=cid, user_id=str(uuid4())))
        await s.flush()
        await MessageRepository(s).create(
            conversation_id=cid,
            role="assistant",
            content="must survive",
            message_id=drop,
        )
        await s.execute(
            update(Message).where(Message.id == drop).values(created_at=t0 + timedelta(minutes=1))
        )
        await s.commit()

    async def fail_archive(*args, **kwargs):
        raise RuntimeError("archive write failed")

    monkeypatch.setattr(TurnArchiveRepository, "archive_tail", fail_archive)
    async with session_factory() as s:
        try:
            await MessageRepository(s).delete_after(cid, after_created_at=t0, commit=True)
        except RuntimeError as exc:
            assert str(exc) == "archive write failed"
        else:
            raise AssertionError("archive failure must abort delete_after")

    async with session_factory() as s:
        message = (await s.execute(select(Message).where(Message.id == drop))).scalar_one_or_none()
        assert message is not None
        assert message.content == "must survive"
