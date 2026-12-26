// @vitest-environment node
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { inspectPort } from "../local-runtime/process-info";

describe("inspectPort", () => {
  it("identifies the process listening on a loopback port", async () => {
    if (process.platform !== "win32") return;
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("No TCP address");
      }
      const owner = await inspectPort(address.port);
      expect(owner?.pid).toBe(process.pid);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
});
