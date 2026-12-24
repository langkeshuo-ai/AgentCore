// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { IconButton } from "../icon-button";
import { SimpleTooltip, TooltipProvider } from "../tooltip";

afterEach(cleanup);

it("shows the hover hint without losing the first pointer action", async () => {
  function Action() {
    const [stopped, setStopped] = useState(false);
    return (
      <TooltipProvider delayDuration={0}>
        <SimpleTooltip label="Only stop this worker">
          <IconButton
            aria-label="Stop this worker"
            onClick={() => setStopped(true)}
          >
            Stop
          </IconButton>
        </SimpleTooltip>
        <output>{stopped ? "Worker stopped" : "Worker running"}</output>
      </TooltipProvider>
    );
  }
  render(<Action />);
  const action = screen.getByRole("button", { name: "Stop this worker" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.pointerEnter(action);
  fireEvent.pointerMove(action, { pointerType: "mouse" });
  expect(await screen.findByRole("tooltip")).toHaveProperty(
    "textContent",
    "Only stop this worker",
  );
  fireEvent.pointerDown(action);
  act(() => action.focus());
  fireEvent.pointerUp(action);
  fireEvent.click(action);

  expect(screen.getByRole("status").textContent).toBe("Worker stopped");
  expect(document.activeElement).toBe(action);
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
});

it("keeps the action focused on its first keyboard visit", async () => {
  render(
    <TooltipProvider>
      <SimpleTooltip label="Only stop this worker; the captain continues">
        <IconButton aria-label="Stop this worker">Stop</IconButton>
      </SimpleTooltip>
    </TooltipProvider>,
  );
  const action = screen.getByRole("button", { name: "Stop this worker" });
  act(() => action.focus());

  expect(document.activeElement).toBe(action);
  expect(await screen.findByRole("tooltip")).toHaveProperty(
    "textContent",
    "Only stop this worker; the captain continues",
  );
});
