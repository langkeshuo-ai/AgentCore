import { isLocalDeployment } from "@/lib/deployment";
import { queryClient } from "@/lib/queryClient";
import { useSyncExternalStore } from "react";

const subscribe = (onChange: () => void) =>
  queryClient.getQueryCache().subscribe(onChange);

/** Shares the authenticated backend status without another request or store. */
export function useLocalDeployment(): boolean {
  return useSyncExternalStore(subscribe, isLocalDeployment, isLocalDeployment);
}
