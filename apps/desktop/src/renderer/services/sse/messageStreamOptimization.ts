import { useUIStore } from "@/stores/ui";

/**
 * Internal message-stream optimization seam.
 *
 * The desktop client has no third-party plugin loader; this module is the
 * single switch for the built-in delta coalescing path. A future plugin host
 * can replace this implementation without touching SSE handlers.
 */
export function isMessageStreamOptimizationEnabled(): boolean {
  return useUIStore.getState().messageStreamOptimization;
}
