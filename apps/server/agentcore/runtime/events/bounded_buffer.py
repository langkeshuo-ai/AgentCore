"""Bounded FIFO frame buffer with drop-oldest-fluency shedding.

Extracted from ``runtime.events.sink`` so the sink module stays under the
runtime line ceiling; ``sink`` re-exports :class:`BoundedFrameBuffer`.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Callable


class BoundedFrameBuffer[T]:
    """Bounded FIFO buffer that sheds the oldest non-keep frame when full.

    Producers stay synchronous (``emit`` must not await), so :meth:`push` mutates
    the deque directly and wakes a waiting :meth:`pop` through an
    :class:`asyncio.Condition`. :meth:`close` marks end-of-stream: buffered frames
    still drain in FIFO order, then :meth:`pop` returns ``None``.
    """

    __slots__ = (
        "_buf",
        "_closed",
        "_cond",
        "_keep",
        "_maxsize",
        "_notify_task",
        "_waiters",
    )

    def __init__(self, maxsize: int, *, keep: Callable[[T], bool]) -> None:
        if maxsize < 1:
            raise ValueError("maxsize must be >= 1")
        self._maxsize = maxsize
        self._keep = keep
        self._buf: deque[T] = deque()
        self._closed = False
        self._cond = asyncio.Condition()
        self._waiters = 0
        self._notify_task: asyncio.Task[None] | None = None

    def __len__(self) -> int:
        return len(self._buf)

    def push(self, frame: T) -> bool:
        """Append ``frame``; shed the oldest non-keep frame when full.

        Returns True iff nothing was shed. False when the oldest fluency frame
        was evicted, an incoming fluency frame was refused (buffer is all keep),
        or the oldest keep frame was evicted for an incoming keep frame.
        """
        if self._closed:
            return False
        if len(self._buf) < self._maxsize:
            self._buf.append(frame)
            self._wake()
            return True
        for index, existing in enumerate(self._buf):
            if not self._keep(existing):
                del self._buf[index]
                self._buf.append(frame)
                self._wake()
                return False
        if self._keep(frame):
            self._buf.popleft()
            self._buf.append(frame)
            self._wake()
        return False

    def drain(self) -> list[T]:
        """Remove and return every buffered frame in FIFO order."""
        frames = list(self._buf)
        self._buf.clear()
        return frames

    def close(self) -> None:
        """Mark end-of-stream; buffered frames still drain, then ``pop`` → None."""
        if self._closed:
            return
        self._closed = True
        self._wake()

    async def pop(self) -> T | None:
        """Next buffered frame in FIFO order, or None once closed and drained."""
        async with self._cond:
            while not self._buf and not self._closed:
                self._waiters += 1
                try:
                    await self._cond.wait()
                finally:
                    self._waiters -= 1
            if self._buf:
                return self._buf.popleft()
            return None

    def _wake(self) -> None:
        if self._waiters == 0:
            return
        if self._notify_task is not None and not self._notify_task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task = loop.create_task(self._notify())
        self._notify_task = task
        task.add_done_callback(self._clear_notify_task)

    def _clear_notify_task(self, task: asyncio.Task[None]) -> None:
        if self._notify_task is task:
            self._notify_task = None

    async def _notify(self) -> None:
        async with self._cond:
            self._cond.notify_all()
