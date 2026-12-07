// @vitest-environment jsdom
import { ChatPaneProvider } from "@/lib/chatPaneContext";
import { useConversationStore } from "@/stores/conversation";
import type { Execution, RunNode } from "@/stores/execution";
import { useSidePanelStore } from "@/stores/sidePanel";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DebateClosingView,
  DebateCrossExamView,
  DebateModel,
  DebateRoundModel,
  DebateSideModel,
  DebateWitnessExamView,
} from "../../model";
import { ClosingBlocks } from "../ClosingBlocks";
import { CrossExamSection } from "../CrossExamSection";
import { FinaleStage } from "../FinaleStage";
import { SpeakerBlock } from "../SpeakerBlock";
import { WitnessExamSection } from "../WitnessExamSection";

vi.mock("@/components/chat/Markdown", () => ({ Markdown: () => null }));
const run = {
  id: "selected-run",
  agentId: "worker",
  kind: "agent",
  status: "completed",
} as RunNode;
const execution = {
  status: "completed",
  runs: [run],
  agents: [],
  frames: [],
} as unknown as Execution;
const side = {
  key: "pro",
  sideKey: "pro",
  name: "支持方",
  stance: "pro",
  colorVar: "red",
  run,
} as DebateSideModel;
const variants = [
  {
    name: "speaker",
    button: /支持方/,
    body: () => (
      <SpeakerBlock
        side={side}
        round={
          {
            roundNo: 1,
            sides: [side],
            clashes: [],
          } as unknown as DebateRoundModel
        }
        execution={execution}
        messageId="unloaded"
        stage="立论"
      />
    ),
  },
  {
    name: "closing",
    button: /支持方/,
    body: () => (
      <ClosingBlocks
        closings={[{ ...side, ok: true } as unknown as DebateClosingView]}
        execution={execution}
        messageId="unloaded"
      />
    ),
  },
  {
    name: "cross-exam",
    button: /支持方/,
    body: () => (
      <CrossExamSection
        exchanges={[
          {
            targetKey: "pro",
            targetName: "支持方",
            stance: "pro",
            exchanges: [],
            answerRun: run,
          } as unknown as DebateCrossExamView,
        ]}
        messageId="unloaded"
        sceneKey="cx"
      />
    ),
  },
  {
    name: "finale",
    button: /主持人终审/,
    body: () => (
      <FinaleStage
        model={
          {
            moderatorRunId: run.id,
            brief: null,
            sides: null,
            stopReason: null,
          } as unknown as DebateModel
        }
        execution={execution}
        messageId="unloaded"
      />
    ),
  },
  {
    name: "witness",
    button: /查看完整产出/,
    body: () => (
      <WitnessExamSection
        exchanges={[
          {
            witnessKey: "w1",
            name: "证人",
            answerRun: run,
            exchanges: [],
          } as unknown as DebateWitnessExamView,
        ]}
        messageId="unloaded"
        sceneKey="wx"
      />
    ),
  },
];

beforeEach(() => {
  useConversationStore.setState({ currentConversationId: "other", byId: {} });
  useSidePanelStore.setState({
    tabs: [],
    floats: [],
    activeTabId: "workspace",
    open: true,
  });
});
afterEach(cleanup);

for (const owner of ["task-owner", null]) {
  describe(`arena run detail entry points with explicit owner ${owner}`, () => {
    it.each(variants)(
      "$name keeps the owner even when the message is not loaded",
      ({ body, button }) => {
        render(<ChatPaneProvider id={owner}>{body()}</ChatPaneProvider>);
        fireEvent.click(screen.getByRole("button", { name: button }));
        expect(useSidePanelStore.getState().tabs[0]).toMatchObject({
          kind: "run",
          messageId: "unloaded",
          runId: run.id,
          conversationId: owner,
        });
      },
    );
  });
}
