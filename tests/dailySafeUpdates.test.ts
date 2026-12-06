import { describe, expect, it } from "vitest";

import {
  classifyDependabotUpdate,
  parseDependabotTitle,
  planDependabotTriage,
  triagePullRequest
} from "../scripts/daily-safe-updates.mjs";

describe("daily safe update triage", () => {
  it("parses standard Dependabot titles", () => {
    expect(
      parseDependabotTitle("build(deps): bump github/codeql-action from 3.32.6 to 4.35.1")
    ).toEqual({
      dependencyName: "github/codeql-action",
      fromVersion: "3.32.6",
      toVersion: "4.35.1"
    });
  });

  it("classifies patch, minor, and major semver updates", () => {
    expect(classifyDependabotUpdate("build(deps): bump foo from 1.2.3 to 1.2.4").updateType).toBe(
      "patch"
    );
    expect(classifyDependabotUpdate("build(deps): bump foo from 1.2.3 to 1.3.0").updateType).toBe(
      "minor"
    );
    expect(classifyDependabotUpdate("build(deps): bump foo from 1.2.3 to 2.0.0").updateType).toBe(
      "major"
    );
  });

  it("references the newest duplicate and leaves older PRs for manual review", () => {
    const triagePlan = planDependabotTriage([
      {
        number: 1,
        title: "build(deps): bump foo from 1.2.3 to 1.2.5",
        author: "dependabot[bot]",
        updatedAt: "2026-03-31T00:00:00.000Z",
        labels: []
      },
      {
        number: 2,
        title: "build(deps): bump foo from 1.2.5 to 1.3.0",
        author: "dependabot[bot]",
        updatedAt: "2026-03-31T01:00:00.000Z",
        labels: []
      },
      {
        number: 3,
        title: "build(deps): bump bar from 2.0.0 to 3.0.0",
        author: "dependabot[bot]",
        updatedAt: "2026-03-31T02:00:00.000Z",
        labels: []
      }
    ]);

    expect(triagePlan.find((pullRequest) => pullRequest.number === 1)?.action).toBe("superseded");
    expect(triagePlan.find((pullRequest) => pullRequest.number === 2)?.action).toBe("automerge");
    expect(triagePlan.find((pullRequest) => pullRequest.number === 3)?.action).toBe(
      "manual-review"
    );
  });

  it("leaves superseded PRs open and posts one reference across repeated sweeps", async () => {
    const pull = {
      number: 4,
      title: "build(deps): bump foo from 1.0.0 to 1.0.1",
      author: "dependabot[bot]",
      updatedAt: "2026-11-01T00:00:00Z",
      labels: ["automerge"]
    };
    let labels = [...pull.labels];
    const comments: { user: { login: string }; body: string }[] = [];
    const client = {
      owner: "o",
      repo: "r",
      paginate: async () => comments,
      githubRequest: async (path: string, init: { method: string; body: string }) => {
        const data = init.body ? JSON.parse(init.body) : {};
        if (path === "/repos/o/r/issues/4/labels" && init.method === "POST") {
          expect(Object.keys(data)).toEqual(["labels"]);
          labels = [...new Set([...labels, ...data.labels])];
        } else if (path === "/repos/o/r/issues/4/labels/automerge" && init.method === "DELETE") {
          labels = labels.filter((label) => label !== "automerge");
        } else if (path === "/repos/o/r/issues/4/comments" && init.method === "POST") {
          comments.push({ user: { login: "github-actions[bot]" }, body: data.body });
        } else throw new Error("Unexpected mutation");
      }
    };
    await triagePullRequest(client, { ...pull, action: "superseded", supersededBy: 5 });
    await triagePullRequest(client, { ...pull, labels, action: "superseded", supersededBy: 5 });
    expect(labels).toEqual(["manual-review", "superseded"]);
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toContain("#5");
    expect(planDependabotTriage([{ ...pull, labels }])[0].action).toBe("superseded");
  });

  it("preserves labels and human vetoes added after the sweep read the PR", async () => {
    const labels = new Set(["user-label", "manual-review", "superseded", "needs-rebase"]);
    const client = {
      owner: "o",
      repo: "r",
      githubRequest: async (path: string, init: { method: string; body?: string }) => {
        if (path === "/repos/o/r/issues/2/labels" && init.method === "POST") {
          for (const label of JSON.parse(init.body ?? "{}").labels) labels.add(label);
        } else if (path === "/repos/o/r/issues/2/labels/needs-rebase" && init.method === "DELETE")
          labels.delete("needs-rebase");
        else throw new Error("Unexpected label write");
      }
    };
    await triagePullRequest(client, {
      number: 2,
      action: "automerge",
      mergeableState: "clean",
      labels: ["needs-rebase"]
    });
    expect([...labels].sort()).toEqual(["automerge", "manual-review", "superseded", "user-label"]);
  });

  it("keeps @types/vscode bumps in manual review even when semver looks safe", () => {
    const triagePlan = planDependabotTriage([
      {
        number: 10,
        title: "build(deps-dev): bump @types/vscode from 1.110.0 to 1.116.0",
        author: "dependabot[bot]",
        updatedAt: "2026-04-18T00:00:00.000Z",
        labels: []
      }
    ]);

    expect(triagePlan[0]?.action).toBe("manual-review");
  });
});
