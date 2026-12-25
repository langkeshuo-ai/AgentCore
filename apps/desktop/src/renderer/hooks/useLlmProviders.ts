import { llmProviderKeys } from "@/lib/queryKeys";
import {
  type LlmProvidersResponse,
  getMagpieStatus,
  listLlmProviders,
} from "@/services/llmProviders";
import { useQuery } from "@tanstack/react-query";

/** Explicit backend detection and bounded, cached connection status. */
export function useMagpieStatus() {
  return useQuery({
    queryKey: llmProviderKeys.magpie,
    queryFn: getMagpieStatus,
    staleTime: 30_000,
    refetchOnMount: "always",
  });
}

/** Cached BYOK 服务商列表 + 部署能力（设置·模型配置 BYOK 区）。 */
export function useLlmProviders() {
  return useQuery<LlmProvidersResponse>({
    queryKey: llmProviderKeys.list,
    queryFn: listLlmProviders,
    staleTime: 60_000,
    refetchOnMount: "always",
  });
}
