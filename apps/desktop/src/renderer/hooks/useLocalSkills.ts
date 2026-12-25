import type {
  LocalSkillsResult,
  LocalSkillsSnapshot,
} from "@shared/local-skills-contract";
import { useQuery } from "@tanstack/react-query";

export async function getLocalSkills(): Promise<LocalSkillsSnapshot> {
  const api = typeof window === "undefined" ? undefined : window.localSkillsApi;
  if (!api) throw new Error("仅桌面客户端支持读取本机技能。");
  const result: LocalSkillsResult = await api.list();
  if (!result.ok) throw new Error(result.message);
  return result.data;
}

export function useLocalSkills() {
  return useQuery({
    queryKey: ["local-skills"],
    queryFn: getLocalSkills,
    retry: false,
    staleTime: 30_000,
  });
}
