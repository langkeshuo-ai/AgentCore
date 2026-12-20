import { Button, Input } from "@/components/ui";
import type { LocalCliApi } from "@shared/local-cli-contract";
import {
  LOCAL_CLI_DEFAULT_MAX_RUNNING,
  isValidMaxRunning,
} from "@shared/local-cli-contract";
import { useCallback, useEffect, useState } from "react";

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "本地 CLI 设置操作失败";
}

/** 本地 CLI 设置面板：全局并发上限（主进程持久化，默认 4）。 */
export function LocalCliSettingsPanel({ api }: { api: LocalCliApi }) {
  const [value, setValue] = useState(String(LOCAL_CLI_DEFAULT_MAX_RUNNING));
  const [saved, setSaved] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const settings = await api.getSettings();
      setSaved(settings.maxRunning);
      setValue(String(settings.maxRunning));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSave() {
    const parsed = Number(value.trim());
    if (!isValidMaxRunning(parsed)) {
      setNotice(null);
      setError("全局并发上限必须是不小于 1 的整数");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const settings = await api.updateSettings({ maxRunning: parsed });
      setSaved(settings.maxRunning);
      setValue(String(settings.maxRunning));
      setNotice(`已保存全局并发上限：${settings.maxRunning}。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <section
        data-testid="local-cli-settings-panel"
        className="max-w-xl space-y-4 rounded-xl border border-border bg-card p-4"
      >
        <div>
          <h2 className="text-sm font-semibold">队列与并发</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            全局并发上限限制所有本地 CLI
            会话同时运行的轮次；达到上限后新消息保持排队，空闲后自动继续。调小不会打断正在运行的轮次。默认{" "}
            {LOCAL_CLI_DEFAULT_MAX_RUNNING}。
          </p>
        </div>
        {error ? (
          <p
            role="alert"
            data-testid="local-cli-settings-error"
            className="text-xs text-destructive"
          >
            {error}
          </p>
        ) : null}
        {notice ? (
          <p
            data-testid="local-cli-settings-notice"
            className="text-xs text-muted-foreground"
          >
            {notice}
          </p>
        ) : null}
        <label className="block space-y-1" htmlFor="local-cli-max-running">
          <span className="text-xs text-muted-foreground">
            全局并发上限（不小于 1 的整数）
          </span>
          <Input
            id="local-cli-max-running"
            type="number"
            min={1}
            step={1}
            aria-label="全局并发上限"
            data-testid="local-cli-max-running"
            value={value}
            disabled={loading || saving}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <div className="flex items-center gap-2">
          <Button
            data-testid="local-cli-save-settings"
            disabled={loading || saving}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存设置"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {saved === null ? "未读取" : `当前生效：${saved}`}
          </span>
        </div>
      </section>
    </div>
  );
}
