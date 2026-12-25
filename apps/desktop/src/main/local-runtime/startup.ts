import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import { protectDirectory } from "./profile";

declare const __LOCAL_RUNTIME__: boolean;
export const localRuntimeEnabled =
  typeof __LOCAL_RUNTIME__ !== "undefined" && __LOCAL_RUNTIME__;
const localRootOverride = process.env.AGENTCORE_LOCAL_ROOT?.trim();
export const localRuntimeRoot = localRuntimeEnabled
  ? localRootOverride || join(app.getPath("appData"), "AgentCore Local")
  : "";

// This module must be the entry's first import, before any session/path consumers.
if (localRuntimeEnabled) {
  protectDirectory(localRuntimeRoot);
  const userData = join(localRuntimeRoot, "electron");
  mkdirSync(userData, { recursive: true, mode: 0o700 });
  app.setPath("userData", userData);
  app.setPath("sessionData", userData);
  if (!app.requestSingleInstanceLock()) app.exit(0);
}
