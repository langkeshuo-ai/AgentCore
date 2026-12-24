"""[INPUT]: StreamCheckpointer and an isolated asynchronous store double.
[OUTPUT]: Regression cases for snapshot acknowledgements and close ordering.
[POS]: Unit coverage of the EventSink stream persistence boundary; no database.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
"""

import asyncio
from unittest.mock import AsyncMock

import pytest

from agentcore.runtime.events.stream_checkpointer import (
    CHANNEL_CAPTAIN_CONTENT,
    FLUSH_BYTES,
    StreamCheckpointer,
)


@pytest.fixture
def store(monkeypatch):
    from agentcore.runtime import conversation_store

    class Store:
        upsert_stream_segments = AsyncMock()

    instance = Store()
    monkeypatch.setattr(conversation_store, "get_conversation_store", lambda: instance)
    return instance


@pytest.mark.asyncio
@pytest.mark.parametrize("reset", [False, True])
async def test_inflight_ack_preserves_new_revision(store, reset):
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(**_kwargs):
        entered.set()
        await release.wait()

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "old")
    first = asyncio.create_task(cp.flush())
    await entered.wait()
    if reset:
        cp._reset(CHANNEL_CAPTAIN_CONTENT)
    else:
        cp._append(CHANNEL_CAPTAIN_CONTENT, "中文")
    release.set()
    await first
    assert cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty
    assert cp._dirty_bytes == (0 if reset else 6)
    await cp.flush()
    expected = (CHANNEL_CAPTAIN_CONTENT, "", 1) if reset else (
        CHANNEL_CAPTAIN_CONTENT, "old中文", 0
    )
    assert store.upsert_stream_segments.await_args.kwargs["segments"] == [expected]
    assert cp._dirty_bytes == 0
    assert not cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty


@pytest.mark.asyncio
async def test_overlapping_flushes_have_one_writer_and_no_duplicate_commit(store):
    entered, release = asyncio.Event(), asyncio.Event()
    active = peak = 0

    async def blocked(**_kwargs):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        entered.set()
        try:
            await release.wait()
        finally:
            active -= 1

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "same")
    first = asyncio.create_task(cp.flush())
    await entered.wait()
    second = asyncio.create_task(cp.flush())
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(first, second)
    assert peak == 1
    assert store.upsert_stream_segments.await_count == 1


@pytest.mark.asyncio
async def test_boundary_during_inflight_flush_is_not_lost(store):
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(**_kwargs):
        entered.set()
        await release.wait()

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "old")
    cp.flush_now()
    await entered.wait()
    cp._reset(CHANNEL_CAPTAIN_CONTENT)
    cp.flush_now()
    release.set()
    await cp._flush_inflight
    assert store.upsert_stream_segments.await_count == 2
    assert store.upsert_stream_segments.await_args.kwargs["segments"] == [
        (CHANNEL_CAPTAIN_CONTENT, "", 1)
    ]
    await cp.close()
    assert store.upsert_stream_segments.await_count == 2


@pytest.mark.asyncio
async def test_failure_retains_bytes_and_can_retry_without_new_events(store):
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "中文")
    store.upsert_stream_segments.side_effect = OSError("synthetic-store-unavailable")
    await cp.flush()
    assert cp._dirty_bytes == 6
    assert cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty
    store.upsert_stream_segments.side_effect = None
    await cp.close()
    await cp.close()
    assert store.upsert_stream_segments.await_count == 2
    assert cp._dirty_bytes == 0
    assert not cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty


@pytest.mark.asyncio
async def test_close_waits_for_inflight_before_final_snapshot(store):
    entered, release = asyncio.Event(), asyncio.Event()
    active = peak = 0

    async def blocked(**_kwargs):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        entered.set()
        try:
            await release.wait()
        finally:
            active -= 1

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "old")
    cp.flush_now()
    await entered.wait()
    cp._append(CHANNEL_CAPTAIN_CONTENT, "new")
    closing = asyncio.create_task(cp.close())
    await asyncio.sleep(0)
    assert not closing.done()
    release.set()
    await closing
    assert peak == 1
    assert store.upsert_stream_segments.await_args.kwargs["segments"] == [
        (CHANNEL_CAPTAIN_CONTENT, "oldnew", 0)
    ]
    await cp.close()
    assert store.upsert_stream_segments.await_count == 2


@pytest.mark.asyncio
async def test_start_then_immediate_close_and_post_close_observe(store):
    cp = StreamCheckpointer("synthetic-turn")
    cp.start()
    await cp.close()
    # Closed observers ignore even malformed events before accessing type/payload.
    cp.observe(object())
    cp.flush_now()
    await cp.close()
    store.upsert_stream_segments.assert_not_awaited()


@pytest.mark.asyncio
async def test_threshold_bytes_added_during_write_are_not_acknowledged(store):
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(**_kwargs):
        entered.set()
        await release.wait()

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "a" * FLUSH_BYTES)
    await entered.wait()
    cp._append("run:synthetic:output", "b" * FLUSH_BYTES)
    release.set()
    await cp._flush_inflight
    assert store.upsert_stream_segments.await_count == 2
    assert cp._dirty_bytes == 0
    assert all(not acc.dirty for acc in cp._channels.values())
    await cp.close()


@pytest.mark.asyncio
async def test_background_flush_failure_retains_bytes_and_retries(store):
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "x")
    store.upsert_stream_segments.side_effect = OSError(
        "synthetic-store-unavailable"
    )
    cp.flush_now()
    await cp._flush_inflight
    assert cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty
    assert cp._dirty_bytes == 1
    assert not cp._flush_requested
    assert cp._flush_inflight.done()
    store.upsert_stream_segments.side_effect = None
    cp.flush_now()
    await cp._flush_inflight
    assert store.upsert_stream_segments.await_count == 2
    assert not cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty
    assert cp._dirty_bytes == 0


@pytest.mark.asyncio
async def test_close_with_pending_request_flushes_latest_snapshot(store):
    entered, release = asyncio.Event(), asyncio.Event()
    active = peak = 0

    async def blocked(**_kwargs):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        entered.set()
        try:
            await release.wait()
        finally:
            active -= 1

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "old")
    cp.flush_now()
    await entered.wait()
    cp._append(CHANNEL_CAPTAIN_CONTENT, "n" * FLUSH_BYTES)
    closing = asyncio.create_task(cp.close())
    await asyncio.sleep(0)
    assert not closing.done()
    release.set()
    await closing
    assert peak == 1
    assert store.upsert_stream_segments.await_count == 2
    assert store.upsert_stream_segments.await_args.kwargs["segments"] == [
        (CHANNEL_CAPTAIN_CONTENT, "old" + "n" * FLUSH_BYTES, 0)
    ]
    assert not cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty
    assert cp._dirty_bytes == 0


@pytest.mark.asyncio
async def test_partial_ack_retries_only_changed_channel(store):
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(**_kwargs):
        entered.set()
        await release.wait()

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "A")
    cp._append("run:r1:output", "B")
    cp.flush_now()
    await entered.wait()
    cp._append("run:r1:output", "b2")
    release.set()
    await cp._flush_inflight
    assert store.upsert_stream_segments.await_count == 1
    assert store.upsert_stream_segments.await_args.kwargs["segments"] == [
        (CHANNEL_CAPTAIN_CONTENT, "A", 0),
        ("run:r1:output", "B", 0),
    ]
    assert not cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty
    assert cp._channels["run:r1:output"].dirty
    assert cp._dirty_bytes == 2
    cp.flush_now()
    await cp._flush_inflight
    assert store.upsert_stream_segments.await_count == 2
    assert store.upsert_stream_segments.await_args.kwargs["segments"] == [
        ("run:r1:output", "Bb2", 0)
    ]
    assert not cp._channels["run:r1:output"].dirty
    assert cp._dirty_bytes == 0


@pytest.mark.asyncio
async def test_close_flushes_final_snapshot_after_inflight_cancelled(store):
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(**_kwargs):
        entered.set()
        await release.wait()

    store.upsert_stream_segments.side_effect = blocked
    cp = StreamCheckpointer("synthetic-turn")
    cp._append(CHANNEL_CAPTAIN_CONTENT, "old")
    cp.flush_now()
    await entered.wait()
    cp._flush_inflight.cancel()
    with pytest.raises(asyncio.CancelledError):
        await cp._flush_inflight
    assert cp._flush_inflight.cancelled()
    store.upsert_stream_segments.side_effect = None
    await cp.close()
    assert store.upsert_stream_segments.await_args.kwargs["segments"] == [
        (CHANNEL_CAPTAIN_CONTENT, "old", 0)
    ]
    assert not cp._channels[CHANNEL_CAPTAIN_CONTENT].dirty
    assert cp._dirty_bytes == 0
