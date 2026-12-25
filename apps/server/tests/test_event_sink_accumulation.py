"""EventSink text accumulation across the batched flush threshold."""

from agentcore.runtime.events.chat import content_delta, content_reset, reasoning_delta
from agentcore.runtime.events.run import run_output_delta
from agentcore.runtime.events.sink import EventSink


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
