"""Typed command/result and pure planning helpers for local turn finalize.

The DB phases live in :mod:`agentcore.conversation.store.cloud` so existing
monkeypatches on that module keep working; this module holds only pure
transformations (no session, no repository, no logging side effects).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from agentcore.conversation.history import _HARVEST_USER_PREFIX
from agentcore.conversation.store.merge import (
    DEFAULT_FAILED_ERROR_MESSAGE,
    MESSAGE_STATUS_FAILED,
    MESSAGE_STATUS_RUNNING,
    pick_merged_content,
    visible_failed_assistant_content,
)
from agentcore.conversation.store.usage_settle import project_message_status
from agentcore.core.error_codes import ErrorCode
from agentcore.llm.credentials import LLMCredentials
from agentcore.runtime.events import FinishReason
from agentcore.runtime.journal import (
    KIND_TURN_END,
    ensure_turn_end,
    journal_entries_from_display_runs,
)
from agentcore.runtime.turn.outcome import coerce_produced_outcome

_RUN_ERROR_MESSAGE_CAP = 2000
# Desktop outbox C2 historically filled this to pass min_length=1; must never become
# a new visible user bubble (ffafc42b · local-turn recovery placeholder).
LOCAL_TURN_RECOVERY_PLACEHOLDER = "[local-turn recovery]"
_SKIP_DERIVED_FINISH = frozenset(
    {
        FinishReason.PAUSED.value,
        FinishReason.ERROR.value,
        FinishReason.CANCELLED.value,
        FinishReason.INTERRUPTED.value,
    }
)
_INCOMPLETE_FINISH = frozenset(
    {
        FinishReason.CANCELLED.value,
        FinishReason.INTERRUPTED.value,
    }
)


@dataclass(frozen=True, kw_only=True)
class LocalTurnFinalizeCommand:
    """Typed input for ``CloudStore.finalize(mode="local")``."""

    conversation_id: str
    user_id: str
    user_message: str
    assistant_content: str
    user_message_id: str
    trace_id: str
    assistant_reasoning: str | None = None
    citations: list[dict[str, Any]] | None = None
    evidence_ledger: list[dict[str, Any]] | None = None
    runs: dict[str, Any] | None = None
    journal: list[dict[str, Any]] | None = None
    message_id: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    cache_hit_tokens: int = 0
    cache_miss_tokens: int = 0
    rounds: int = 0
    duration_ms: int | None = None
    generation_ms: int | None = None
    ttft_ms: int | None = None
    prompt_tokens: int = 0
    error_code: str | None = None
    collab: dict[str, Any] | None = None
    outcome: str | None = None
    finish_reason: str | None = None
    llm_credentials: LLMCredentials | None = None
    origin: str | None = None
    execution_id: str | None = None
    harvest_kind: str | None = None
    agent_mentions: list[dict[str, Any]] | None = None
    attachments: list[dict[str, Any]] | None = None


@dataclass(frozen=True)
class LocalTurnFinalizeResult:
    """Typed output of ``CloudStore.finalize(mode="local")``."""

    user_message_id: str
    assistant_message_id: str | None
    title: str | None
    noop: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "user_message_id": self.user_message_id,
            "assistant_message_id": self.assistant_message_id,
            "title": self.title,
            "noop": self.noop,
        }


@dataclass(frozen=True)
class TurnIdentity:
    """Phase A result: resolved user row + existing assistant row.

    ``claimed_harvest`` is True when this call inserted the execution-harvest
    user row (won the durable claim); ``settled`` is True when a lost claim's
    following assistant is already terminal; ``harvest_noop`` is True when a
    lost claim must skip settlement (settled or a fresh lease is in flight).
    """

    user_msg_id: str
    existing_assistant: Any | None
    claimed_harvest: bool = False
    settled: bool = False
    harvest_noop: bool = False


@dataclass(frozen=True)
class TurnCoreResult:
    """Phase B result: committed assistant row + journal/metrics side facts."""

    assistant_message_id: str | None = None
    durable: list[dict[str, Any]] | None = None
    needs_title: bool = False
    existing_title: str | None = None


@dataclass(frozen=True)
class LocalFinalizePlan:
    """Pure, pre-DB derived values for one local write-back."""

    origin: str | None
    execution_id: str | None
    harvest_kind: str | None
    user_usage: dict[str, Any]
    stored_mentions: list[dict[str, Any]] | None
    stored_atts: list[dict[str, Any]] | None
    finish_value: str | None
    is_paused: bool
    is_incomplete: bool
    skip_derived: bool
    synthetic_user: bool
    dirty_umid_collision: bool
    terminal_status: str
    content_to_write: str
    settle: dict[str, Any]
    extra: dict[str, Any]
    run_error: Any
    runs_for_journal: dict[str, Any] | None
    usage_metadata: dict[str, Any]
    local_outcome: str | None


def _incomplete_body(content: str) -> str:
    """Streamed captain text only; interrupt chrome is metadata + UI, not body copy.

    Ordinary startTurn empty cancelled stays empty (client synthesizes). Harvest
    hard-kill fill is :func:`_compose_hardkill_harvest_empty_close` — do not fold
    that into this helper or every incomplete write-back would gain a sentence.
    """
    return (content or "").strip()


def _compose_hardkill_harvest_empty_close(
    *,
    user_message: str,
    origin: str | None,
    harvest_kind: str | None = None,
) -> str:
    """Honesty note for hard-kill harvest write-back; ``""`` means do not fill.

    Live sidecar salvage stamps ``origin`` / ``harvest_kind`` and already composed
    (or chose USER_STOP silence). Desktop ``salvageOpen`` after a dead sidecar
    promotes OPEN→READY interrupted without composing, and ``begin_turn`` never
    persisted those stamps — that is the only gap this closer fills.

    Regular empty cancelled / interrupted has neither stamp nor the harvest user prefix.
    """
    if (origin or "").strip() or (harvest_kind or "").strip():
        return ""
    if not (user_message or "").strip().startswith(_HARVEST_USER_PREFIX):
        return ""
    from agentcore.runtime.turn.interrupt import empty_close_user_visible

    return empty_close_user_visible("harvest_yield")


def _is_synthetic_local_user_message(user_message: str) -> bool:
    """True when write-back has no real user intent (empty or recovery placeholder)."""
    text = (user_message or "").strip()
    return not text or text == LOCAL_TURN_RECOVERY_PLACEHOLDER


def _ensure_structured_run_error(
    *,
    existing: dict[str, Any] | None = None,
    error_code: Any = None,
    error_message: Any = None,
) -> dict[str, Any]:
    """Build structured error for FAILED settle journal/usage (never for content).

    Always returns ``code`` + ``message``. When ``existing`` carries a ``context``
    dict (e.g. BYOK deconfigured), keep it so cold-load / remedy UI can act on it.
    """
    code: Any = None
    message: Any = None
    if isinstance(existing, dict):
        code = existing.get("code")
        message = existing.get("message")
    code = code or error_code or ErrorCode.PIPELINE_ERROR
    raw = message if message is not None else error_message
    text = str(raw).strip() if raw is not None else ""
    if not text:
        text = DEFAULT_FAILED_ERROR_MESSAGE
    out: dict[str, Any] = {"code": str(code), "message": text[:_RUN_ERROR_MESSAGE_CAP]}
    if isinstance(existing, dict):
        ctx = existing.get("context")
        if isinstance(ctx, dict):
            out["context"] = ctx
        et = existing.get("error_type")
        if isinstance(et, str) and et.strip():
            out["error_type"] = et.strip()
    return out


def _merge_run_error_into_journal_entries(
    entries: list[dict[str, Any]] | None,
    run_error: dict[str, Any],
    *,
    finish_reason: Any = None,
) -> list[dict[str, Any]]:
    """FAILED settle: durable ``turn_end`` must carry structured error.

    Progressive journals may omit ``turn_end`` or ship a partial ``error``. Merge
    before persist so cold-load cards see code/message; never drop existing fields
    (including ``context``) when completing a sparse error object.
    """
    base: list[dict[str, Any]] = [dict(e) for e in entries] if entries else []
    turn_end_idx: int | None = None
    for i in range(len(base) - 1, -1, -1):
        if (base[i].get("kind") or "") == KIND_TURN_END:
            turn_end_idx = i
            break

    if turn_end_idx is None:
        payload: dict[str, Any] = {"error": dict(run_error)}
        if finish_reason is not None:
            payload["finish_reason"] = finish_reason
        base.append({"kind": KIND_TURN_END, "payload": payload, "ts": None})
        return base

    entry = dict(base[turn_end_idx])
    payload = dict(entry.get("payload") or {})
    existing_err = payload.get("error")
    if not isinstance(existing_err, dict):
        payload["error"] = dict(run_error)
    else:
        merged = dict(existing_err)
        for key in ("code", "message"):
            cur = merged.get(key)
            missing = (
                not cur.strip()
                if isinstance(cur, str)
                else cur is None or cur == ""
            )
            if missing and run_error.get(key) is not None:
                merged[key] = run_error[key]
        if "context" not in merged and isinstance(run_error.get("context"), dict):
            merged["context"] = run_error["context"]
        if not (isinstance(merged.get("error_type"), str) and merged["error_type"].strip()):
            incoming_et = run_error.get("error_type")
            if isinstance(incoming_et, str) and incoming_et.strip():
                merged["error_type"] = incoming_et.strip()
        payload["error"] = merged
    if finish_reason is not None and not payload.get("finish_reason"):
        payload["finish_reason"] = finish_reason
    entry["payload"] = payload
    base[turn_end_idx] = entry
    return base


def _turn_end_error_fields(
    entries: list[dict[str, Any]] | None,
) -> tuple[str | None, str | None]:
    """``(error_code, error_type)`` from the last ``turn_end.error``; logs only."""
    if not entries:
        return None, None
    for i in range(len(entries) - 1, -1, -1):
        if (entries[i].get("kind") or "") != KIND_TURN_END:
            continue
        payload = entries[i].get("payload") or {}
        err = payload.get("error") if isinstance(payload, dict) else None
        if not isinstance(err, dict):
            return None, None
        code = err.get("code")
        et = err.get("error_type")
        code_s = str(code).strip() if code is not None else ""
        et_s = et.strip() if isinstance(et, str) else ""
        return (code_s or None, et_s or None)
    return None, None


def _usage_metadata(
    result: dict,
    *,
    status: str,
    extra: dict | None = None,
    duration_ms: int | None = None,
) -> dict:
    meta: dict[str, Any] = {"status": status}
    # Absent keys are not a zero meter. Re-pause / terminal resume without a new
    # CEO round omits them so a later merge cannot wipe the pause snapshot.
    for key in (
        "input_tokens",
        "output_tokens",
        "reasoning_tokens",
        "cache_hit_tokens",
        "cache_miss_tokens",
        "rounds",
    ):
        if key in result and result[key] is not None:
            meta[key] = int(result[key] or 0)
    finish = result.get("finish_reason")
    finish_value = getattr(finish, "value", finish)
    if finish_value is not None:
        meta["finish_reason"] = finish_value
    error_code = result.get("error_code")
    if error_code:
        meta["error_code"] = error_code
    collab = result.get("collab")
    if collab:
        meta["collab"] = collab
    outcome = coerce_produced_outcome(result.get("outcome"))
    if outcome is not None:
        meta["outcome"] = outcome
    # 回合用时：优先 result，其次 finalize 参数（与 turn_metrics / message_end 同锚）。
    dm = result.get("duration_ms", duration_ms)
    if dm is not None:
        meta["duration_ms"] = int(dm)
    gm = _positive_duration_ms(result.get("generation_ms"))
    if gm is not None:
        meta["generation_ms"] = gm
    ttft = _positive_duration_ms(result.get("ttft_ms"))
    if ttft is not None:
        meta["ttft_ms"] = ttft
    prompt_tokens = int(result.get("prompt_tokens", 0) or 0)
    if prompt_tokens > 0:
        # CEO's latest single-request prompt (window fill). Distinct from summed
        # ``input_tokens``. Same watermark compaction reads off turn_metrics.
        meta["last_prompt_tokens"] = prompt_tokens
    if extra:
        meta.update(extra)
    return meta


def _local_metrics_status(
    *,
    is_paused: bool,
    terminal_status: str,
    local_outcome: str | None,
) -> str:
    """Map local settle facts onto ``turn_metrics.status`` (ok|partial|paused|error)."""
    if is_paused:
        return "paused"
    if terminal_status == MESSAGE_STATUS_FAILED:
        return "error"
    if local_outcome in ("ok", "partial", "paused", "error"):
        return local_outcome
    return "ok"


def _local_metrics_error(run_error: object) -> str | None:
    if isinstance(run_error, dict):
        raw = run_error.get("message") or run_error.get("code")
        return str(raw)[:1000] if raw else None
    if run_error:
        return str(run_error)[:1000]
    return None


def _metrics_error_codes(
    *,
    run_error: object = None,
    result: dict[str, Any] | None = None,
    durable: list[dict[str, Any]] | None = None,
) -> tuple[str | None, str | None]:
    """``(error_code, error_type)`` for ``turn_metrics``; investigation only.

    Never invent a code. Prefer structured ``run_error``, then settle
    ``result``, then last ``turn_end.error`` on the journal.
    """

    def _code(raw: object) -> str | None:
        if raw is None:
            return None
        text = str(raw).strip()
        return text[:64] if text else None

    def _type(raw: object) -> str | None:
        if not isinstance(raw, str):
            return None
        text = raw.strip()
        return text[:128] if text else None

    code: str | None = None
    error_type: str | None = None
    if isinstance(run_error, dict):
        code = _code(run_error.get("code"))
        error_type = _type(run_error.get("error_type"))
    if result is not None:
        if not code:
            code = _code(result.get("error_code"))
        if not error_type:
            error_type = _type(result.get("error_type"))
        nested = result.get("error")
        if isinstance(nested, dict):
            if not code:
                code = _code(nested.get("code"))
            if not error_type:
                error_type = _type(nested.get("error_type"))
    if durable is not None and (not code or not error_type):
        jcode, jet = _turn_end_error_fields(durable)
        if not code:
            code = _code(jcode)
        if not error_type:
            error_type = _type(jet)
    return code, error_type


def _positive_duration_ms(*candidates: object) -> int | None:
    """First positive int among candidates; None if none (never invent 0)."""
    for raw in candidates:
        if raw is None:
            continue
        try:
            n = int(raw)
        except (TypeError, ValueError):
            continue
        if n > 0:
            return n
    return None


def _local_metrics_duration_ms(
    runs: dict | None,
    duration_ms: int | None = None,
) -> int:
    """Wall-clock for turn_metrics: first-class field, then runs; else 0."""
    return (
        _positive_duration_ms(
            duration_ms,
            runs.get("duration_ms") if isinstance(runs, dict) else None,
        )
        or 0
    )


def build_local_finalize_plan(cmd: LocalTurnFinalizeCommand) -> LocalFinalizePlan:
    """Normalize the command and derive every pre-DB value (pure)."""
    from agentcore.core.mentions import to_stored_agent_mentions
    from agentcore.workspace.attachments import to_stored_metadata

    origin = (cmd.origin or "").strip() or None
    execution_id = (cmd.execution_id or "").strip() or None
    harvest_kind = (cmd.harvest_kind or "").strip() or None
    user_usage: dict[str, Any] = {}
    if origin:
        user_usage["origin"] = origin
    if execution_id:
        user_usage["execution_id"] = execution_id
    if harvest_kind:
        user_usage["harvest_kind"] = harvest_kind
    stored_mentions = to_stored_agent_mentions(cmd.agent_mentions)
    stored_atts = to_stored_metadata(cmd.attachments) if cmd.attachments else None
    finish_value = cmd.finish_reason
    is_paused = finish_value == FinishReason.PAUSED.value
    is_incomplete = finish_value in _INCOMPLETE_FINISH
    skip_derived = finish_value in _SKIP_DERIVED_FINISH
    synthetic_user = _is_synthetic_local_user_message(cmd.user_message)
    dirty_umid_collision = bool(
        cmd.message_id and cmd.user_message_id and cmd.user_message_id == cmd.message_id
    )
    runs = cmd.runs
    raw_local_outcome = (
        coerce_produced_outcome(runs.get("outcome"))
        if finish_value == FinishReason.ERROR.value and isinstance(runs, dict)
        else None
    )
    terminal_status = project_message_status(
        finish_value,
        lane="local_writeback",
        outcome=raw_local_outcome,
        has_reply=bool((cmd.assistant_content or "").strip()),
    )
    content_to_write = (
        _incomplete_body(cmd.assistant_content) if is_incomplete else cmd.assistant_content
    )
    if is_incomplete and not content_to_write:
        filled = _compose_hardkill_harvest_empty_close(
            user_message=cmd.user_message,
            origin=origin,
            harvest_kind=harvest_kind,
        )
        if filled:
            content_to_write = filled
    wall_ms = _positive_duration_ms(
        cmd.duration_ms,
        runs.get("duration_ms") if isinstance(runs, dict) else None,
    )
    gen_ms = _positive_duration_ms(
        cmd.generation_ms,
        runs.get("generation_ms") if isinstance(runs, dict) else None,
    )
    ttft = _positive_duration_ms(
        cmd.ttft_ms,
        runs.get("ttft_ms") if isinstance(runs, dict) else None,
    )
    local_outcome = coerce_produced_outcome(cmd.outcome)
    if local_outcome is None and isinstance(runs, dict):
        local_outcome = coerce_produced_outcome(runs.get("outcome"))
    settle: dict[str, Any] = {
        "input_tokens": cmd.input_tokens,
        "output_tokens": cmd.output_tokens,
        "reasoning_tokens": cmd.reasoning_tokens,
        "cache_hit_tokens": cmd.cache_hit_tokens,
        "cache_miss_tokens": cmd.cache_miss_tokens,
        "rounds": cmd.rounds,
        "prompt_tokens": cmd.prompt_tokens,
    }
    if finish_value is not None:
        settle["finish_reason"] = finish_value
    elif is_incomplete:
        settle["finish_reason"] = FinishReason.CANCELLED.value
    if cmd.error_code:
        settle["error_code"] = cmd.error_code
    if cmd.collab:
        settle["collab"] = cmd.collab
    if local_outcome is not None:
        settle["outcome"] = local_outcome
    if wall_ms is not None:
        settle["duration_ms"] = wall_ms
    if gen_ms is not None:
        settle["generation_ms"] = gen_ms
    if ttft is not None:
        settle["ttft_ms"] = ttft
    extra: dict[str, Any] = {"paused": bool(is_paused)}
    if not is_paused and is_incomplete:
        extra["incomplete"] = True
    run_error = runs.get("error") if isinstance(runs, dict) else None
    runs_for_journal = runs
    if terminal_status == MESSAGE_STATUS_FAILED:
        run_error = _ensure_structured_run_error(
            existing=run_error if isinstance(run_error, dict) else None,
            error_code=(
                run_error.get("code") if isinstance(run_error, dict) else None
            ),
            error_message=(
                run_error.get("message") if isinstance(run_error, dict) else None
            ),
        )
        extra["error_code"] = run_error["code"]
        extra["error"] = run_error
        # Ensure journal projection carries structured error even when the
        # client omitted ``runs.error`` on an ERROR finish.
        if isinstance(runs, dict):
            runs_for_journal = {**runs, "error": run_error}
        else:
            runs_for_journal = {
                "finish_reason": finish_value,
                "error": run_error,
            }
    elif isinstance(run_error, dict):
        err_code = run_error.get("code")
        if err_code:
            extra["error_code"] = err_code
        if err_code or run_error.get("message"):
            extra["error"] = run_error
    usage_metadata = _usage_metadata(settle, status=terminal_status, extra=extra)
    return LocalFinalizePlan(
        origin=origin,
        execution_id=execution_id,
        harvest_kind=harvest_kind,
        user_usage=user_usage,
        stored_mentions=stored_mentions,
        stored_atts=stored_atts,
        finish_value=finish_value,
        is_paused=is_paused,
        is_incomplete=is_incomplete,
        skip_derived=skip_derived,
        synthetic_user=synthetic_user,
        dirty_umid_collision=dirty_umid_collision,
        terminal_status=terminal_status,
        content_to_write=content_to_write,
        settle=settle,
        extra=extra,
        run_error=run_error,
        runs_for_journal=runs_for_journal,
        usage_metadata=usage_metadata,
        local_outcome=local_outcome,
    )


def should_settle_turn(
    cmd: LocalTurnFinalizeCommand,
    plan: LocalFinalizePlan,
    existing_assistant: Any | None,
) -> bool:
    """Single expression for whether the assistant row must be settled."""
    has_process_state = bool(
        (isinstance(cmd.runs, dict) and bool(cmd.runs))
        or (isinstance(cmd.journal, list) and len(cmd.journal) > 0)
    )
    existing_usage = (
        (getattr(existing_assistant, "usage", None) or {})
        if existing_assistant is not None
        else {}
    )
    has_open_assistant = bool(
        existing_assistant is not None
        and (
            existing_usage.get("status") == MESSAGE_STATUS_RUNNING
            or bool(existing_usage.get("paused"))
        )
    )
    return bool(
        cmd.message_id
        and (
            plan.content_to_write
            or plan.is_paused
            or plan.is_incomplete
            or plan.terminal_status == MESSAGE_STATUS_FAILED
            or has_process_state
            or has_open_assistant
        )
    )


def merge_content(
    existing_content: str | None,
    content_to_write: str,
    terminal_status: str,
) -> str:
    """D7 content merge + FAILED visibility gate."""
    content = pick_merged_content(
        existing_content,
        content_to_write,
        incoming_status=terminal_status,
    )
    if terminal_status == MESSAGE_STATUS_FAILED:
        content = visible_failed_assistant_content(content=content)
    return content


def build_durable_journal(
    cmd: LocalTurnFinalizeCommand,
    plan: LocalFinalizePlan,
) -> list[dict[str, Any]] | None:
    """Pick progressive journal / display projection, then apply FAILED + incomplete closers."""
    if isinstance(cmd.journal, list) and cmd.journal:
        durable: list[dict[str, Any]] | None = cmd.journal
    elif plan.runs_for_journal is not None:
        durable = journal_entries_from_display_runs(plan.runs_for_journal)
    else:
        durable = None
    if plan.terminal_status == MESSAGE_STATUS_FAILED and isinstance(plan.run_error, dict):
        durable = _merge_run_error_into_journal_entries(
            durable,
            plan.run_error,
            finish_reason=plan.finish_value,
        )
    if plan.is_incomplete:
        durable = ensure_turn_end(
            durable,
            plan.finish_value or FinishReason.CANCELLED.value,
        )
    return durable
