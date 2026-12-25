import { describe, expect, it } from "vitest";
import {
  type TurnOutcomeInput,
  arbitrateTurnOutcome,
  orchestrationFailureFor,
} from "../turnOutcome";

function failedRun(
  overrides: Partial<NonNullable<TurnOutcomeInput["runs"]>[number]> = {},
) {
  return {
    id: "r1",
    status: "failed",
    error: "工具超时",
    productLanded: false,
    ...overrides,
  };
}

describe("orchestrationFailureFor", () => {
  it("identifies team-graph failed runs (error outcome)", () => {
    const o = arbitrateTurnOutcome({
      content: "",
      hasTeamStrip: true,
      executionStatus: "failed",
      runs: [failedRun()],
    });
    expect(o.kind).toBe("error");
    expect(o.showOrchestrationRecovery).toBe(true);
    expect(
      orchestrationFailureFor({
        outcome: o,
        hasTeamStrip: true,
        executionStatus: "failed",
        runs: [failedRun()],
      }),
    ).toEqual({ kind: "error", failedRunCount: 1, retryAfterSec: null });
  });

  it("identifies partial outcome with team strip (product landed)", () => {
    const o = arbitrateTurnOutcome({
      content: "已写出半成品",
      hasTeamStrip: true,
      deliveryState: "partial",
      runs: [failedRun({ productLanded: true })],
    });
    expect(o.kind).toBe("partial");
    expect(o.showOrchestrationRecovery).toBe(true);
    expect(o.showFooter).toBe(true);
    // Recovery bar owns the retry — footer regenerate is suppressed.
    expect(o.showRegenerate).toBe(false);
  });

  it("identifies execution failed with team strip even without run_failed", () => {
    const o = arbitrateTurnOutcome({
      content: "",
      hasTeamStrip: true,
      executionStatus: "failed",
      runs: [],
    });
    expect(o.kind).toBe("error");
    expect(o.showOrchestrationRecovery).toBe(true);
  });

  it("does not offer recovery without a team strip", () => {
    const o = arbitrateTurnOutcome({
      content: "已写出半成品",
      deliveryState: "partial",
      runs: [failedRun({ productLanded: true })],
    });
    expect(o.kind).toBe("partial");
    expect(o.showOrchestrationRecovery).toBe(false);
    // Single-agent partial keeps the footer regenerate.
    expect(o.showRegenerate).toBe(true);
  });

  it("does not duplicate named configure recovery", () => {
    const o = arbitrateTurnOutcome({
      content: "",
      finishReason: "error",
      hasTeamStrip: true,
      messageError: {
        code: "QUOTA_EXCEEDED",
        message: "本月平台额度已用完。",
      },
      executionStatus: "failed",
      runs: [failedRun({ errorCode: "QUOTA_EXCEEDED" })],
    });
    expect(o.recovery.kind).toBe("configure");
    expect(o.showOrchestrationRecovery).toBe(false);
  });

  it("does not duplicate named send_next (empty interrupt)", () => {
    const o = arbitrateTurnOutcome({
      content: "",
      finishReason: "interrupted",
      hasTeamStrip: true,
      processLength: 1,
    });
    expect(o.recovery.kind).toBe("send_next");
    expect(o.showOrchestrationRecovery).toBe(false);
  });

  it("does not offer recovery for paused turns (continue owns the action)", () => {
    const o = arbitrateTurnOutcome({
      content: "",
      hasTeamStrip: true,
      attestedKind: "paused",
      finishReason: "paused",
      runs: [failedRun({ productLanded: true })],
    });
    expect(o.kind).toBe("paused");
    expect(o.showOrchestrationRecovery).toBe(false);
  });

  it("does not offer recovery for user-stop (cancelled is not an error)", () => {
    const o = arbitrateTurnOutcome({
      content: "",
      finishReason: "cancelled",
      hasTeamStrip: true,
      executionStatus: "cancelled",
    });
    expect(o.kind).toBe("ok");
    expect(o.showOrchestrationRecovery).toBe(false);
  });

  it("keeps retryable wait_then_retry recoverable and carries Retry-After", () => {
    const input: TurnOutcomeInput = {
      content: "",
      hasTeamStrip: true,
      deliveryState: "partial",
      executionStatus: "failed",
      messageError: {
        code: "LLM_RATE_LIMIT",
        message: "上游限流",
        context: { retry_after: 5 },
      },
      runs: [
        failedRun({
          errorCode: "LLM_RATE_LIMIT",
          retryable: true,
          productLanded: true,
        }),
      ],
    };
    const o = arbitrateTurnOutcome(input);
    expect(o.kind).toBe("partial");
    expect(o.recovery.kind).toBe("wait_then_retry");
    expect(o.showOrchestrationRecovery).toBe(true);
    expect(
      orchestrationFailureFor({
        outcome: o,
        hasTeamStrip: true,
        executionStatus: "failed",
        runs: input.runs,
      }),
    ).toEqual({ kind: "partial", failedRunCount: 1, retryAfterSec: 5 });
  });
});
