/**
 * 自动更新 IPC 契约 —— 主进程 / preload / renderer 三端共享的单一真相源。
 *
 * 行为锚定 `docs/05-平台与运维/发布与门禁.md` §1.6：**发现仍走 electron-updater feed**
 *（`latest.yml`，品牌域，几 KB），**用户确认后才下载**（`autoDownload=false`）。
 *
 * 下载/安装按平台能力分两条路径（{@link UpdaterCapability.autoInstallCapable}）：
 * - **自动安装**（Windows NSIS / 已签名 macOS / Linux AppImage）：用户确认后走
 *   electron-updater `downloadUpdate()`（含 sha512 / 签名校验），完成后提示重启；
 *   `installNow()` → `quitAndInstall(true, true)`（静默安装 + 自动重启；Windows 经
 *   `/D=` 保留当前安装目录），或退出应用时自动安装（`autoInstallOnAppQuit`）。
 *   静默安装失败无感知：写 userData 安装尝试标记，下次启动版本未变则提示可重试错误，
 *   重试安装回退非静默向导。
 * - **手动回退**（未签名 macOS / 非 AppImage Linux 等）：把 GitHub 安装包拉到系统
 *   「下载」文件夹，下完由用户点「打开安装包」（`openInstaller` → `shell.openPath`）。
 *
 * 两条路径都**不静默失败**：下载/校验/安装器启动失败都推 `error` 阶段，带 `stage` 与
 * `retryable`，renderer 始终保留「重试」与「前往下载页」出口。
 *
 * 仅打包态（`app.isPackaged`）真正接入检查与下载；dev / 未打包态状态恒为
 * `unsupported`，但 IPC 句柄仍注册为安全 no-op，故 renderer 调用永不命中「缺通道」错误。
 *
 * 与 `ipc-contract.ts`（本地文件系统）/ `sidecar-contract.ts`（本地引擎）分文件：三者是
 * 各自独立的主进程能力，刻意不混在一个契约里。
 */

/**
 * 本机能否走 electron-updater 自动安装 —— 与 {@link UpdaterPhase} 正交，**每次**状态
 * 推送都带。`false` 时下载仍可用（GitHub 手动回退），只是不能自动安装。
 */
export type UpdaterCapability = {
  autoInstallCapable: boolean;
};

/** 下载完成后安装方式：auto = 重启/退出时自动安装；manual = 用户打开安装包。 */
export type UpdaterInstallMode = "auto" | "manual";

/** 失败发生的阶段，供 renderer 给出可执行的下一步。 */
export type UpdaterErrorStage =
  | "check"
  | "download"
  | "verify"
  | "install"
  | "open";

/** 更新状态机 phase 联合体（不含能力字段）。 */
export type UpdaterPhase =
  /** 空闲：尚未检查 / 检查后无更新前的初态。 */
  | { phase: "idle" }
  /** dev / 未打包：自动更新不生效（仅安装版可用）。 */
  | { phase: "unsupported" }
  /** 正在向发布源检查更新。 */
  | { phase: "checking" }
  /** 已是最新（本次检查无可用更新）。 */
  | { phase: "not-available" }
  /**
   * 发现新版本，等待用户确认后再下载。
   * `releaseNotes` 来自 feed（`latest.yml` / GitHub）；缺省时 renderer 显示兜底文案。
   * `sizeBytes` 为安装包合计（有则展示）。
   */
  | {
      phase: "available";
      version: string;
      releaseNotes?: string | null;
      sizeBytes?: number | null;
    }
  /**
   * 正在下载。`percent` 为 0–100 整数；`transferred` / `total` 为真实字节；
   * `bytesPerSecond` 为主进程近期窗口速率。
   */
  | {
      phase: "downloading";
      version: string;
      percent: number;
      bytesPerSecond: number;
      transferred: number;
      total: number;
    }
  /**
   * 下载完成。`installMode=auto` 时等待用户点「立即重启并安装」（或退出时自动安装）；
   * `installMode=manual` 时等待用户点「打开安装包」。
   */
  | {
      phase: "downloaded";
      version: string;
      installMode?: UpdaterInstallMode;
    }
  /** 已调用自动安装（quitAndInstall），应用即将重启。 */
  | { phase: "installing"; version: string }
  /**
   * 检查 / 下载 / 校验 / 安装出错（fail-open：出错不阻断使用，仅记录并可重试）。
   * `stage` 指出出错阶段；`retryable=false` 时 renderer 不展示重试按钮。
   */
  | {
      phase: "error";
      message: string;
      stage?: UpdaterErrorStage;
      retryable?: boolean;
    };

/** 更新状态机——主进程权威持有，经 `status` 推送给 renderer，并由 `getStatus` 同步初值。 */
export type UpdaterStatus = UpdaterPhase & UpdaterCapability;

/** IPC 通道名 —— 主进程与 preload 共用，避免硬编码漂移（对齐 fs/sidecar 契约写法）。 */
export const UPDATER_CHANNELS = {
  configure: "updater:configure",
  check: "updater:check",
  download: "updater:download",
  openInstaller: "updater:openInstaller",
  installNow: "updater:installNow",
  getStatus: "updater:getStatus",
  status: "updater:status",
} as const;

/** 暴露在 `window.updaterApi` 上的 renderer 端 API 面。 */
export interface UpdaterApi {
  /**
   * 告知主进程云 API 基址（renderer 是 API 地址的单一源——`services/api.ts` 的 `BASE_URL`
   * 已按环境解析好；主进程拿不到 `import.meta.env`，故经此 IPC 传入）。updater 用它查
   * 远程熔断策略 `GET /updates/policy`，并在收到地址后触发首次检查（确保首检也过熔断闸）。
   */
  configure(apiBaseUrl: string): Promise<void>;
  /** 主动触发一次检查（发现新版本 → `available`，不自动下载）；过程经 `onStatus` 推来。dev 态为 no-op。 */
  check(): Promise<void>;
  /**
   * 用户确认后开始下载当前 `available` 版本。
   * `autoInstallCapable=true` 走 electron-updater 下载；`false` 走 GitHub 手动安装包。
   */
  download(): Promise<void>;
  /** 用系统默认程序打开已下载的安装包。仅手动回退路径的 `downloaded` 态有意义。 */
  openInstaller(): Promise<void>;
  /** 自动安装路径：重启并安装已下载的更新（`quitAndInstall`）。仅 `downloaded` 态有意义。 */
  installNow(): Promise<void>;
  /** 取当前状态（首次渲染同步初值，避免空等首个推送）。 */
  getStatus(): Promise<UpdaterStatus>;
  /** 订阅状态推送；返回取消订阅函数。 */
  onStatus(cb: (status: UpdaterStatus) => void): () => void;
}
