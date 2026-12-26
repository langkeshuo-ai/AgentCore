import { describe, expect, it } from "vitest";
import { findMatchingLocalRoot } from "../RepositoryPushStatus";

describe("findMatchingLocalRoot", () => {
  const repository = {
    nameWithOwner: "agentcore/AgentCore",
    description: null,
    private: true,
    fork: false,
    language: "TypeScript",
    pushedAt: null,
    url: "https://github.com/agentcore/AgentCore",
  };

  it("matches a same-name local root without treating GitHub data as local state", () => {
    expect(
      findMatchingLocalRoot(repository, [
        { id: "other", name: "other", absPath: "C:\\work\\other" },
        { id: "agent", name: "AgentCore", absPath: "C:\\work\\AgentCore" },
      ]),
    ).toMatchObject({ id: "agent" });
  });

  it("does not match missing or unrelated roots", () => {
    expect(
      findMatchingLocalRoot(repository, [
        {
          id: "missing",
          name: "AgentCore",
          absPath: "C:\\work\\AgentCore",
          missing: true,
        },
        { id: "other", name: "other", absPath: "C:\\work\\other" },
      ]),
    ).toBeNull();
  });
});
