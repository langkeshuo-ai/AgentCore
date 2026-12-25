import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

function execFileAsync(
  file: string,
  args: readonly string[],
  options: { windowsHide?: boolean; timeout?: number; maxBuffer?: number },
) {
  return promisify(execFile)(file, [...args], options);
}

/** Information about the process listening on a local TCP port. */
export interface PortOwner {
  port: number;
  pid: number;
  name: string;
  commandLine: string;
}

function runPowerShell(script: string): Promise<string> {
  const encoded = Buffer.from(
    `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${script}`,
    "utf16le",
  ).toString("base64");
  return execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024 },
  ).then((result) => result.stdout);
}

async function inspectPortPosix(port: number): Promise<PortOwner | null> {
  try {
    const { stdout } = await execFileAsync(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"],
      { timeout: 10_000 },
    );
    let pid = 0;
    let name = "";
    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("c")) name = line.slice(1);
      if (pid > 0 && name) break;
    }
    return pid > 0 ? { port, pid, name, commandLine: name } : null;
  } catch {
    // lsof is optional on POSIX; callers still run the pure port check afterwards.
    return null;
  }
}

/**
 * Resolve the process currently listening on a loopback TCP port.
 * Returns null when nothing is listening (or the listener cannot be identified).
 */
export async function inspectPort(port: number): Promise<PortOwner | null> {
  if (process.platform !== "win32") return inspectPortPosix(port);
  const script = [
    `$pids = @(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue`,
    "  | Select-Object -ExpandProperty OwningProcess -Unique",
    "  | Where-Object { $_ -gt 0 });",
    "foreach ($p in $pids) {",
    '  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue;',
    "  if ($proc) {",
    "    [pscustomobject]@{ pid=[int]$p; name=[string]$proc.Name; commandLine=[string]$proc.CommandLine } | ConvertTo-Json -Compress",
    "  }",
    "}",
  ].join("\n");
  const stdout = await runPowerShell(script);
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as {
        pid?: unknown;
        name?: unknown;
        commandLine?: unknown;
      };
      if (
        typeof parsed.pid === "number" &&
        Number.isInteger(parsed.pid) &&
        parsed.pid > 0
      ) {
        return {
          port,
          pid: parsed.pid,
          name: typeof parsed.name === "string" ? parsed.name : "",
          commandLine:
            typeof parsed.commandLine === "string" ? parsed.commandLine : "",
        };
      }
    } catch {
      // Ignore malformed PowerShell output lines; the caller falls back to the pure port check.
    }
  }
  return null;
}

/** Terminate exactly one PID (never a process tree, never a name-based kill). */
export async function terminateProcess(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0)
    throw new Error(`Refusing to terminate invalid pid ${pid}`);
  if (process.platform === "win32") {
    try {
      await execFileAsync("taskkill", ["/PID", String(pid), "/F"], {
        windowsHide: true,
        timeout: 15_000,
      });
    } catch (error) {
      try {
        process.kill(pid);
      } catch (killError) {
        if ((killError as NodeJS.ErrnoException).code === "ESRCH") return;
        throw error;
      }
    }
    return;
  }
  process.kill(pid, "SIGTERM");
}

/** Gracefully stop an existing cluster at <root>/postgres using pg_ctl. */
export async function stopPostgresCluster(root: string): Promise<void> {
  const dataDir = join(root, "postgres");
  const args = ["stop", "-D", dataDir, "-m", "fast", "-w", "-t", "20"];
  if (process.platform === "win32") {
    const { pg_ctl } = await import("@embedded-postgres/windows-x64");
    await execFileAsync(pg_ctl, args, { windowsHide: true, timeout: 25_000 });
    return;
  }
  await execFileAsync("pg_ctl", args, { timeout: 25_000 });
}

/** Read the PID recorded in <root>/postgres/postmaster.pid, if any. */
export function readPostmasterPid(root: string): number | null {
  const path = join(root, "postgres", "postmaster.pid");
  if (!existsSync(path)) return null;
  try {
    const first = readFileSync(path, "utf8").split(/\r?\n/, 1)[0]?.trim() ?? "";
    const pid = Number(first);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}
