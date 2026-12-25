// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GoLink, SettingsRows } from "../primitives";

const deployment = vi.hoisted(() => ({ local: false }));
vi.mock("@/hooks/useLocalDeployment", () => ({
  useLocalDeployment: () => deployment.local,
}));
afterEach(() => {
  cleanup();
  deployment.local = false;
});

const rows = [
  { label: "服务商", desc: "接入", to: "/more/providers" },
  { label: "订阅", desc: "购买", to: "/more/subscription?source=manual" },
  { label: "消息隐私", desc: "隐私", to: "/more/messages" },
];

describe("manual local exits", () => {
  it.each([true, false])("filters hosted rows only in local=%s", (local) => {
    deployment.local = local;
    render(
      <MemoryRouter>
        <SettingsRows rows={rows} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: /服务商/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /订阅/ }) !== null).toBe(
      !local,
    );
    expect(screen.queryByRole("button", { name: /消息隐私/ }) !== null).toBe(
      !local,
    );
  });
  it("renders unavailable destinations as text, not dead buttons", () => {
    deployment.local = true;
    render(
      <MemoryRouter>
        <GoLink to="/messages">消息</GoLink>
        <GoLink to="/more/providers">服务商</GoLink>
      </MemoryRouter>,
    );
    expect(screen.getByText("消息")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "消息" })).toBeNull();
    expect(screen.getByRole("button", { name: "服务商" })).toBeTruthy();
  });
});
