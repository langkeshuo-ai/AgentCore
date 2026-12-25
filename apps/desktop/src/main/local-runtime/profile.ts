import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { LOCAL_API_BASE, LOCAL_API_PORT, LOCAL_PG_PORT } from "./constants";

export interface SecretStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
export interface LocalProfile {
  version: 1;
  username: string;
  password: string;
  postgresPassword: string;
  jwtSecret: string;
  encryptionKey: string;
  established: boolean;
}

/** Set the DACL before writing secrets; no system users/services are created. */
export function protectDirectory(root: string): void {
  if (!isAbsolute(root)) throw new Error("Local profile path must be absolute");
  if (existsSync(root) && lstatSync(root).isSymbolicLink())
    throw new Error("Local profile cannot be a link");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") {
    const path = root.replace(/'/g, "''");
    const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $id=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; & "$env:SystemRoot\\System32\\icacls.exe" '${path}' '/inheritance:r' '/grant:r' "*$($id.Value):(OI)(CI)F" | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'Local profile ACL setup failed' }; $before=Get-Acl -LiteralPath '${path}'; try { $stale=@($before.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference.Value -ne $id.Value }); foreach ($rule in $stale) { $null=$before.RemoveAccessRuleSpecific($rule) }; if ($stale.Count) { (New-Object System.IO.DirectoryInfo('${path}')).SetAccessControl($before) } } catch { throw 'Local profile ACL removal failed' }; $check=Get-Acl -LiteralPath '${path}'; if (!$check.AreAccessRulesProtected -or @($check.Access).Count -ne 1 -or @($check.Access | Where-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $id.Value -or $_.AccessControlType -ne 'Allow' -or $_.FileSystemRights -ne 'FullControl' }).Count) { throw 'Local profile ACL verification failed' }`;
    // The app may be launched from a terminal whose PSModulePath points at
    // PowerShell 7 modules. Windows PowerShell 5.1 powershell.exe then cannot
    // autoload Get-Acl. Pin its own system module roots for this child only.
    const systemRoot =
      process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
    const programFiles =
      process.env.ProgramFiles || join(systemRoot, "Program Files");
    const windowsPowerShellModules = [
      join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules"),
      join(programFiles, "WindowsPowerShell", "Modules"),
    ].join(";");
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      {
        windowsHide: true,
        stdio: "pipe",
        timeout: 15_000,
        env: { ...process.env, PSModulePath: windowsPowerShellModules },
      },
    );
  } else {
    chmodSync(root, 0o700);
  }
}

export function atomicPrivateWrite(path: string, data: string | Buffer): void {
  if (existsSync(path) && lstatSync(path).isSymbolicLink())
    throw new Error("Local state cannot be a link");
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temporary, data, { flag: "wx", mode: 0o600 });
  renameSync(temporary, path);
}

export function saveProfile(
  root: string,
  profile: LocalProfile,
  storage: SecretStorage,
): void {
  if (!storage.isEncryptionAvailable())
    throw new Error("OS credential encryption is unavailable");
  atomicPrivateWrite(
    join(root, "profile.enc"),
    storage.encryptString(JSON.stringify(profile)),
  );
}

export function openProfile(
  root: string,
  storage: SecretStorage,
): { profile: LocalProfile; fresh: boolean } {
  protectDirectory(root);
  if (!storage.isEncryptionAvailable())
    throw new Error("OS credential encryption is unavailable");
  const path = join(root, "profile.enc");
  if (existsSync(path)) {
    if (lstatSync(path).isSymbolicLink())
      throw new Error("Local profile cannot be a link");
    let profile: LocalProfile;
    try {
      profile = JSON.parse(
        storage.decryptString(readFileSync(path)),
      ) as LocalProfile;
    } catch {
      throw new Error("Cannot decrypt local profile; data was preserved");
    }
    if (
      profile.version !== 1 ||
      !/^user_[0-9a-f]{8}$/.test(profile.username) ||
      typeof profile.established !== "boolean" ||
      ![
        profile.password,
        profile.postgresPassword,
        profile.jwtSecret,
        profile.encryptionKey,
      ].every((s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s)) ||
      !existsSync(join(root, "local.env")) ||
      !existsSync(join(root, "postgres", "PG_VERSION")) ||
      (profile.established && !existsSync(join(root, "identity.json")))
    ) {
      throw new Error(
        "Incomplete local profile; refusing to reinitialize data",
      );
    }
    return { profile, fresh: false };
  }
  // The absence of a manifest is not permission to overwrite a partial install.
  if (
    ["local.env", "postgres", "identity.json", "bootstrap.json"].some((p) =>
      existsSync(join(root, p)),
    )
  ) {
    throw new Error("Local profile is missing; existing data was preserved");
  }
  const profile: LocalProfile = {
    version: 1,
    username: `user_${randomBytes(4).toString("hex")}`,
    password: randomBytes(32).toString("hex"),
    postgresPassword: randomBytes(32).toString("hex"),
    jwtSecret: randomBytes(32).toString("hex"),
    encryptionKey: randomBytes(32).toString("hex"),
    established: false,
  };
  saveProfile(root, profile, storage);
  return { profile, fresh: true };
}

export function localEnvText(root: string, profile: LocalProfile): string {
  const value = (s: string) => JSON.stringify(s.replace(/\\/g, "/"));
  const lines = Object.entries({
    HOST: "127.0.0.1",
    PORT: String(LOCAL_API_PORT),
    DEBUG: "false",
    AGENTCORE_RELOAD: "false",
    DATABASE_URL: `postgresql+asyncpg://agentcore:${profile.postgresPassword}@127.0.0.1:${LOCAL_PG_PORT}/agentcore`,
    JWT_SECRET_KEY: profile.jwtSecret,
    ENCRYPTION_KEY: profile.encryptionKey,
    DATA_DIR: resolve(root, "data"),
    STORAGE_BACKEND: "filesystem",
    REGISTRATION_OPEN: "false",
    REQUIRE_EMAIL_VERIFIED: "false",
    COOKIE_SECURE: "false",
    COOKIE_SAMESITE: "lax",
    CORS_ALLOW_ORIGINS: `${LOCAL_API_BASE},http://127.0.0.1:5173,http://localhost:5173`,
    CSRF_ENABLED: "true",
    TRUST_PROXY: "false",
    LOCAL_NETWORK_POLICY: "magpie_managed",
    DESKTOP_UPDATES_ENABLED: "false",
  }).map(([key, entry]) => `${key}=${value(entry)}`);
  return `${lines.join("\n")}\n`;
}

/** Never inherit a shell's old dotenv, provider secrets, proxies or Python path. */
export function localChildEnvironment(
  root: string,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "Path",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "USERPROFILE",
    "HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CONFIG_HOME",
    "TEMP",
    "TMP",
    "LANG",
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return {
    ...env,
    ...extra,
    AGENTCORE_ENV: "local",
    AGENTCORE_LOCAL_ENV_FILE: join(root, "local.env"),
    AGENTCORE_LOCAL_BOOTSTRAP_FILE: join(root, "bootstrap.json"),
    PYTHONUNBUFFERED: "1",
    PYTHONUTF8: "1",
  };
}
