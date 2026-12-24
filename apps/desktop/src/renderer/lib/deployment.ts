import { queryClient } from "@/lib/queryClient";
import { llmProviderKeys } from "@/lib/queryKeys";
import type { MagpieStatus } from "@/services/llmProviders";

/** Build-time local mode applies before the authenticated status request resolves. */
export function isLocalDeployment(): boolean {
  return (
    (typeof __LOCAL_RUNTIME__ !== "undefined" && __LOCAL_RUNTIME__) ||
    queryClient.getQueryData<MagpieStatus>(llmProviderKeys.magpie)?.backend ===
      "magpie"
  );
}

export function isHostedOnlyPath(path: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0];
  return [
    "/messages",
    "/more/messages",
    "/more/subscription",
    "/more/sponsor",
    "/more/notices",
  ].some((base) => pathname === base || pathname.startsWith(`${base}/`));
}
