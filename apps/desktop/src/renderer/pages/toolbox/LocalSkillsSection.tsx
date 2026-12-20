import { SwitchboardSectionHeader } from "@/components/tools/SwitchboardBulkRow";
import {
  ASSEMBLY_CARD_GRID_CLASS,
  Button,
  CatalogTile,
  IconButton,
} from "@/components/ui";
import { useLocalSkills } from "@/hooks/useLocalSkills";
import type { LocalSkillSource } from "@shared/local-skills-contract";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

const PREVIEW_COUNT = 12;

const SOURCE_LABEL: Record<LocalSkillSource, string> = {
  claude: "Claude",
  codex: "Codex",
  agents: "Agents",
};

/** Read-only view of SKILL.md metadata found in the user's fixed skill folders. */
export function LocalSkillsSection({
  defaultOpen = true,
}: {
  /** Tool shelf collapses this read-only list unless #local-skills was requested. */
  defaultOpen?: boolean;
}) {
  const query = useLocalSkills();
  const data = query.data;
  const [open, setOpen] = useState(defaultOpen);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);
  const visible = data
    ? expanded
      ? data.skills
      : data.skills.slice(0, PREVIEW_COUNT)
    : [];
  return (
    <div data-testid="local-skills-section">
      <SwitchboardSectionHeader heading="本机技能">
        <div className="flex items-center gap-1.5">
          {data ? (
            <span className="text-xs text-muted-foreground">
              只读 · {data.skills.length} 项
              {!open && data.skills.length > 0 ? " · 不随方案开关" : ""}
            </span>
          ) : null}
          <IconButton
            size="sm"
            aria-label="刷新本机技能"
            title="刷新本机技能"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              size={13}
              className={query.isFetching ? "animate-spin" : undefined}
            />
          </IconButton>
          {data && data.skills.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              {open ? "收起" : "展开"}
            </Button>
          ) : null}
        </div>
      </SwitchboardSectionHeader>

      {query.isPending ? (
        <p className="text-sm text-muted-foreground">正在读取本机技能…</p>
      ) : query.isError ? (
        <p role="alert" className="text-xs text-muted-foreground">
          {query.error instanceof Error
            ? query.error.message
            : "读取本机技能失败。"}
        </p>
      ) : data && data.skills.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          本机技能目录里还没有 SKILL.md。
        </p>
      ) : data && data.skills.length > 0 && open ? (
        <>
          <div className={ASSEMBLY_CARD_GRID_CLASS}>
            {visible.map((skill) => (
              <CatalogTile
                key={skill.id}
                density="compact"
                title={skill.name}
                description={skill.description || "没有描述"}
                accessory={
                  <span
                    title={skill.sources
                      .map((s) => SOURCE_LABEL[s])
                      .join(" / ")}
                    className="shrink-0 rounded-lg bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                  >
                    {skill.sources.map((s) => SOURCE_LABEL[s]).join(" · ")}
                  </span>
                }
              />
            ))}
          </div>
          {data.skills.length > PREVIEW_COUNT ? (
            <Button
              size="sm"
              variant="neutral"
              className="mt-2"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? "收起" : `显示全部 ${data.skills.length} 项`}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
