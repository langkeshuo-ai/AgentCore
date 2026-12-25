import { BrowserWindow } from "electron";

export function broadcastToWindows(
  channel: string,
  payload: unknown,
  errorLabel = "[local-cli] broadcast failed",
): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch (err) {
      console.error(errorLabel, err);
    }
  }
}

export function requireObject(
  value: unknown,
  label = "local CLI",
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid ${label} request`);
  }
  return value as Record<string, unknown>;
}

export function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

export function optionalString(
  value: unknown,
  name: string,
): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  return value;
}
