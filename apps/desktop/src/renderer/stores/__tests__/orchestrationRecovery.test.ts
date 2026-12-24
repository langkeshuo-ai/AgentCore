import { beforeEach, describe, expect, it } from "vitest";
import {
  orchestrationRecoveryKey,
  useOrchestrationRecoveryStore,
} from "../orchestrationRecovery";

beforeEach(() => {
  useOrchestrationRecoveryStore.setState({ byKey: {} });
});

describe("orchestrationRecovery store", () => {
  it("begin marks busy and rejects a second click (防重复)", () => {
    const store = useOrchestrationRecoveryStore.getState();
    const key = orchestrationRecoveryKey("conv-1", "u1");
    expect(store.begin(key, "retry")).toBe(true);
    expect(useOrchestrationRecoveryStore.getState().byKey[key]).toEqual({
      busy: "retry",
      error: null,
    });
    expect(store.begin(key, "continue")).toBe(false);
    expect(useOrchestrationRecoveryStore.getState().byKey[key]?.busy).toBe(
      "retry",
    );
  });

  it("finish with no error clears the entry", () => {
    const store = useOrchestrationRecoveryStore.getState();
    const key = orchestrationRecoveryKey("conv-1", "u1");
    store.begin(key, "retry");
    store.finish(key, null);
    expect(useOrchestrationRecoveryStore.getState().byKey[key]).toBeUndefined();
  });

  it("finish with error clears busy and keeps the failure hint", () => {
    const store = useOrchestrationRecoveryStore.getState();
    const key = orchestrationRecoveryKey("conv-1", "u1");
    store.begin(key, "continue");
    store.finish(key, "网络中断，请重试。");
    expect(useOrchestrationRecoveryStore.getState().byKey[key]).toEqual({
      busy: null,
      error: "网络中断，请重试。",
    });
  });

  it("begin clears a previous failure hint", () => {
    const store = useOrchestrationRecoveryStore.getState();
    const key = orchestrationRecoveryKey("conv-1", "u1");
    store.begin(key, "retry");
    store.finish(key, "失败");
    expect(store.begin(key, "retry")).toBe(true);
    expect(useOrchestrationRecoveryStore.getState().byKey[key]).toEqual({
      busy: "retry",
      error: null,
    });
  });

  it("clearConversation drops only that conversation's entries", () => {
    const store = useOrchestrationRecoveryStore.getState();
    const a = orchestrationRecoveryKey("conv-1", "u1");
    const b = orchestrationRecoveryKey("conv-2", "u2");
    store.begin(a, "retry");
    store.begin(b, "continue");
    store.clearConversation("conv-1");
    const byKey = useOrchestrationRecoveryStore.getState().byKey;
    expect(byKey[a]).toBeUndefined();
    expect(byKey[b]?.busy).toBe("continue");
  });
});
