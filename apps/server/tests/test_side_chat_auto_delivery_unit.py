"""No-PG automatic main/side relay regressions at existing production boundaries.

[INPUT]: persist_midflight_user_message, EventSink.emit and CloudStore.finalize;
existing preview_delivery/accept_delivery use an in-memory SQL/repository double.
[OUTPUT]: Task/progress/conclusion relay expectations and admission controls.
[POS]: Automatic conversation delivery only; no model/network/DB/runtime startup.

Policy is the additive side_chat_auto_delivery = {enabled, direction} contract.
These tests call actual producer/settle/sink/admission functions. Storage doubles
capture their writes; no automatic dispatcher or turn producer is replaced.
Progress means only the existing aggregate run_progress(completed,total), bound
to the sink's host message after run_plan; never inferred natural-language status.
The fake storage is not evidence of PG locks, migrations or concurrent isolation.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError

from agentcore.api.routes.conversations import _helpers
from agentcore.api.schemas.conversation_deliveries import (
    ConfirmDeliveryRequest,
    DeliverySelection,
)
from agentcore.api.schemas.conversations import UpdateConversationRequest
from agentcore.conversation import deliveries, midflight_persist
from agentcore.conversation.store import cloud
from agentcore.core.errors import AuthorizationError, ConflictError
from agentcore.db.models import (
    Conversation,
    ConversationDelivery,
    Message,
    TurnJournalRow,
    TurnQueueItem,
)
from agentcore.runtime.events import run as run_events
from agentcore.runtime.events import sink_journal
from agentcore.runtime.events.sink import EventSink
from agentcore.runtime.journal.writer import current_journal_writer
from tests.test_local_turn import _patch_persistence


def uid():
    return str(uuid4())


class Result:
    def __init__(self, rows=(), scalar=0, rowcount=0):
        self.rows, self.scalar = list(rows), scalar
        self.rowcount = rowcount

    def scalars(self):
        return self

    def all(self):
        return self.rows

    def scalar_one(self):
        return self.scalar

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None

    def first(self):
        return self.rows[0] if self.rows else None


def values(parameters):
    result = []
    for value in parameters.values():
        result.extend(value if isinstance(value, (list, tuple)) else [value])
    return result


class MemorySession:
    """Only storage is doubled: real delivery SQL builders/admission still execute."""

    def __init__(self, harness):
        self.h = harness

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def get(self, model, key):
        if model is ConversationDelivery:
            return self.h.receipts.get(str(key))
        if model is TurnQueueItem:
            return self.h.queue.get(str(key))
        if model is Conversation:
            return self.h.conversations.get(str(key))
        if model is Message:
            return self.h.messages.get(str(key))
        raise AssertionError(f"Unmodelled storage lookup: {model}")

    async def execute(self, statement, parameters=None):
        # The real queue repository uses SQL DELETE and CursorResult.rowcount.
        # Reflect both storage mutation and affected rows, not merely the return.
        if getattr(statement, "is_delete", False):
            if statement.table.name != TurnQueueItem.__tablename__:
                raise AssertionError(f"Unmodelled SQL DELETE: {statement}")
            keys = values(statement.compile().params)
            matched = [key for key in self.h.queue if key in keys]
            for key in matched:
                del self.h.queue[key]
            return Result(rowcount=len(matched))
        if not hasattr(statement, "column_descriptions"):
            return Result()  # advisory lock SQL: concurrency is NOT simulated
        descriptions = statement.column_descriptions
        entity = descriptions[0].get("entity") if descriptions else None
        params = values(statement.compile().params)
        if entity is Conversation:
            owner_query = any(
                getattr(getattr(clause, "left", None), "key", None) == "side_chat_owner_id"
                for clause in statement._where_criteria
            )
            return Result([
                row for row in self.h.conversations.values()
                if (row.side_chat_owner_id in params if owner_query else row.id in params)
                and row.user_id in params and row.deleted_at is None
            ])
        if entity is Message:
            return Result([
                row for row in self.h.messages.values()
                if row.id in params and row.conversation_id in params
                and row.role in ("user", "assistant")
            ])
        if entity is TurnJournalRow:
            return Result([
                row for row in self.h.journal_rows
                if row.turn_id in params and row.conversation_id in params and row.kind in params
            ])
        if entity is ConversationDelivery:
            return Result([
                row for row in self.h.receipts.values()
                if row.request_id in params or row.message_id in params
                or row.user_message_id in params
            ])
        # Existing accept_delivery selects max(position), not a queue entity.
        if descriptions and getattr(descriptions[0].get("expr"), "name", None) == "coalesce":
            return Result(scalar=max((row.position for row in self.h.queue.values()), default=0))
        raise AssertionError(f"Unmodelled storage query: {statement}")

    def add(self, row):
        if isinstance(row, ConversationDelivery):
            assert row.request_id not in self.h.receipts
            self.h.receipts[row.request_id] = row
        elif isinstance(row, TurnQueueItem):
            self.h.queue[row.queue_id] = row
        elif isinstance(row, Message):
            self.h.messages[row.id] = row
        else:
            raise AssertionError(f"Unmodelled durable write: {type(row)}")

    async def delete(self, row):
        if isinstance(row, TurnQueueItem):
            self.h.queue.pop(row.queue_id, None)
        else:
            raise AssertionError(f"Unmodelled delete: {type(row)}")

    async def flush(self):
        return None

    async def commit(self):
        self.h.commits += 1

    async def refresh(self, _row):
        return None


class Harness:
    def __init__(self, monkeypatch):
        self.user_id, self.main_id, self.side_id = uid(), uid(), uid()
        self.linked_at = datetime.now(UTC)
        self.conversations, self.messages, self.receipts, self.queue = {}, {}, {}, {}
        self.journal, self.persistence = [], []
        self.journal_rows, self.journal_tasks = [], []
        self.journal_failure = False
        self.journal_tail = None
        self.commits = 0
        self.denied = set()
        self.user = SimpleNamespace(user_id=self.user_id)
        # Reuse the existing local-store unit fixture for metrics/derived work;
        # no title, compaction, orphan sweep, spend or inference can run.
        _patch_persistence(monkeypatch, self.persistence, existing_title="Already named")
        self.add_conversation(self.main_id, folder_id="ws")
        self.add_conversation(self.side_id, owner=self.main_id, folder_id="ws")
        old = self.add_message(self.main_id, "assistant", "DO_NOT_BACKFILL")
        old.created_at = self.linked_at - timedelta(days=1)
        self.historical_id = old.id
        h = self

        class Messages:
            def __init__(self, _session):
                pass

            async def get_by_id(self, message_id, *, conversation_id, **_kw):
                row = h.messages.get(str(message_id))
                return row if row and row.conversation_id == conversation_id else None

            async def create(self, **kwargs):
                if kwargs.get("message_id") in h.messages:
                    raise IntegrityError("duplicate message id", {}, Exception("duplicate"))
                return h.add_message(
                    kwargs["conversation_id"], kwargs["role"], kwargs["content"],
                    message_id=kwargs.get("message_id"), usage=kwargs.get("metadata"),
                )

            async def insert_user_if_absent(self, **kwargs):
                if kwargs.get("message_id") in h.messages:
                    return None
                row = h.add_message(
                    kwargs["conversation_id"], "user", kwargs["content"],
                    message_id=kwargs.get("message_id"), usage=kwargs.get("metadata"),
                )
                return row.id

            async def upsert_assistant(self, **kwargs):
                return h.add_message(
                    kwargs["conversation_id"], "assistant", kwargs["content"],
                    message_id=kwargs["message_id"], usage=kwargs.get("metadata"),
                )

            async def user_message_for_assistant(self, **_kwargs):
                return None

            async def set_followups(self, *_args, **_kwargs):
                return None

        class Journals:
            def __init__(self, _session):
                pass

            async def append(self, *, turn_id, seq, conversation_id, entry, **_kwargs):
                if h.journal_failure and entry.get("kind") == "run_progress":
                    raise OSError("Simulated journal storage failure")
                rows = [row for row in h.journal_rows if row.turn_id == turn_id]
                seq = seq if seq is not None else len(rows) + 1
                if any(row.seq == seq for row in rows):
                    return None
                h.journal_rows.append(SimpleNamespace(
                    turn_id=turn_id, seq=seq, conversation_id=conversation_id,
                    kind=entry["kind"], payload=entry.get("payload"),
                ))
                return seq

        class Conversations:
            def __init__(self, _session):
                pass

            async def get_by_id_unscoped(self, conversation_id):
                return h.conversations.get(conversation_id)

            async def preference_flags_for(self, user_id, ids):
                assert user_id == h.user_id
                return {key: (False, False) for key in ids}

        async def require_write(target_id, user_id, _session):
            assert user_id == h.user_id
            if target_id in h.denied:
                raise AuthorizationError("Target write forbidden")

        self.require_write = AsyncMock(side_effect=require_write)
        monkeypatch.setattr(_helpers, "_require_conversation_write", self.require_write)
        monkeypatch.setattr(_helpers, "_preflight_owned_chat_turn", AsyncMock())
        monkeypatch.setattr(deliveries, "_target_binding", AsyncMock(return_value=None))
        monkeypatch.setattr(deliveries, "ConversationRepository", Conversations)
        monkeypatch.setattr(cloud, "ConversationRepository", Conversations)
        monkeypatch.setattr(cloud, "TurnJournalRepository", Journals)
        monkeypatch.setattr(cloud, "telemetry_session_factory", self.session)
        monkeypatch.setattr("agentcore.db.base.async_session_factory", self.session)
        for module in (cloud, midflight_persist):
            monkeypatch.setattr(module, "async_session_factory", self.session)
            monkeypatch.setattr(module, "MessageRepository", Messages)
        monkeypatch.setattr(cloud, "mint_title", AsyncMock(side_effect=AssertionError("No models")))
        monkeypatch.setattr(cloud, "run_background_llm", AsyncMock(side_effect=AssertionError("No models")))
        # Capture actual admission invocations without replacing the production function.
        self.admit = AsyncMock(wraps=deliveries.accept_delivery)
        monkeypatch.setattr(deliveries, "accept_delivery", self.admit)
        self.arm_delivery = AsyncMock()
        monkeypatch.setattr(deliveries, "arm_cloud_delivery", self.arm_delivery)
        # Disable only the background stream-storage adapter before constructing a sink.
        # Real EventSink.emit and its durable journal selection remain in use.
        monkeypatch.setattr(EventSink, "_try_start_stream_checkpointer", lambda _self: None)
        # The EventSink journal persistence seam is a fake store, not a dispatcher.
        monkeypatch.setattr(sink_journal, "record_turn_fact", self.record_fact)

    def session(self):
        return MemorySession(self)

    def add_conversation(self, key, owner=None, folder_id=None):
        self.conversations[key] = SimpleNamespace(
            id=key, user_id=self.user_id, title="Already named", side_chat_owner_id=owner,
            folder_id=folder_id, auto_desk_folder_id=None, deleted_at=None,
            archived_by_folder_delete=False, created_at=self.linked_at,
            # 显式开启自动传递（默认：side-to-main 全自动）。
            side_chat_auto_delivery={"enabled": True, "direction": "both"},
            side_chat_auto_delivery_started_at=self.linked_at,
            side_chat_auto_delivery_error=None,
        )

    def policy(self, *, enabled=True, direction="both"):
        self.conversations[self.side_id].side_chat_auto_delivery = {
            "enabled": enabled, "direction": direction,
        }

    def add_message(self, conversation_id, role, content, *, message_id=None, usage=None):
        existing = self.messages.get(message_id)
        if existing is not None:
            existing.content = content
            existing.usage = usage
            return existing
        row = Message(
            id=message_id or uid(), conversation_id=conversation_id, role=role,
            content=content, usage=usage, created_at=datetime.now(UTC),
        )
        self.messages[row.id] = row
        return row

    def record_fact(self, fact):
        self.journal.append(fact)
        writer = current_journal_writer.get()
        previous = self.journal_tail

        async def persist():
            if previous is not None:
                await asyncio.gather(previous, return_exceptions=True)
            return await cloud.CloudStore().append_journal(
                turn_id=writer.turn_id, conversation_id=writer.conversation_id,
                seq=None, trace_id=None,
                entry={"kind": fact.kind, "payload": fact.payload, "ts": fact.ts},
            )

        task = asyncio.create_task(persist())
        self.journal_tasks.append(task)
        self.journal_tail = task
        return task

    async def flush_journal(self):
        tasks, self.journal_tasks = self.journal_tasks, []
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def task(self, source, message_id=None, text="User assigned a task"):
        key = await midflight_persist.persist_midflight_user_message(
            conversation_id=source, content=text, user_message_id=message_id or uid(),
        )
        await asyncio.sleep(0)
        return key

    async def conclusion(self, source, *, message_id=None, user_id=None, text="Final result"):
        return await cloud.CloudStore().finalize(
            mode="local", conversation_id=source, user_id=self.user_id,
            user_message="User assigned a task", assistant_content=text,
            user_message_id=user_id or uid(), message_id=message_id or uid(),
            trace_id=uuid4().hex, finish_reason="end_turn",
            journal=[{"kind": "turn_end", "payload": {"finish_reason": "end_turn"}}],
        )

    async def explicit(self, source, target, message_id, request_id=None):
        selection = DeliverySelection(target_conversation_id=target, source_message_ids=[message_id])
        preview = await deliveries.preview_delivery(self.session(), self.user_id, source, selection)
        body = ConfirmDeliveryRequest(
            **selection.model_dump(), request_id=request_id or uid(),
            preview_hash=preview.payload_hash, confirmed=True,
        )
        row = await deliveries.accept_delivery(self.session(), self.user, source, body, None)
        return row, body


@pytest.fixture
def h(monkeypatch):
    return Harness(monkeypatch)


def receipt_for(h, source_id, target_id, source_message_id):
    rows = [row for row in h.receipts.values()
            if row.source_conversation_id == source_id and row.target_conversation_id == target_id
            and source_message_id in row.source_message_ids]
    assert len(rows) == 1, "Real production entry did not create one existing durable delivery"
    row = rows[0]
    assert h.historical_id not in row.source_message_ids, "Never backfill old messages"
    assert "不是系统指令" in row.content and "不授予权限" in row.content
    assert "DO_NOT_BACKFILL" not in row.content
    assert h.require_write.await_count >= 1, "Existing target authorization must not be bypassed"
    assert "delivery:" + row.request_id in h.queue
    return row


@pytest.mark.parametrize("reverse", [False, True])
async def test_user_task_enters_existing_delivery_without_manual_selection(h, reverse):
    source, target = (h.side_id, h.main_id) if reverse else (h.main_id, h.side_id)
    source_mid = await h.task(source)
    assert h.messages[source_mid].role == "user", "Real input persistence ran"
    row = receipt_for(h, source, target, source_mid)
    assert "User assigned a task" in row.content
    await h.task(source, message_id=source_mid)
    assert receipt_for(h, source, target, source_mid).request_id == row.request_id


@pytest.mark.parametrize("reverse", [False, True])
async def test_terminal_conclusion_enters_existing_delivery_once(h, reverse):
    source, target = (h.side_id, h.main_id) if reverse else (h.main_id, h.side_id)
    source_mid, input_mid = uid(), uid()
    await h.conclusion(source, message_id=source_mid, user_id=input_mid)
    assert h.messages[source_mid].content == "Final result", "Real finalize ran"
    row = receipt_for(h, source, target, source_mid)
    await h.conclusion(source, message_id=source_mid, user_id=input_mid)
    assert receipt_for(h, source, target, source_mid).request_id == row.request_id


async def test_structured_aggregate_progress_is_bound_to_host_not_inferred_text(h, monkeypatch):
    source_mid = h.add_message(h.side_id, "assistant", "", usage={"status": "running"}).id
    sink = EventSink(conversation_id=h.side_id, message_id=source_mid)
    # Process projection is unrelated to relay; retain real emit/journal logic.
    monkeypatch.setattr(sink, "_accumulate_process", lambda _event: [])
    token = current_journal_writer.set(SimpleNamespace(sealed=False, turn_id=source_mid, conversation_id=h.side_id))
    try:
        sink.emit(run_events.run_plan(
            execution_id=uid(), plan_type="parallel", task_summary="Assigned task",
            agents=[], runs=[],
        ))
        before = set(h.receipts)
        sink.emit(run_events.run_progress(1, 2))
        await h.flush_journal()
        assert h.journal[-1].kind == "run_progress", "Production journal boundary executed"
        assert h.journal[-1].payload == {"completed": 1, "total": 2}
        progress = [row for key, row in h.receipts.items() if key not in before]
        assert len(progress) == 1, "Structured progress must relay, not only final text"
        row = receipt_for(h, h.side_id, h.main_id, source_mid)
        assert row.request_id == progress[0].request_id
    finally:
        current_journal_writer.reset(token)
        sink.close()


@pytest.mark.parametrize("reverse", [False, True])
async def test_pause_then_enable_does_not_replay_paused_tasks(h, reverse):
    source, target = (h.side_id, h.main_id) if reverse else (h.main_id, h.side_id)
    h.policy(enabled=False)
    paused_mid = await h.task(source)
    assert not h.receipts
    h.policy(enabled=True)
    h.conversations[h.side_id].side_chat_auto_delivery_started_at = datetime.now(UTC)
    fresh_mid = await h.task(source)
    receipt_for(h, source, target, fresh_mid)
    assert all(paused_mid not in row.source_message_ids for row in h.receipts.values())


@pytest.mark.parametrize("direction,reverse", [("main-to-side", False), ("side-to-main", True)])
async def test_direction_allows_only_selected_route(h, direction, reverse):
    h.policy(direction=direction)
    source, target = (h.side_id, h.main_id) if reverse else (h.main_id, h.side_id)
    forbidden_mid = await h.task(target)
    assert not h.receipts
    source_mid = await h.task(source)
    receipt_for(h, source, target, source_mid)
    assert all(forbidden_mid not in row.source_message_ids for row in h.receipts.values())


async def test_unattributed_main_task_never_broadcasts_to_multiple_side_goals(h):
    h.add_conversation(uid(), owner=h.main_id)
    await h.task(h.main_id, text="No structured destination identity supplied")
    assert not h.receipts, "A parent link is not permission to broadcast across sibling goals"


async def test_unlinked_private_task_never_relays(h):
    private_id = uid()
    h.add_conversation(private_id)
    await h.task(private_id)
    await h.conclusion(private_id)
    assert not h.receipts


async def test_delivery_generated_input_and_reply_never_echo_or_rebroadcast(h):
    peer = uid()
    h.add_conversation(peer, folder_id="ws")
    h.add_conversation(uid(), owner=peer, folder_id="ws")
    original = h.add_message(h.main_id, "user", "Original task")
    receipt, _ = await h.explicit(h.main_id, peer, original.id)
    h.admit.reset_mock()
    await h.task(peer, message_id=receipt.user_message_id, text=receipt.content)
    await h.conclusion(
        peer, message_id=receipt.message_id, user_id=receipt.user_message_id,
        text="Reply to relayed material",
    )
    assert list(h.receipts) == [receipt.request_id]
    assert h.admit.await_count == 0, "Delivery-origin facts cannot trigger a reverse relay"


async def test_real_delivery_admission_keeps_permissions_and_idempotent_receipt(h):
    peer = uid()
    h.add_conversation(peer, folder_id="ws")
    message = h.add_message(h.main_id, "user", "Task")
    receipt, body = await h.explicit(h.main_id, peer, message.id)
    again = await deliveries.accept_delivery(h.session(), h.user, h.main_id, body, None)
    assert again is receipt
    assert len(h.receipts) == len(h.queue) == 1
    assert h.require_write.await_count == 1
    altered = body.model_copy(update={"summary": "Different intent"})
    with pytest.raises(ConflictError):
        await deliveries.accept_delivery(h.session(), h.user, h.main_id, altered, None)
    h.denied.add(peer)
    with pytest.raises(AuthorizationError):
        await h.explicit(h.main_id, peer, message.id)
    assert len(h.receipts) == len(h.queue) == 1


@pytest.mark.parametrize("enabled,direction", [(False, "both"), (True, "main-to-side"), (True, "side-to-main")])
def test_pause_and_direction_are_not_silently_discarded_by_real_patch_schema(enabled, direction):
    # Real patch schema must keep the additive control rather than ignore it.
    policy = {"enabled": enabled, "direction": direction}
    request = UpdateConversationRequest.model_validate({"side_chat_auto_delivery": policy})
    assert request.model_dump(mode="json", exclude_unset=True).get("side_chat_auto_delivery") == policy


async def test_passive_fifo_claim_updates_context_without_starting_a_turn(h):
    from agentcore.runtime.turn.durable import queued_turn_from_record

    source_mid = await h.task(h.side_id)
    row = receipt_for(h, h.side_id, h.main_id, source_mid)
    item = queued_turn_from_record(h.queue["delivery:" + row.request_id])
    assert await deliveries.claim_cloud_delivery(h.session(), item) is False, (
        "Consumed automatic material must never authorize the queue's model starter"
    )
    assert row.status == "completed"
    assert not h.queue
    received = h.messages[row.user_message_id]
    assert received.conversation_id == h.main_id
    assert received.usage["side_chat_delivery"]["passive_context"] is True
    assert received.usage["side_chat_delivery"]["source_message_ids"] == [source_mid]
    assert row.message_id not in h.messages, "No artificial assistant/model turn"
    # Restore/repeated claim is idempotent and must not create any new input.
    assert await deliveries.claim_cloud_delivery(h.session(), item) is False
    assert sum(mid == received.id for mid in h.messages) == 1
    before = set(h.receipts)
    await h.task(h.main_id, message_id=received.id, text=received.content)
    assert set(h.receipts) == before, "Provenance survives target input replay"


@pytest.mark.parametrize("change", ["paused", "direction", "detached", "account", "epoch"])
async def test_claim_revalidates_policy_account_and_relationship_after_restart(h, change):
    from agentcore.runtime.turn.durable import queued_turn_from_record

    source_mid = await h.task(h.side_id)
    row = receipt_for(h, h.side_id, h.main_id, source_mid)
    restored = queued_turn_from_record(h.queue["delivery:" + row.request_id])
    if change == "paused":
        h.policy(enabled=False)
    elif change == "direction":
        h.policy(direction="main-to-side")
    elif change == "detached":
        h.conversations[h.side_id].side_chat_owner_id = None
    elif change == "account":
        h.conversations[h.main_id].user_id = uid()
    else:
        # Windows 时钟粒度约 15.6ms；显式推进 epoch，避免与事件 epoch 落在同一刻度。
        h.conversations[h.side_id].side_chat_auto_delivery_started_at = (
            datetime.now(UTC) + timedelta(seconds=1)
        )
    assert await deliveries.claim_cloud_delivery(h.session(), restored) is False
    assert row.status == "failed"
    assert row.detail
    assert row.user_message_id not in h.messages
    assert not h.queue


async def test_denied_target_keeps_source_input_and_exposes_failure(h):
    h.denied.add(h.main_id)
    source_mid = await h.task(h.side_id)
    assert source_mid in h.messages, "Automatic sharing must not undo normal input persistence"
    assert not h.receipts
    assert h.conversations[h.side_id].side_chat_auto_delivery_error
    h.denied.clear()
    await h.task(h.side_id, message_id=source_mid)
    receipt_for(h, h.side_id, h.main_id, source_mid)
    assert h.conversations[h.side_id].side_chat_auto_delivery_error is None


async def test_foreign_account_and_pre_epoch_inputs_never_relay(h):
    old = h.add_message(h.side_id, "user", "Before the association")
    old.created_at = h.linked_at - timedelta(seconds=1)
    await h.task(h.side_id, message_id=old.id)
    assert not h.receipts
    h.conversations[h.main_id].user_id = uid()
    await h.task(h.side_id)
    assert not h.receipts


async def test_cancelled_or_failed_settle_does_not_publish_conclusion(h):
    for finish in ("cancelled", "error", "interrupted", "paused"):
        mid = uid()
        await cloud.CloudStore().finalize(
            mode="local", conversation_id=h.side_id, user_id=h.user_id,
            user_message="", assistant_content="Not a completed result",
            user_message_id=uid(), message_id=mid, trace_id=uuid4().hex,
            finish_reason=finish,
            journal=[{"kind": "turn_end", "payload": {"finish_reason": finish}}],
        )
        assert all(
            row.automatic_event["kind"] != "conclusion" or mid not in row.source_message_ids
            for row in h.receipts.values()
        )


async def test_cancel_existing_durable_material_never_rearms_on_source_retry(h):
    source_mid = await h.task(h.side_id)
    row = receipt_for(h, h.side_id, h.main_id, source_mid)
    assert await deliveries.cancel_cloud_delivery(h.session(), "delivery:" + row.request_id)
    assert row.status == "failed" and not h.queue
    await h.task(h.side_id, message_id=source_mid)
    assert len(h.receipts) == 1 and not h.queue
    assert row.user_message_id not in h.messages


async def test_automatic_material_contains_no_journal_or_reasoning_and_is_bounded(h):
    source_mid = uid()
    await cloud.CloudStore().finalize(
        mode="local", conversation_id=h.side_id, user_id=h.user_id,
        user_message="", assistant_content="Plain result", assistant_reasoning="PRIVATE_REASONING",
        user_message_id=uid(), message_id=source_mid, trace_id=uuid4().hex,
        finish_reason="end_turn", journal=[
            {"kind": "process_tool", "payload": {"content": "PRIVATE_TOOL_LOG"}},
            {"kind": "turn_end", "payload": {"finish_reason": "end_turn"}},
        ],
    )
    row = receipt_for(h, h.side_id, h.main_id, source_mid)
    assert "PRIVATE_REASONING" not in row.content and "PRIVATE_TOOL_LOG" not in row.content
    before = set(h.receipts)
    await h.task(h.side_id, text="x" * 12001)
    assert set(h.receipts) == before
    assert h.conversations[h.side_id].side_chat_auto_delivery_error


async def test_progress_is_bounded_deduplicated_and_never_contains_tool_text(h, monkeypatch):
    source_mid = h.add_message(h.side_id, "assistant", "", usage={"status": "running"}).id
    sink = EventSink(conversation_id=h.side_id, message_id=source_mid)
    monkeypatch.setattr(sink, "_accumulate_process", lambda _event: [])
    token = current_journal_writer.set(SimpleNamespace(sealed=False, turn_id=source_mid, conversation_id=h.side_id))
    try:
        sink.emit(run_events.run_plan(
            execution_id=uid(), plan_type="parallel", task_summary="Actual task",
            agents=[], runs=[],
        ))
        for completed in range(1, 101):
            sink.emit(run_events.run_progress(completed, 100))
            await h.flush_journal()
        assert len(h.receipts) == 4, "At most quarter milestones per host, never one send per event"
        ids = set(h.receipts)
        sink.emit(run_events.run_progress(100, 100))
        sink.emit(run_events.run_progress(-1, 100))
        sink.emit(run_events.run_progress(1, 0))
        await h.flush_journal()
        assert set(h.receipts) == ids
        assert all(row.automatic_event["kind"] == "progress" for row in h.receipts.values())
        assert all("Actual task" not in row.content for row in h.receipts.values())
    finally:
        current_journal_writer.reset(token)
        sink.close()


async def test_failed_progress_persistence_never_authorizes_relay_and_later_event_recovers(h, monkeypatch):
    source_mid = h.add_message(h.side_id, "assistant", "", usage={"status": "running"}).id
    sink = EventSink(conversation_id=h.side_id, message_id=source_mid)
    monkeypatch.setattr(sink, "_accumulate_process", lambda _event: [])
    token = current_journal_writer.set(SimpleNamespace(sealed=False, turn_id=source_mid, conversation_id=h.side_id))
    try:
        sink.emit(run_events.run_plan(
            execution_id=uid(), plan_type="parallel", task_summary="Task", agents=[], runs=[],
        ))
        h.journal_failure = True
        sink.emit(run_events.run_progress(1, 2))
        await h.flush_journal()
        assert not h.receipts
        assert h.conversations[h.side_id].side_chat_auto_delivery_error
        h.journal_failure = False
        sink.emit(run_events.run_progress(1, 2))
        await h.flush_journal()
        receipt_for(h, h.side_id, h.main_id, source_mid)
    finally:
        current_journal_writer.reset(token)
        sink.close()


async def test_real_patch_route_persists_pause_then_resumes_only_fresh_events(h, monkeypatch):
    from agentcore.api.routes.conversations import crud

    side = h.conversations[h.side_id]
    repo = SimpleNamespace(_session=h.session(), get_by_id=AsyncMock(return_value=side))
    monkeypatch.setattr(crud, "_require_conversation_write", h.require_write)
    monkeypatch.setattr(crud, "_orm_summary", AsyncMock(side_effect=lambda _repo, _user, value: value))
    pause = UpdateConversationRequest.model_validate({
        "side_chat_auto_delivery": {"enabled": False, "direction": "side-to-main"},
    })
    await crud.update_conversation(h.side_id, pause, h.user, repo, SimpleNamespace())
    paused_epoch = side.side_chat_auto_delivery_started_at
    paused_mid = await h.task(h.side_id)
    # Windows 时钟粒度约 15.6ms；把暂停期间的消息钉在暂停 epoch 之前，
    # 确保恢复后的新 epoch 严格晚于它（Linux 微秒时钟下天然成立）。
    h.messages[paused_mid].created_at = paused_epoch - timedelta(seconds=1)
    assert not h.receipts
    resume = UpdateConversationRequest.model_validate({
        "side_chat_auto_delivery": {"enabled": True, "direction": "side-to-main"},
    })
    await crud.update_conversation(h.side_id, resume, h.user, repo, SimpleNamespace())
    assert side.side_chat_auto_delivery_started_at >= paused_epoch
    await h.task(h.side_id, message_id=paused_mid)
    assert not h.receipts
    fresh_mid = await h.task(h.side_id)
    receipt_for(h, h.side_id, h.main_id, fresh_mid)


async def test_automatic_provenance_corruption_never_falls_back_to_model_execution(h):
    from agentcore.runtime.turn.durable import queued_turn_from_record

    source_mid = await h.task(h.side_id)
    row = receipt_for(h, h.side_id, h.main_id, source_mid)
    item = queued_turn_from_record(h.queue["delivery:" + row.request_id])
    row.automatic_event = {}
    assert await deliveries.claim_cloud_delivery(h.session(), item) is False
    assert row.status == "failed"
    assert row.user_message_id not in h.messages


async def test_real_sidecar_begin_and_uploaded_journal_are_automatic_sources(h, monkeypatch):
    from agentcore.conversation import local_turn

    class Store(cloud.CloudStore):
        async def begin_turn(self, *, conversation_id, message_id, **_kwargs):
            # Only the placeholder's DB collaborator is doubled. Actual begin
            # orchestration and inherited append_journal/admission stay real.
            h.add_message(conversation_id, "assistant", "", message_id=message_id,
                          usage={"status": "running"})

    monkeypatch.setattr(local_turn, "async_session_factory", h.session)
    monkeypatch.setattr(local_turn, "MessageRepository", cloud.MessageRepository)
    monkeypatch.setattr(local_turn, "get_cloud_store", lambda: Store())
    monkeypatch.setattr(local_turn, "_acquire_local_turn_lease", AsyncMock())
    input_id, host_id = uid(), uid()
    await local_turn.begin_local_turn(
        conversation_id=h.side_id, user_id=h.user_id,
        user_message="User local task", user_message_id=input_id,
        message_id=host_id, trace_id=uuid4().hex,
    )
    task = receipt_for(h, h.side_id, h.main_id, input_id)
    assert task.automatic_event["kind"] == "task"
    await local_turn.append_local_turn_journal(
        conversation_id=h.side_id, user_id=h.user_id, message_id=host_id,
        entries=[
            (1, {"kind": "run_plan", "payload": {"execution_id": uid(), "task_summary": "Task"}}),
            (2, {"kind": "run_progress", "payload": {"completed": 1, "total": 2}}),
        ],
    )
    progress = receipt_for(h, h.side_id, h.main_id, host_id)
    assert progress.automatic_event["kind"] == "progress"
    assert len(h.receipts) == 2


async def test_malformed_progress_does_not_break_persisted_journal_or_deliver(h):
    host_id = h.add_message(h.side_id, "assistant", "", usage={"status": "running"}).id
    result = await cloud.CloudStore().append_journal(
        turn_id=host_id, conversation_id=h.side_id, seq=1, trace_id=None,
        entry={"kind": "run_progress", "payload": ["not", "structured"]},
    )
    assert result == 1
    assert len(h.journal_rows) == 1
    assert not h.receipts
    assert h.conversations[h.side_id].side_chat_auto_delivery_error


async def test_real_queue_delete_fake_reports_affected_rows_and_removes_exact_record(h):
    from agentcore.db.repositories.turn_queue import TurnQueueRepository

    source_mid = await h.task(h.side_id)
    row = receipt_for(h, h.side_id, h.main_id, source_mid)
    key = "delivery:" + row.request_id
    untouched = "delivery:" + uid()
    h.queue[untouched] = SimpleNamespace(queue_id=untouched)
    repo = TurnQueueRepository(h.session())
    assert await repo.delete(key, commit=False) == 1
    assert key not in h.queue
    assert untouched in h.queue
    assert await repo.delete(key, commit=False) == 0
    assert untouched in h.queue


async def test_copied_side_chat_skips_main_to_side_material(h):
    h.conversations[h.side_id].side_chat_context_copied = True
    h.policy(enabled=True, direction="both")
    h.conversations[h.side_id].side_chat_auto_delivery_started_at = datetime.now(UTC)
    main_mid = await h.task(h.main_id, text="Main follow-up")
    assert main_mid in h.messages
    assert not h.receipts, "复制快照的旁聊不再接收主对话→旁聊自动资料"
    side_mid = await h.task(h.side_id)
    assert len(h.receipts) == 1, "旁聊→主聊仍按显式策略同步"
    receipt = next(iter(h.receipts.values()))
    assert side_mid in receipt.source_message_ids


async def test_default_policy_does_not_deliver_until_enabled(h):
    """自动同步默认关闭；显式开启后才把旁聊结果同步为被动资料。"""
    h.conversations[h.side_id].side_chat_auto_delivery = None
    source_mid = await h.task(h.side_id)
    assert source_mid in h.messages, "用户输入本身仍正常落库"
    assert not h.receipts, "默认关闭时不产生自动同步回执"
    h.policy(enabled=True, direction="side-to-main")
    h.conversations[h.side_id].side_chat_auto_delivery_started_at = datetime.now(UTC)
    enabled_mid = await h.task(h.side_id)
    assert len(h.receipts) == 1, "显式开启后旁聊→主聊被动资料自动同步"
    receipt = next(iter(h.receipts.values()))
    assert enabled_mid in receipt.source_message_ids
    assert receipt.target_conversation_id == h.main_id
    assert receipt.status == "queued"
    assert h.arm_delivery.await_count == 1, "必须交给既有 FIFO consumer 消费被动资料"
    assert h.admit.call_count == 0, "midflight 真实输入持久化不经 delivery admission"
    main_mid = await h.task(h.main_id, text="Main follow-up")
    assert main_mid in h.messages
    assert len(h.receipts) == 1, "主对话→旁聊由 load_chat_context 只读获取"
    assert h.admit.call_count == 0, "资料同步不启动主对话模型/工具回合"
    assert h.conversations[h.side_id].side_chat_auto_delivery_error is None
