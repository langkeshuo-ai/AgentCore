// @vitest-environment jsdom
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSidebarStore } from "@/stores/sidebar";
import { useUIStore } from "@/stores/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TitleBar } from "../TitleBar";

function Harness() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <TitleBar />
      <div data-testid="location">{location.pathname}</div>
      <button type="button" onClick={() => navigate("/a")}>
        go-a
      </button>
      <button type="button" onClick={() => navigate("/b")}>
        go-b
      </button>
      <button type="button" onClick={() => navigate("/c")}>
        go-c
      </button>
    </>
  );
}

function renderTitleBar() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <TooltipProvider>
        <Harness />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useSidebarStore.setState({ collapsed: false, width: 240, resizing: false });
  useUIStore.setState({ searchOpen: false, searchInitialQuery: "" });
});

afterEach(() => {
  cleanup();
});

describe("TitleBar toolbar", { timeout: 15000 }, () => {
  it("renders search, sidebar toggle, back and forward controls", () => {
    renderTitleBar();
    expect(screen.getByRole("button", { name: "搜索或运行命令" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "折叠侧栏" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "后退" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "前进" })).toBeTruthy();
  });

  it("opens the command palette from the search button", () => {
    renderTitleBar();
    fireEvent.click(screen.getByRole("button", { name: "搜索或运行命令" }));
    expect(useUIStore.getState().searchOpen).toBe(true);
  });

  it("toggles the sidebar from the panel button", () => {
    renderTitleBar();
    fireEvent.click(screen.getByRole("button", { name: "折叠侧栏" }));
    expect(useSidebarStore.getState().collapsed).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "展开侧栏" }));
    expect(useSidebarStore.getState().collapsed).toBe(false);
  });

  it("navigates back and forward through in-app history", () => {
    renderTitleBar();
    const back = screen.getByRole("button", { name: "后退" });
    const forward = screen.getByRole("button", { name: "前进" });
    expect((back as HTMLButtonElement).disabled).toBe(true);
    expect((forward as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "go-a" }));
    expect(screen.getByTestId("location").textContent).toBe("/a");
    expect((back as HTMLButtonElement).disabled).toBe(false);
    expect((forward as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(back);
    expect(screen.getByTestId("location").textContent).toBe("/");
    expect((back as HTMLButtonElement).disabled).toBe(true);
    expect((forward as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(forward);
    expect(screen.getByTestId("location").textContent).toBe("/a");
    expect((back as HTMLButtonElement).disabled).toBe(false);
    expect((forward as HTMLButtonElement).disabled).toBe(true);
  });

  it("drops forward history after a new navigation", () => {
    renderTitleBar();
    fireEvent.click(screen.getByRole("button", { name: "go-a" }));
    fireEvent.click(screen.getByRole("button", { name: "go-b" }));
    fireEvent.click(screen.getByRole("button", { name: "后退" }));
    expect(screen.getByTestId("location").textContent).toBe("/a");
    expect(
      (screen.getByRole("button", { name: "前进" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "go-c" }));
    expect(screen.getByTestId("location").textContent).toBe("/c");
    expect(
      (screen.getByRole("button", { name: "前进" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});
