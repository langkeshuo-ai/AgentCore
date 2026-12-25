import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import { LOCAL_PG_PORT } from "./constants";

/** The upstream Windows stop() force-kills; pg_ctl permits a WAL-clean shutdown. */
export class LocalPostgres extends EmbeddedPostgres {
  private owned = false;
  constructor(
    private readonly root: string,
    password: string,
  ) {
    super({
      databaseDir: join(root, "postgres"),
      user: "agentcore",
      password,
      port: LOCAL_PG_PORT,
      persistent: true,
      authMethod: "scram-sha-256",
      postgresFlags: ["-h", "127.0.0.1"],
      createPostgresUser: false,
      onLog: () => {},
      onError: () => {},
    });
  }
  override async start(): Promise<void> {
    if (process.platform !== "win32" || process.arch !== "x64") {
      throw new Error("Local PostgreSQL currently supports Windows x64 only");
    }
    const version = join(this.root, "postgres", "PG_VERSION");
    if (!existsSync(version) || readFileSync(version, "utf8").trim() !== "18") {
      throw new Error(
        "Local PostgreSQL cluster is missing or incompatible; data was preserved",
      );
    }
    await super.start();
    this.owned = true;
  }
  override async initialise(): Promise<void> {
    if (existsSync(join(this.root, "postgres")))
      throw new Error("Refusing to replace an existing PostgreSQL cluster");
    // The wrapper uses os.tmpdir() for initdb's pwfile. Keep it in our private DACL.
    const temporary = join(this.root, "tmp");
    mkdirSync(temporary, { recursive: true, mode: 0o700 });
    const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
    process.env.TEMP = process.env.TMP = temporary;
    try {
      await super.initialise();
    } finally {
      for (const key of ["TEMP", "TMP"] as const) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  }
  override async stop(): Promise<void> {
    if (!this.owned) return;
    // The library starts an async import of this native ESM during its own load.
    // Await the same module; a simultaneous CJS require fails on a cold Electron start.
    const { pg_ctl } = await import("@embedded-postgres/windows-x64");
    await promisify(execFile)(
      pg_ctl,
      [
        "stop",
        "-D",
        join(this.root, "postgres"),
        "-m",
        "fast",
        "-w",
        "-t",
        "20",
      ],
      { windowsHide: true, timeout: 25_000 },
    );
    this.owned = false;
  }
}
