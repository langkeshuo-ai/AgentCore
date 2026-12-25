"""Local→云 handoff: snapshot / dispatch a cloud job / list / diff / apply (P2e)."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from fastapi import APIRouter, Depends

from agentcore.api.dependencies import (
    AuthUser,
    get_conversation_repo,
    get_cost_event_repo,
    get_db,
    get_handoff_job_repo,
)
from agentcore.api.schemas import (
    ApplyHandoffRequest,
    DispatchHandoffRequest,
    HandoffDiffResponse,
    HandoffFileChange,
    HandoffJobListResponse,
    HandoffJobSummary,
)
from agentcore.core.error_codes import ErrorCode
from agentcore.core.errors import ConflictError, NotFoundError, ValidationError
from agentcore.core.logging import get_logger

from ._helpers import _get_owned_conversation, _require_owned_conversation

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from agentcore.db.repositories import (
        ConversationRepository,
        CostEventRepository,
        HandoffJobRepository,
    )
    from agentcore.runtime.events import EventSink
    from agentcore.workspace.handoff_apply import ApplySelection
    from agentcore.workspace.locate import LocalBinding

router = APIRouter(prefix="/conversations", tags=["conversations"])

logger = get_logger(__name__)


async def reclaim_after_apply(**kwargs):
    from agentcore.workspace.handoff_reclaim import reclaim_after_apply as _impl

    return await _impl(**kwargs)


def build_workspace(**kwargs):
    from agentcore.workspace.locate import build_workspace as _impl

    return _impl(**kwargs)


async def apply_handoff(**kwargs):
    from agentcore.workspace.handoff_apply import apply_handoff as _impl

    return await _impl(**kwargs)


# Terminal statuses where Diff may still be read while snapshots remain.
_DIFFABLE = frozenset({"succeeded", "applied", "discarded"})
# Open for apply / discard of a successful result.
_APPLYABLE = frozenset({"succeeded"})
# Open for discard (completed run, result wanted or not).
_DISCARDABLE = frozenset({"succeeded", "failed"})


async def _run_handoff(
    *,
    user_id: str,
    folder_id: str | None,
    conversation_id: str,
    binding: LocalBinding,
    sink: EventSink,
) -> None:
    """Drive a local→云 handoff snapshot to completion over its SSE sink (P2e / e1).

    Mirrors ``stream_chat``'s shape: the ARCHIVE op is emitted on ``sink`` (the
    bound desktop fulfils it via the ops resolve endpoint), and on success a
    ``handoff_snapshot_done`` carrying the new snapshot id is emitted before the
    stream closes. Any failure is surfaced as an inline ``error`` event (never an
    unhandled crash on this detached task), so the client always learns the outcome.
    """
    from agentcore.runtime.events import error_event, handoff_snapshot_done
    from agentcore.workspace.handoff import snapshot_local

    try:
        ref = await snapshot_local(
            user_id=user_id,
            folder_id=folder_id,
            conversation_id=conversation_id,
            binding=binding,
            sink=sink,
        )
        sink.emit(
            handoff_snapshot_done(
                snapshot_id=ref.snapshot_id,
                conversation_id=conversation_id,
                size_bytes=ref.size_bytes,
            )
        )
    except Exception as e:
        logger.warning("handoff.failed", conversation_id=conversation_id, error=str(e))
        sink.emit(error_event(ErrorCode.HANDOFF_FAILED, str(e)))
    finally:
        if not sink._closed:
            sink.close(reason="handoff_archive_finally")


@router.post("/{conversation_id}/workspace/handoff")
async def handoff_local_workspace(
    conversation_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
    session: AsyncSession = Depends(get_db),
):
    """Snapshot a local-mode workspace to the cloud over the channel (双模式工作区 P2e / e1).

    Local-mode files live on the user's machine, so the post-turn OSS backup skips
    them; this is the explicit, on-demand 本地→云 snapshot (§四). Streams SSE: a
    ``workspace_op_required`` (the ARCHIVE op) the bound desktop fulfils, then a
    ``handoff_snapshot_done`` carrying the new snapshot id (it lands in the same
    snapshot list / restore / download as cloud-mode versions). 422 when the
    conversation is not in local mode — a cloud workspace already snapshots itself,
    and there is nothing on the user's disk to fetch.

    Binding resolution matches turn routing (``resolve_local_binding``): project
    chats inherit the folder bind; 裸聊 uses ``local_root_id`` or container root.
    """
    from agentcore.api.sse import sse_response
    from agentcore.conversation.common import resolve_local_binding
    from agentcore.runtime.events import EventSink

    conv = await _get_owned_conversation(conversation_id, user.user_id, conv_repo)
    binding = await resolve_local_binding(session, conv)
    if binding is None:
        raise ValidationError("该对话不是本地模式")

    sink = EventSink()
    task = asyncio.create_task(
        _run_handoff(
            user_id=user.user_id,
            # Handoff base snapshots are keyed by source conversation (not the
            # project folder), so they never collide with cloud project snapshots.
            folder_id=None,
            conversation_id=conversation_id,
            binding=binding,
            sink=sink,
        )
    )
    return sse_response(sink, producer=task)


@router.post("/{conversation_id}/workspace/handoff/dispatch")
async def dispatch_handoff_job(
    conversation_id: str,
    body: DispatchHandoffRequest,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
    cost_repo: CostEventRepository = Depends(get_cost_event_repo),
    session: AsyncSession = Depends(get_db),
):
    """Hand a task off to a cloud team seeded from the local workspace (P2e / e2).

    The 本地→云 交接 (§四): snapshot the user's local files, then run an Agent team on
    that snapshot in the cloud — autonomously, in the background — so a parallel team
    is not bottlenecked by the single desktop channel. Streams SSE: a
    ``workspace_op_required`` (the ARCHIVE op) the bound desktop fulfils, then a
    ``handoff_job_started`` carrying the job id; the cloud run continues detached
    after the stream closes (poll ``GET …/handoff/jobs`` for its status). 422 when
    the conversation is not in local mode (nothing local to hand off).

    Binding resolution matches turn routing (``resolve_local_binding``).
    Gated like ``send_message`` (it spends tokens): rate limit → ownership → quota.
    """
    from agentcore.api.sse import sse_response
    from agentcore.conversation.common import resolve_local_binding
    from agentcore.conversation.quota import QuotaLimits, enforce_quota
    from agentcore.conversation.rate_limit import enforce_user_message_rate_limit
    from agentcore.conversation.service import dispatch_handoff
    from agentcore.runtime.events import EventSink

    await enforce_user_message_rate_limit(user.user_id)
    conv = await _get_owned_conversation(conversation_id, user.user_id, conv_repo)
    await enforce_quota(cost_repo, user.user_id, limits=QuotaLimits.for_user(user))

    binding = await resolve_local_binding(session, conv)
    if binding is None:
        raise ValidationError("该对话不是本地模式")

    sink = EventSink()
    task = asyncio.create_task(
        dispatch_handoff(
            conversation_id=conversation_id,
            user_id=user.user_id,
            # Base snapshot keyed by source conversation (see handoff snapshot).
            folder_id=None,
            binding=binding,
            task=body.task,
            sink=sink,
        )
    )
    return sse_response(sink, producer=task)


@router.get("/{conversation_id}/handoff/jobs", response_model=HandoffJobListResponse)
async def list_handoff_jobs(
    conversation_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
    job_repo: HandoffJobRepository = Depends(get_handoff_job_repo),
):
    """A conversation's local→云 handoff jobs, newest first (双模式工作区 P2e / e2).

    Backs the client's job badge / PR list: poll this to learn when a dispatched
    cloud run finishes (status succeeded / failed). 404 if the conversation is not
    owned.
    """
    await _require_owned_conversation(conversation_id, user.user_id, conv_repo)
    jobs = await job_repo.list_for_source(conversation_id, user_id=user.user_id)
    data = [HandoffJobSummary.model_validate(j) for j in jobs]
    return HandoffJobListResponse(data=data, total=len(data))


@router.get("/{conversation_id}/handoff/jobs/{job_id}", response_model=HandoffJobSummary)
async def get_handoff_job(
    conversation_id: str,
    job_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
    job_repo: HandoffJobRepository = Depends(get_handoff_job_repo),
):
    """One handoff job's status + result snapshots (双模式工作区 P2e / e2).

    404 if the conversation is not owned, or the job is unknown / belongs to a
    different source conversation.
    """
    await _require_owned_conversation(conversation_id, user.user_id, conv_repo)
    job = await job_repo.get_by_id(job_id, user_id=user.user_id)
    if job is None or job.source_conversation_id != conversation_id:
        raise NotFoundError("交接任务不存在")
    return HandoffJobSummary.model_validate(job)


@router.get(
    "/{conversation_id}/handoff/jobs/{job_id}/diff",
    response_model=HandoffDiffResponse,
)
async def get_handoff_job_diff(
    conversation_id: str,
    job_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
    job_repo: HandoffJobRepository = Depends(get_handoff_job_repo),
):
    """A finished handoff's result diff — the change set for the local apply (P2e / e3).

    Compares the team's result snapshot against the base it ran on and returns the
    per-file change set (added / modified / deleted) the desktop replays onto the
    user's local files; each entry carries the base hash for the client's three-way
    conflict check (clean / already-applied / conflict). 404 if the conversation is
    not owned or the job is unknown / from another source conversation; 409 while the
    job has not succeeded yet (no result to diff).
    """
    await _require_owned_conversation(conversation_id, user.user_id, conv_repo)
    job = await job_repo.get_by_id(job_id, user_id=user.user_id)
    if job is None or job.source_conversation_id != conversation_id:
        raise NotFoundError("交接任务不存在")
    if job.status not in _DIFFABLE or not job.result_snapshot_id:
        raise ConflictError("交接任务尚未产出结果")
    from agentcore.storage import SnapshotNotFound
    from agentcore.workspace.handoff_diff import compute_handoff_diff

    try:
        changes = await compute_handoff_diff(
            user_id=user.user_id,
            source_folder_id=None,
            source_conversation_id=conversation_id,
            base_snapshot_id=job.base_snapshot_id,
            job_conversation_id=job.job_conversation_id,
            result_snapshot_id=job.result_snapshot_id,
        )
    except SnapshotNotFound as e:
        raise NotFoundError("交接快照不存在") from e
    data = [HandoffFileChange.model_validate(c) for c in changes]
    return HandoffDiffResponse(
        job_id=job.id,
        data=data,
        total=len(data),
        added=sum(1 for c in data if c.change_type == "added"),
        modified=sum(1 for c in data if c.change_type == "modified"),
        deleted=sum(1 for c in data if c.change_type == "deleted"),
    )


async def _run_apply(
    *,
    user_id: str,
    source_folder_id: str | None,
    source_conversation_id: str,
    job_id: str,
    job_conversation_id: str,
    base_snapshot_id: str,
    result_snapshot_id: str,
    binding: LocalBinding,
    selections: list[ApplySelection],
    sink: EventSink,
) -> None:
    """Drive a handoff result apply to completion over its SSE sink (P2e / e3).

    Builds the desktop-backed ``LocalWorkspace`` over this stream, then replays the
    accepted changes onto the user's machine (WRITE_BYTES / DELETE the bound desktop
    fulfils). On success a ``handoff_apply_done`` carrying the per-file outcomes is
    emitted before the stream closes; a missing snapshot or any failure surfaces as
    an inline ``error`` event (never an unhandled crash on this detached task).

    After a successful apply pass the job is marked ``applied`` and the cloud host
    is soft-deleted (§7.6 结束可收) — soft-delete only; hard purge waits retention.
    """
    from agentcore.folders.placement import resolve_folder_placement
    from agentcore.runtime.events import error_event, handoff_apply_done
    from agentcore.storage import SnapshotNotFound

    try:
        backend = build_workspace(
            user_id=user_id,
            folder_id=source_folder_id,
            folder_rel_path=(await resolve_folder_placement(source_folder_id)).rel_path,
            conversation_id=source_conversation_id,
            sink=sink,
            local_binding=binding,
        )
        outcomes = await apply_handoff(
            backend=backend,
            user_id=user_id,
            source_folder_id=source_folder_id,
            source_conversation_id=source_conversation_id,
            base_snapshot_id=base_snapshot_id,
            job_conversation_id=job_conversation_id,
            result_snapshot_id=result_snapshot_id,
            selections=selections,
        )
        try:
            await reclaim_after_apply(
                job_id=job_id,
                user_id=user_id,
                job_conversation_id=job_conversation_id,
            )
        except Exception as e:
            # Apply already landed locally — reclaim is best-effort; do not fail the
            # SSE done event (client already has the merge). Retention will age later.
            logger.warning(
                "handoff.reclaim_after_apply_failed",
                job_id=job_id,
                error=str(e),
            )
        sink.emit(
            handoff_apply_done(
                job_id=job_id,
                conversation_id=source_conversation_id,
                results=[o.to_dict() for o in outcomes],
            )
        )
    except SnapshotNotFound as e:
        logger.warning(
            "handoff.apply_snapshot_missing",
            conversation_id=source_conversation_id,
            error=str(e),
        )
        sink.emit(error_event(ErrorCode.HANDOFF_SNAPSHOT_NOT_FOUND, str(e)))
    except Exception as e:
        logger.warning(
            "handoff.apply_failed",
            conversation_id=source_conversation_id,
            error=str(e),
        )
        sink.emit(error_event(ErrorCode.HANDOFF_APPLY_FAILED, str(e)))
    finally:
        if not sink._closed:
            sink.close(reason="handoff_apply_finally")


@router.post("/{conversation_id}/handoff/jobs/{job_id}/apply")
async def apply_handoff_job(
    conversation_id: str,
    job_id: str,
    body: ApplyHandoffRequest,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
    job_repo: HandoffJobRepository = Depends(get_handoff_job_repo),
    session: AsyncSession = Depends(get_db),
):
    """Apply a finished handoff's selected changes back to the local workspace (P2e / e3).

    The last leg of the 本地→云 round trip: the user's per-file decisions (take cloud /
    keep local, with the locally-observed hash) are replayed onto their machine over
    the channel. Streams SSE: ``workspace_op_required`` (WRITE_BYTES / DELETE) the
    bound desktop fulfils, then a ``handoff_apply_done`` with the per-file outcomes.
    The conflict gate is server-authoritative — a file that diverged locally since the
    base is refused (status ``conflict``) unless its selection ``force``\\s it.

    On a successful apply pass the job becomes ``applied`` and the cloud host enters
    soft-delete reclaim (§7.6) — not an immediate destroy.

    Binding resolution matches turn routing (``resolve_local_binding``).
    404 if the conversation is not owned or the job is unknown / from another source;
    409 while the job has not succeeded yet, or after applied/discarded; 422 when the
    conversation is not in local mode (nothing local to apply onto).
    """
    from agentcore.api.sse import sse_response
    from agentcore.conversation.common import resolve_local_binding
    from agentcore.runtime.events import EventSink
    from agentcore.workspace.handoff_apply import ApplySelection

    conv = await _get_owned_conversation(conversation_id, user.user_id, conv_repo)
    job = await job_repo.get_by_id(job_id, user_id=user.user_id)
    if job is None or job.source_conversation_id != conversation_id:
        raise NotFoundError("交接任务不存在")
    if job.status == "applied":
        raise ConflictError("交接任务已合回")
    if job.status == "discarded":
        raise ConflictError("交接任务已丢弃")
    if job.status not in _APPLYABLE or not job.result_snapshot_id:
        raise ConflictError("交接任务尚未产出结果")

    binding = await resolve_local_binding(session, conv)
    if binding is None:
        raise ValidationError("该对话不是本地模式")

    selections = [
        ApplySelection(path=s.path, decision=s.decision, local_sha=s.local_sha, force=s.force)
        for s in body.selections
    ]
    sink = EventSink()
    task = asyncio.create_task(
        _run_apply(
            user_id=user.user_id,
            source_folder_id=None,
            source_conversation_id=conversation_id,
            job_id=job.id,
            job_conversation_id=job.job_conversation_id,
            base_snapshot_id=job.base_snapshot_id,
            result_snapshot_id=job.result_snapshot_id,
            binding=binding,
            selections=selections,
            sink=sink,
        )
    )
    return sse_response(sink, producer=task)


@router.post(
    "/{conversation_id}/handoff/jobs/{job_id}/discard",
    response_model=HandoffJobSummary,
)
async def discard_handoff_job(
    conversation_id: str,
    job_id: str,
    user: AuthUser,
    conv_repo: ConversationRepository = Depends(get_conversation_repo),
    job_repo: HandoffJobRepository = Depends(get_handoff_job_repo),
):
    """Abandon a finished handoff's cloud replica without applying (§7.6 结束可收).

    Marks the job ``discarded`` and soft-deletes the hidden job host so retention
    can reclaim it. Succeeded (未合回) and failed jobs may be discarded; already
    discarded is idempotent. 409 if the job is still running / pending, or already
    applied. Diff may still work until retention hard-purges snapshots.

    Uses the request-scoped repos (not a detached session) so the status write and
    host soft-delete share the same DB binding as list/get.
    """
    await _require_owned_conversation(conversation_id, user.user_id, conv_repo)
    job = await job_repo.get_by_id(job_id, user_id=user.user_id)
    if job is None or job.source_conversation_id != conversation_id:
        raise NotFoundError("交接任务不存在")
    if job.status == "applied":
        raise ConflictError("交接任务已合回，无法丢弃")
    if job.status == "discarded":
        return HandoffJobSummary.model_validate(job)
    if job.status not in _DISCARDABLE:
        raise ConflictError("交接任务尚未结束，无法丢弃")

    host_id = job.job_conversation_id
    ok = await job_repo.mark_discarded(job.id)
    if not ok:
        # Race: another request applied/discarded between the check and update.
        job = await job_repo.get_by_id(job_id, user_id=user.user_id)
        if job is None or job.source_conversation_id != conversation_id:
            raise NotFoundError("交接任务不存在")
        if job.status == "applied":
            raise ConflictError("交接任务已合回，无法丢弃")
        if job.status == "discarded":
            return HandoffJobSummary.model_validate(job)
        raise ConflictError("交接任务尚未结束，无法丢弃")

    # Best-effort: host may already be gone / never persisted in thin seeds.
    await conv_repo.soft_delete(host_id, user_id=user.user_id)

    job = await job_repo.get_by_id(job_id, user_id=user.user_id)
    if job is None:
        raise NotFoundError("交接任务不存在")
    return HandoffJobSummary.model_validate(job)
