"""Process-wide LLM concurrency admission gate.

``engine_max_parallel_delegations`` bounds one run tree; it does not bound how
many run trees (conversations, background jobs, debate branches) hit the same
upstream provider at once. This gate adds an optional process-wide ceiling in
front of every leaf ``complete`` / ``stream`` call. ``0`` keeps the historical
unbounded behavior; a positive value queues callers on a shared asyncio
semaphore and releases the slot when the call finishes, fails, or is cancelled.

The semaphore is per running event loop so tests / worker loops never share a
loop-bound primitive. Settings are read lazily on each call, matching the
``runs.concurrency`` posture (no settings import at module load).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

_loop_gates: dict[int, tuple[asyncio.AbstractEventLoop, int, asyncio.Semaphore]] = {}


def configured_global_limit() -> int:
    """Configured process-wide LLM concurrency ceiling; ``0`` means disabled."""
    try:
        from agentcore.config import settings

        return max(0, int(settings.engine_max_global_llm_concurrency))
    except Exception:  # noqa: BLE001 — settings optional in unit stubs
        return 0


def _gate_for(limit: int) -> asyncio.Semaphore | None:
    if limit <= 0:
        return None
    loop = asyncio.get_running_loop()
    key = id(loop)
    entry = _loop_gates.get(key)
    if entry is None or entry[0] is not loop or entry[1] != limit:
        semaphore = asyncio.Semaphore(limit)
        _loop_gates[key] = (loop, limit, semaphore)
        return semaphore
    return entry[2]


async def acquire_llm_slot() -> asyncio.Semaphore | None:
    """Acquire one process-wide slot; returns the semaphore to release, or ``None``."""
    semaphore = _gate_for(configured_global_limit())
    if semaphore is not None:
        await semaphore.acquire()
    return semaphore


def release_llm_slot(semaphore: asyncio.Semaphore | None) -> None:
    """Release a slot returned by :func:`acquire_llm_slot`."""
    if semaphore is not None:
        semaphore.release()


@asynccontextmanager
async def llm_admission_slot() -> AsyncIterator[None]:
    """Hold one process-wide LLM slot for the duration of the block."""
    semaphore = await acquire_llm_slot()
    try:
        yield
    finally:
        release_llm_slot(semaphore)


def reset_llm_admission_gate() -> None:
    """Tests only: drop cached per-loop semaphores."""
    _loop_gates.clear()
