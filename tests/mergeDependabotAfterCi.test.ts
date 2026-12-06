import { describe, expect, it, vi } from "vitest";

import {
  mergeCurrentUpdate,
  mergeDependabotAfterCi
} from "../scripts/merge-dependabot-after-ci.mjs";

const repo = "example/project";
const head = "a".repeat(40);
const base = "b".repeat(40);
const event = {
  repository: { full_name: repo, default_branch: "main" },
  workflow_run: {
    event: "pull_request",
    conclusion: "success",
    actor: { login: "dependabot[bot]" },
    head_repository: { full_name: repo },
    head_sha: head,
    pull_requests: [{ number: 1 }]
  }
};
const pull = {
  title: "build(deps): bump foo from 1.0.0 to 1.1.0",
  state: "open",
  draft: false,
  user: { login: "dependabot[bot]" },
  base: { repo: { full_name: repo }, ref: "main", sha: base },
  head: { repo: { full_name: repo }, sha: head },
  labels: [{ name: "automerge" }],
  mergeable_state: "clean"
};

function fixture(snapshot = pull, ancestor = base, mergeError?: string) {
  return vi.fn((args: string[]) => {
    if (args[0] === "api" && args[1] === `repos/${repo}/pulls/1`) return JSON.stringify(snapshot);
    if (args[0] === "api" && args[1] === `repos/${repo}/compare/${base}...${head}?per_page=1`)
      return ancestor;
    if (args[0] !== "pr" || args[1] !== "merge") throw new Error("Unexpected command");
    if (mergeError) throw Object.assign(new Error(mergeError), { stderr: mergeError });
    return "";
  });
}

describe("Dependabot merge after CI", () => {
  it("pins the merge to the tested head", () => {
    const gh = fixture();
    expect(mergeDependabotAfterCi(event, gh)).toContain("Merged #1");
    expect(gh).toHaveBeenLastCalledWith([
      "pr",
      "merge",
      "1",
      "--repo",
      repo,
      "--squash",
      "--delete-branch",
      "--match-head-commit",
      head
    ]);
  });
  it("ignores fork runs before any authenticated request", () => {
    const gh = fixture();
    expect(
      mergeDependabotAfterCi(
        {
          ...event,
          workflow_run: { ...event.workflow_run, head_repository: { full_name: "other/fork" } }
        },
        gh
      )
    ).toContain("Skipped");
    expect(gh).not.toHaveBeenCalled();
  });
  it.each([
    { ...pull, head: { ...pull.head, sha: "c".repeat(40) } },
    { ...pull, user: { login: "contributor" } },
    { ...pull, labels: [...pull.labels, { name: "manual-review" }] },
    { ...pull, state: "closed" },
    { ...pull, title: "build(deps): bump foo from 1.0.0 to 2.0.0" },
    { ...pull, title: "build(deps): bump @types/vscode from 1.0.0 to 1.1.0" },
    { ...pull, mergeable_state: "behind" }
  ])("does not merge a changed or ineligible PR", (snapshot) => {
    const gh = fixture(snapshot);
    expect(mergeDependabotAfterCi(event, gh)).toMatch(/Skipped|Deferred/);
    expect(gh).toHaveBeenCalledTimes(1);
  });
  it("defers if the current base is no longer in the tested head", () => {
    const gh = fixture(pull, "c".repeat(40));
    expect(mergeDependabotAfterCi(event, gh)).toContain("rebase");
    expect(gh).toHaveBeenCalledTimes(2);
  });
  it("requires successful checks in the daily path and rejects lookalike changelog PRs", () => {
    const gh = vi.fn((args: string[]) =>
      args[0] === "api" ? JSON.stringify(pull) : JSON.stringify([{ bucket: "pending" }])
    );
    expect(mergeCurrentUpdate(event.repository, 1, "dependabot", null, gh)).toContain(
      "required checks"
    );
    expect(gh).toHaveBeenCalledTimes(2);
    expect(mergeCurrentUpdate(event.repository, 1, "changelog", null, gh)).toContain(
      "not the repository"
    );
  });
  it("distinguishes an absent daily check from a GitHub API failure", () => {
    const call = (message: string) => (args: string[]) => {
      if (args[0] === "api") return JSON.stringify(pull);
      throw Object.assign(new Error(message), { stderr: message });
    };
    expect(
      mergeCurrentUpdate(
        event.repository,
        1,
        "dependabot",
        null,
        call("no required checks reported on the 'dependabot/foo' branch")
      )
    ).toContain("Deferred");
    expect(() =>
      mergeCurrentUpdate(
        event.repository,
        1,
        "dependabot",
        null,
        call("GraphQL: API rate limit exceeded")
      )
    ).toThrow("API rate limit");
  });
  it("defers a rejected concurrent merge but surfaces authentication and API failures", () => {
    expect(
      mergeDependabotAfterCi(
        event,
        fixture(
          pull,
          base,
          "GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)"
        )
      )
    ).toContain("Deferred");
    expect(() =>
      mergeDependabotAfterCi(event, fixture(pull, base, "Resource not accessible by integration"))
    ).toThrow("Resource not accessible");
    expect(() =>
      mergeDependabotAfterCi(event, () => {
        throw new Error("API timeout");
      })
    ).toThrow("API timeout");
  });
});
