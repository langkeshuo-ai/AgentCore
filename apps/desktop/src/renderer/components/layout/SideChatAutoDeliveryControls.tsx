/**
 * [INPUT]: Owner-scoped automatic-delivery status and conversation PATCH API.
 * [OUTPUT]: Visible pause/resume, bounded direction and delivery failure state.
 * [POS]: Linked-chat menu controls; no model calls, shared state or history loading.
 */
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { api } from "@/services/api";
import { useAuthStore } from "@/stores/auth";
import { useCallback, useEffect, useRef, useState } from "react";

type Direction = "both" | "main-to-side" | "side-to-main";
type Status = {
  enabled: boolean;
  direction: Direction;
  error: string | null;
  latest_status: string | null;
  latest_detail: string | null;
};
const directions: Direction[] = ["both", "main-to-side", "side-to-main"];
const directionLabel: Record<Direction, string> = {
  both: "双向",
  "main-to-side": "主聊到旁聊",
  "side-to-main": "旁聊到主聊",
};

export function SideChatAutoDeliveryControls({
  accountId,
  conversationId,
}: { accountId: string; conversationId: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flight = useRef(false);
  const generation = useRef(0);
  const verified = useAuthStore((state) => state.sessionVerified);
  const identity = useAuthStore(
    (state) =>
      `${state.status}:${state.user?.id ?? ""}:${state.sessionVerified}`,
  );
  const path = `/v1/conversations/${conversationId}/automatic-delivery`;
  const current = useCallback(() => {
    const auth = useAuthStore.getState();
    return (
      auth.status === "authenticated" &&
      auth.sessionVerified &&
      auth.user?.id === accountId
    );
  }, [accountId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: verified/identity are intentional re-run keys when auth state changes
  useEffect(() => {
    const revision = ++generation.current;
    flight.current = false;
    setBusy(false);
    setStatus(null);
    setError(null);
    if (!current()) return;
    void (async () => {
      try {
        const value = await api.get<Status>(path);
        if (
          !value ||
          typeof value.enabled !== "boolean" ||
          !directions.includes(value.direction)
        ) {
          throw new Error("Invalid automatic delivery state");
        }
        if (generation.current === revision && current()) setStatus(value);
      } catch {
        if (generation.current === revision && current())
          setError("无法读取自动传递状态");
      }
    })();
    return () => {
      generation.current++;
    };
  }, [accountId, path, verified, identity, current]);

  const update = async (policy: Pick<Status, "enabled" | "direction">) => {
    if (!current() || flight.current) return;
    const revision = generation.current;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/v1/conversations/${conversationId}`, {
        side_chat_auto_delivery: policy,
      });
      if (generation.current !== revision || !current()) return;
      const value = await api.get<Status>(path);
      if (generation.current === revision && current()) setStatus(value);
    } catch {
      if (generation.current === revision && current())
        setError("自动传递设置失败，请重试");
    } finally {
      if (generation.current === revision) {
        flight.current = false;
        setBusy(false);
      }
    }
  };
  const failure =
    error ||
    status?.error ||
    (status?.latest_status === "failed" ? status.latest_detail : null);
  return (
    <>
      <DropdownMenuItem
        disabled={!status || busy || !verified}
        onSelect={() => {
          if (status)
            void update({
              enabled: !status.enabled,
              direction: status.direction,
            });
        }}
      >
        {status
          ? status.enabled
            ? "自动传递：已开启 · 暂停"
            : "自动传递：已暂停 · 开启"
          : error
            ? "自动传递：状态不可用"
            : "自动传递：读取中"}
      </DropdownMenuItem>
      {status && (
        <DropdownMenuItem
          disabled={busy || !verified}
          onSelect={() => {
            const index = directions.indexOf(status.direction);
            void update({
              enabled: status.enabled,
              direction: directions[(index + 1) % directions.length],
            });
          }}
        >
          传递方向：{directionLabel[status.direction]}
        </DropdownMenuItem>
      )}
      {failure && <DropdownMenuItem disabled>{failure}</DropdownMenuItem>}
    </>
  );
}
