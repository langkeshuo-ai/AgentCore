// @vitest-environment jsdom

import {
  invalidateTurnAudit,
  resetTurnAuditCacheForTests,
  useTurnAudit,
} from "@/hooks/useTurnAudit";
import { fetchTurnAudit } from "@/services/audit";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/preview", () => ({ isWebPreview: vi.fn(() => false) }));
vi.mock("@/services/audit", () => ({ fetchTurnAudit: vi.fn() }));

beforeEach(() => {
  resetTurnAuditCacheForTests();
  vi.mocked(fetchTurnAudit).mockReset();
});

function deferredAudit() {
  let resolve!: (data: Awaited<ReturnType<typeof fetchTurnAudit>>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Awaited<ReturnType<typeof fetchTurnAudit>>>(
    (yes, no) => {
      resolve = yes;
      reject = no;
    },
  );
  return { promise, resolve, reject };
}

describe("useTurnAudit", () => {
  it("does not expose another conversation's late response for the same message", async () => {
    const old = deferredAudit();
    const next = deferredAudit();
    vi.mocked(fetchTurnAudit)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(next.promise);
    const { result, rerender } = renderHook(
      ({ owner }) => useTurnAudit(owner, "msg-1"),
      { initialProps: { owner: "conv-a" } },
    );
    rerender({ owner: "conv-b" });
    await act(async () => {
      old.resolve({ data: [], total: 1 });
    });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => {
      next.resolve({ data: [], total: 2 });
    });
    expect(result.current.data?.total).toBe(2);
  });

  it.each(["success", "error"])(
    "ignores invalidated old %s after a fresh audit has loaded",
    async (outcome) => {
      const old = deferredAudit();
      const next = deferredAudit();
      vi.mocked(fetchTurnAudit)
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(next.promise);
      const { result } = renderHook(() => useTurnAudit("conv-1", "msg-1"));
      act(() => {
        invalidateTurnAudit("conv-1", "msg-1");
      });
      await act(async () => {
        next.resolve({ data: [], total: 2 });
      });
      await act(async () => {
        if (outcome === "success") old.resolve({ data: [], total: 1 });
        else old.reject(new Error("stale failure"));
      });
      expect(result.current.data?.total).toBe(2);
      expect(result.current.error).toBeNull();
    },
  );

  it("keeps a fresh request deduped after the invalidated request settles", async () => {
    const old = deferredAudit();
    const next = deferredAudit();
    vi.mocked(fetchTurnAudit)
      .mockReturnValue(next.promise)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(next.promise);
    const { result } = renderHook(() => useTurnAudit("conv-1", "msg-1"));
    act(() => {
      invalidateTurnAudit("conv-1", "msg-1");
    });
    await act(async () => {
      old.resolve({ data: [], total: 1 });
    });
    renderHook(() => useTurnAudit("conv-1", "msg-1"));
    expect(fetchTurnAudit).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => {
      next.resolve({ data: [], total: 2 });
    });
  });

  it("loads audit with include_causal once per turn", async () => {
    vi.mocked(fetchTurnAudit).mockResolvedValue({ data: [], total: 0 });
    const { result } = renderHook(() => useTurnAudit("conv-1", "msg-1"));
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(fetchTurnAudit).toHaveBeenCalledTimes(1);
    expect(fetchTurnAudit).toHaveBeenCalledWith("conv-1", "msg-1", {
      includeCausal: true,
    });
  });

  it("dedupes concurrent subscribers", async () => {
    vi.mocked(fetchTurnAudit).mockResolvedValue({ data: [], total: 0 });
    renderHook(() => useTurnAudit("conv-1", "msg-1"));
    renderHook(() => useTurnAudit("conv-1", "msg-1"));
    await waitFor(() => {
      expect(fetchTurnAudit).toHaveBeenCalledTimes(1);
    });
  });

  it("invalidateTurnAudit refetches", async () => {
    vi.mocked(fetchTurnAudit).mockResolvedValue({ data: [], total: 0 });
    const { result } = renderHook(() => useTurnAudit("conv-1", "msg-1"));
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    act(() => {
      invalidateTurnAudit("conv-1", "msg-1");
    });
    await waitFor(() => {
      expect(fetchTurnAudit).toHaveBeenCalledTimes(2);
    });
  });
});
