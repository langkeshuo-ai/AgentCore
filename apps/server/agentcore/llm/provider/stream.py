"""SSE stream attempt state for the OpenAI-compatible provider."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Literal

from agentcore.core.errors import LLMError
from agentcore.llm.errors import body_preview, diagnose_empty_response, magpie_inference_error
from agentcore.llm.provider.protocol import (
    LLMChunk,
    TokenUsage,
    ToolCallDelta,
    normalize_thinking_blocks,
)
from agentcore.llm.provider.wire import _reasoning_text, _usage_from


@dataclass
class StreamOutcome:
    """Result of one stream attempt after the response body closes."""

    kind: Literal["committed", "aborted", "empty", "retryable"]
    chunks: list[LLMChunk] = field(default_factory=list)
    diagnosis: str | None = None
    raw_body_preview: str | None = None
    format_mismatch: bool = False
    reasoning_only: bool = False
    forwarded: bool = False
    last_finish_reason: str | None = None
    last_usage: TokenUsage | None = None
    last_lines: list[str] = field(default_factory=list)


class StreamAttempt:
    """Per-attempt SSE parser and commit-state tracker.

    ``committed`` flips on the first content or tool_call delta. Reasoning,
    role-only, usage-only, and keepalive chunks do not commit. The retry loop
    reads this state instead of threading ten locals through nested blocks.
    """

    def __init__(self, *, provider_name: str, display_name: str) -> None:
        self.provider_name = provider_name
        self.display_name = display_name
        self.committed = False
        self.saw_reasoning = False
        self.lines_seen = 0
        self.has_content = False
        self.has_tool_calls = False
        self.last_lines: list[str] = []
        self.last_finish_reason: str | None = None
        self.last_usage: TokenUsage | None = None
        self.json_parse_failures = 0
        self.parsed_chunks = 0
        self.forwarded_diagnosis: str | None = None
        self.forwarded_preview: str | None = None
        self.done = False
        self.aborted = False

    def feed(self, line: str) -> list[LLMChunk]:
        """Consume one SSE line; return chunks to yield (may raise upstream error)."""
        self.lines_seen += 1
        if len(self.last_lines) >= 5:
            self.last_lines.pop(0)
        self.last_lines.append(line)

        if not line.startswith("data: "):
            return []
        data_str = line[6:]
        if data_str.strip() == "[DONE]":
            self.done = True
            return []
        try:
            data = json.loads(data_str)
        except json.JSONDecodeError:
            self.json_parse_failures += 1
            return []
        self.parsed_chunks += 1
        if data.get("error"):
            if self.provider_name == "magpie":
                raise magpie_inference_error(error=data["error"], body=data_str)
            detail = data["error"]
            if isinstance(detail, dict):
                detail = detail.get("message") or json.dumps(detail, ensure_ascii=False)
            raise LLMError(
                f"{self.display_name}: {str(detail)[:300]}",
                upstream_status=502,
                upstream_body_preview=body_preview(data_str),
            )
        # Proxied upstream forwards empty-response diagnosis inline (01 F8).
        if data.get("empty_diagnosis"):
            self.forwarded_diagnosis = data["empty_diagnosis"]
            self.forwarded_preview = data.get("empty_raw_preview")
            return []
        # Proxied upstream relays the stream-control signals inline (mirror
        # of empty_diagnosis) so this hop reconstructs the same LLMChunk
        # protocol it would see talking to the real upstream directly:
        # a transparent pre-commit retry (stream_reset) and a post-commit
        # disconnect salvage (aborted) survive the proxy re-serialization.
        if data.get("stream_reset"):
            return [LLMChunk(stream_reset=True)]
        if data.get("aborted"):
            self.aborted = True
            self.done = True
            return [LLMChunk(aborted=True)]
        choices = data.get("choices") or [{}]
        choice = choices[0]
        delta = choice.get("delta", {})
        content_delta = delta.get("content")
        reasoning_delta = _reasoning_text(delta)
        raw_tool_calls = delta.get("tool_calls")
        if content_delta:
            self.has_content = True
            self.committed = True
        if raw_tool_calls:
            self.has_tool_calls = True
            self.committed = True
        tc_deltas = None
        if raw_tool_calls:
            tc_deltas = [
                ToolCallDelta(
                    index=tc.get("index", 0),
                    id=tc.get("id"),
                    function_name=tc.get("function", {}).get("name"),
                    arguments_delta=tc.get("function", {}).get("arguments"),
                )
                for tc in raw_tool_calls
            ]
        if choice.get("finish_reason"):
            self.last_finish_reason = choice.get("finish_reason")
        usage = _usage_from(data["usage"]) if data.get("usage") else None
        if usage:
            self.last_usage = usage
        if reasoning_delta:
            self.saw_reasoning = True
        return [
            LLMChunk(
                delta_content=content_delta,
                delta_reasoning=reasoning_delta,
                delta_tool_calls=tc_deltas,
                finish_reason=choice.get("finish_reason"),
                usage=usage,
                thinking_blocks=normalize_thinking_blocks(data.get("thinking_blocks")),
            )
        ]

    def finish(self, *, yielded_ephemeral: bool) -> StreamOutcome:
        """Classify the attempt after the response body closes."""
        if self.aborted:
            return StreamOutcome(kind="aborted")
        if self.has_content or self.has_tool_calls:
            return StreamOutcome(kind="committed")
        if self.forwarded_diagnosis is not None:
            return StreamOutcome(
                kind="empty",
                chunks=[
                    LLMChunk(
                        empty_diagnosis=self.forwarded_diagnosis,
                        empty_raw_preview=self.forwarded_preview,
                    )
                ],
                diagnosis=self.forwarded_diagnosis,
                raw_body_preview=self.forwarded_preview,
                forwarded=True,
            )
        raw_body_preview = body_preview("\n".join(self.last_lines))
        format_mismatch = self.json_parse_failures > 0 and self.parsed_chunks == 0
        diagnosis = diagnose_empty_response(
            raw_body=raw_body_preview,
            finish_reason=self.last_finish_reason,
            format_mismatch=format_mismatch,
        )
        chunks = [
            LLMChunk(
                empty_diagnosis=diagnosis.value,
                empty_raw_preview=raw_body_preview,
            )
        ]
        # Clean EOF after thinking tokens, no protocol finish — not
        # silent_empty. Same pre-commit retry as a raised disconnect.
        if yielded_ephemeral and self.last_finish_reason is None and not format_mismatch:
            return StreamOutcome(
                kind="retryable",
                chunks=chunks,
                diagnosis=diagnosis.value,
                raw_body_preview=raw_body_preview,
                format_mismatch=format_mismatch,
                reasoning_only=True,
                last_finish_reason=self.last_finish_reason,
                last_usage=self.last_usage,
                last_lines=list(self.last_lines),
            )
        return StreamOutcome(
            kind="empty",
            chunks=chunks,
            diagnosis=diagnosis.value,
            raw_body_preview=raw_body_preview,
            format_mismatch=format_mismatch,
            last_finish_reason=self.last_finish_reason,
            last_usage=self.last_usage,
            last_lines=list(self.last_lines),
        )
