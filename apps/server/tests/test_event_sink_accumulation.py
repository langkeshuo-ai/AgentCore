"""EventSink text accumulation across the batched flush threshold."""

import asyncio

from agentcore.runtime.events.chat import content_delta, content_reset, reasoning_delta
from agentcore.runtime.events.run import run_output_delta
from agentcore.runtime.events.sink import BoundedFrameBuffer, EventSink


def test_long_content_stream_materializes_on_reads():
    sink = EventSink()
    n = 600
    for _ in range(n):
        sink.emit(content_delta("ab"))
    expected = "ab" * n
    assert sink.streamed_content() == expected
    assert sink.raw_process()[0]["text"] == expected
    assert sink.history_snapshot()[0].payload["delta"] == expected


def test_long_reasoning_and_run_output_streams():
    sink = EventSink()
    n = 600
    for _ in range(n):
        sink.emit(reasoning_delta("cd"))
    for _ in range(n):
        sink.emit(run_output_delta("r1", "a1", "ef"))
    assert sink.streamed_reasoning() == "cd" * n
    assert sink.raw_process()[0]["text"] == "cd" * n
    timelines = sink.run_process_timelines()
    assert timelines is not None
    assert timelines["r1"][0]["text"] == "ef" * n
    history = sink.history_snapshot()
    assert history[0].payload["delta"] == "cd" * n
    assert history[1].payload["delta"] == "ef" * n


def test_content_reset_after_batched_deltas_keeps_salvage():
    sink = EventSink()
    for _ in range(600):
        sink.emit(content_delta("x"))
    sink.emit(content_reset("finish_guard"))
    assert sink.streamed_content() == ""
    assert sink.interrupt_salvage_content() == "x" * 600
    assert sink.raw_process() == []


def test_bounded_frame_buffer_push_drain_fifo():
    buffer: BoundedFrameBuffer[str] = BoundedFrameBuffer(3, keep=lambda _item: False)
    assert len(buffer) == 0
    assert buffer.push("a") is True
    assert buffer.push("b") is True
    assert len(buffer) == 2
    assert buffer.drain() == ["a", "b"]
    assert len(buffer) == 0
    assert buffer.drain() == []


async def test_bounded_frame_buffer_pop_waits_for_push():
    buffer: BoundedFrameBuffer[str] = BoundedFrameBuffer(2, keep=lambda _item: False)
    waiter = asyncio.create_task(buffer.pop())
    await asyncio.sleep(0)
    assert not waiter.done()
    assert buffer.push("x") is True
    assert await asyncio.wait_for(waiter, timeout=1.0) == "x"


async def test_bounded_frame_buffer_close_wakes_waiting_pop():
    buffer: BoundedFrameBuffer[str] = BoundedFrameBuffer(2, keep=lambda _item: False)
    waiter = asyncio.create_task(buffer.pop())
    await asyncio.sleep(0)
    assert not waiter.done()
    buffer.close()
    assert await asyncio.wait_for(waiter, timeout=1.0) is None


async def test_bounded_frame_buffer_close_drains_buffered_fifo():
    buffer: BoundedFrameBuffer[str] = BoundedFrameBuffer(3, keep=lambda _item: False)
    assert buffer.push("a") is True
    assert buffer.push("b") is True
    buffer.close()
    assert await asyncio.wait_for(buffer.pop(), timeout=1.0) == "a"
    assert await asyncio.wait_for(buffer.pop(), timeout=1.0) == "b"
    assert await asyncio.wait_for(buffer.pop(), timeout=1.0) is None
    assert buffer.push("late") is False
    assert len(buffer) == 0
