"""Query-count regression tests for the 5 list endpoints (P1-3 N+1 fixes).

Each test measures SQL statements via SQLAlchemy ``before_cursor_execute`` at
N=1 and N=5 items and asserts the count does not grow linearly with N.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import event

from agentcore.db.models import (
    Conversation,
    Document,
    Folder,
    FolderMember,
    FriendRequest,
    Message,
    SkillStoreReport,
)
from agentcore.db.repositories import SkillStoreRepository, UserRepository
from tests.integration.conftest import login_admin, register_and_login


@contextmanager
def count_queries(session_factory) -> Iterator[dict[str, int]]:
    engine = session_factory.kw["bind"]
    counter = {"count": 0}

    def _before_cursor_execute(
        conn, cursor, statement, parameters, context, executemany
    ) -> None:
        counter["count"] += 1

    event.listen(engine.sync_engine, "before_cursor_execute", _before_cursor_execute)
    try:
        yield counter
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _before_cursor_execute)


async def _seed_user(session_factory, username: str) -> str:
    async with session_factory() as session:
        user = await UserRepository(session).create(
            username=username, display_name=username
        )
        return user.user_id


async def _seed_conversation(session_factory, user_id: str, idx: int) -> str:
    async with session_factory() as session:
        conv = Conversation(user_id=user_id, title=f"needle conv {idx}")
        session.add(conv)
        await session.commit()
        await session.refresh(conv)
        session.add_all(
            [
                Message(
                    conversation_id=conv.id,
                    role="user",
                    content=f"needle question {idx}",
                ),
                Message(
                    conversation_id=conv.id,
                    role="assistant",
                    content=f"needle answer {idx}",
                ),
            ]
        )
        await session.commit()
        return conv.id


async def _seed_friend_request(
    session_factory, from_user_id: str, to_user_id: str
) -> None:
    async with session_factory() as session:
        a, b = sorted((from_user_id, to_user_id))
        session.add(
            FriendRequest(
                from_user_id=from_user_id,
                to_user_id=to_user_id,
                pair_key=f"{a}:{b}",
                status="pending",
                message="hi",
            )
        )
        await session.commit()


async def _seed_listing(session_factory, author_id: str, idx: int) -> str:
    async with session_factory() as session:
        source_doc = Document(
            user_id=author_id,
            name=f"source-{idx}.md",
            content="source body",
            role="rule",
            apply_mode="on_demand",
        )
        session.add(source_doc)
        await session.commit()
        await session.refresh(source_doc)
        store = SkillStoreRepository(session)
        listing = await store.create_listing(
            author_user_id=author_id,
            source_document_id=source_doc.id,
            shelf_group="writing",
        )
        await store.add_version(
            listing=listing,
            name=f"Skill {idx}",
            description="desc",
            content="body",
        )
        return listing.id


async def _seed_install(
    session_factory, author_id: str, buyer_id: str, idx: int
) -> None:
    async with session_factory() as session:
        doc = Document(
            user_id=buyer_id,
            name=f"skill-{idx}.md",
            content=f"body {idx}",
            role="rule",
            apply_mode="on_demand",
        )
        session.add(doc)
        await session.commit()
        await session.refresh(doc)
        source_doc = Document(
            user_id=author_id,
            name=f"source-{idx}.md",
            content="source body",
            role="rule",
            apply_mode="on_demand",
        )
        session.add(source_doc)
        await session.commit()
        await session.refresh(source_doc)
        store = SkillStoreRepository(session)
        listing = await store.create_listing(
            author_user_id=author_id,
            source_document_id=source_doc.id,
            shelf_group="writing",
        )
        version = await store.add_version(
            listing=listing,
            name=f"Skill {idx}",
            description="desc",
            content="body",
        )
        await store.upsert_install(
            user_id=buyer_id,
            listing_id=listing.id,
            version_id=version.id,
            document_id=doc.id,
        )


async def _seed_report(
    session_factory, reporter_id: str, listing_id: str, idx: int
) -> None:
    async with session_factory() as session:
        session.add(
            SkillStoreReport(
                user_id=reporter_id,
                listing_id=listing_id,
                reason=f"bad {idx}",
            )
        )
        await session.commit()


async def _seed_shared_desk(
    session_factory, owner_id: str, member_id: str, idx: int
) -> None:
    async with session_factory() as session:
        folder = Folder(user_id=owner_id, name=f"desk-{idx}", rel_path=f"desk-{idx}")
        session.add(folder)
        await session.commit()
        await session.refresh(folder)
        session.add(
            FolderMember(
                folder_id=folder.id,
                user_id=member_id,
                role="editor",
                state="accepted",
                invited_by=owner_id,
            )
        )
        await session.commit()


async def test_account_search_query_count_constant(client, session_factory):
    user_id = await register_and_login(client, "qsearch")
    await _seed_conversation(session_factory, user_id, 0)
    with count_queries(session_factory) as counter:
        r = await client.post(
            "/v1/account/conversations/search",
            json={"query": "needle", "limit": 50},
        )
    assert r.status_code == 200, r.text
    assert len(r.json()["rows"]) == 1
    one = counter["count"]

    for i in range(1, 5):
        await _seed_conversation(session_factory, user_id, i)
    with count_queries(session_factory) as counter:
        r = await client.post(
            "/v1/account/conversations/search",
            json={"query": "needle", "limit": 50},
        )
    assert r.status_code == 200, r.text
    assert len(r.json()["rows"]) == 5
    five = counter["count"]
    assert five == one, f"query count grew with N: {one} -> {five}"


async def test_friend_requests_query_count_constant(client, session_factory):
    owner_id = await register_and_login(client, "qinbox")
    sender_ids = [await _seed_user(session_factory, f"qsender{i}") for i in range(5)]
    await _seed_friend_request(session_factory, sender_ids[0], owner_id)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/messages/friends/requests")
    assert r.status_code == 200, r.text
    assert len(r.json()["incoming"]) == 1
    one = counter["count"]

    for sender_id in sender_ids[1:]:
        await _seed_friend_request(session_factory, sender_id, owner_id)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/messages/friends/requests")
    assert r.status_code == 200, r.text
    assert len(r.json()["incoming"]) == 5
    five = counter["count"]
    assert five == one, f"query count grew with N: {one} -> {five}"


async def test_skill_store_installed_query_count_constant(client, session_factory):
    buyer_id = await register_and_login(client, "qbuyer")
    author_id = await _seed_user(session_factory, "qauthor")
    await _seed_install(session_factory, author_id, buyer_id, 0)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/skill-store/installed")
    assert r.status_code == 200, r.text
    assert len(r.json()["data"]) == 1
    one = counter["count"]

    for i in range(1, 5):
        await _seed_install(session_factory, author_id, buyer_id, i)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/skill-store/installed")
    assert r.status_code == 200, r.text
    assert len(r.json()["data"]) == 5
    five = counter["count"]
    assert five == one, f"query count grew with N: {one} -> {five}"


async def test_admin_skill_store_reports_query_count_constant(
    client, session_factory, make_admin
):
    author_id = await _seed_user(session_factory, "qrepauthor")
    listing_id = await _seed_listing(session_factory, author_id, 0)
    reporter_ids = [
        await _seed_user(session_factory, f"qreporter{i}") for i in range(5)
    ]
    await _seed_report(session_factory, reporter_ids[0], listing_id, 0)
    admin_user, admin_pass = await make_admin()
    await login_admin(client, admin_user, admin_pass)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/admin/skill-store/reports")
    assert r.status_code == 200, r.text
    assert len(r.json()["data"]) == 1
    one = counter["count"]

    for i, reporter_id in enumerate(reporter_ids[1:], start=1):
        await _seed_report(session_factory, reporter_id, listing_id, i)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/admin/skill-store/reports")
    assert r.status_code == 200, r.text
    assert len(r.json()["data"]) == 5
    five = counter["count"]
    assert five == one, f"query count grew with N: {one} -> {five}"


async def test_conversations_grouped_query_count_constant(client, session_factory):
    member_id = await register_and_login(client, "qgroup")
    owner_id = await _seed_user(session_factory, "qdeskowner")
    await _seed_shared_desk(session_factory, owner_id, member_id, 0)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/conversations/grouped")
    assert r.status_code == 200, r.text
    assert len(r.json()["folders"]) == 1
    one = counter["count"]

    for i in range(1, 5):
        await _seed_shared_desk(session_factory, owner_id, member_id, i)
    with count_queries(session_factory) as counter:
        r = await client.get("/v1/conversations/grouped")
    assert r.status_code == 200, r.text
    assert len(r.json()["folders"]) == 5
    five = counter["count"]
    assert five == one, f"query count grew with N: {one} -> {five}"
