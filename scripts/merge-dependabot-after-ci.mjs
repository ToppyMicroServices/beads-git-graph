import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { classifyDependabotUpdate } from "./daily-safe-updates.mjs";

const bot = "dependabot[bot]";
const shaPattern = /^[0-9a-f]{40}$/;

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function mergeDependabotAfterCi(event, runGh = gh) {
  const run = event.workflow_run;
  const repo = event.repository.full_name;
  if (
    run.event !== "pull_request" ||
    run.conclusion !== "success" ||
    run.actor?.login !== bot ||
    run.head_repository?.full_name !== repo ||
    !shaPattern.test(run.head_sha) ||
    run.pull_requests?.length !== 1
  )
    return "Skipped: no single Dependabot pull request with successful CI from this repository.";

  return mergeCurrentUpdate(
    event.repository,
    run.pull_requests[0].number,
    "dependabot",
    run.head_sha,
    runGh
  );
}

export function mergeCurrentUpdate(repository, number, kind, testedHead, runGh = gh) {
  const repo = repository.full_name;
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid pull request number");
  const pull = JSON.parse(runGh(["api", `repos/${repo}/pulls/${number}`]));
  const head = pull.head?.sha;
  if (
    pull.state !== "open" ||
    pull.draft ||
    pull.base?.repo?.full_name !== repo ||
    pull.base?.ref !== repository.default_branch ||
    pull.head?.repo?.full_name !== repo ||
    !shaPattern.test(head) ||
    (testedHead && head !== testedHead)
  ) {
    return `Skipped #${number}: the current PR is not eligible at the requested revision.`;
  }
  if (kind === "changelog") {
    if (
      pull.user?.login !== "github-actions[bot]" ||
      pull.head.ref !== "automation/daily-changelog"
    ) {
      return `Skipped #${number}: not the repository's automated changelog PR.`;
    }
  } else if (kind === "dependabot") {
    const dependency = classifyDependabotUpdate(pull.title);
    const labels = new Set(pull.labels.map((label) => label.name));
    if (
      pull.user?.login !== bot ||
      !labels.has("automerge") ||
      ["manual-review", "needs-rebase", "superseded"].some((label) => labels.has(label)) ||
      dependency.dependencyName === "@types/vscode" ||
      !["minor", "patch"].includes(dependency.updateType)
    ) {
      return `Skipped #${number}: the current update is not eligible for automatic merging.`;
    }
  } else throw new Error("Invalid update type");
  if (pull.mergeable_state !== "clean") {
    return `Deferred #${number}: GitHub reports merge state ${pull.mergeable_state}.`;
  }
  if (!testedHead) {
    let checks;
    try {
      checks = JSON.parse(
        runGh(["pr", "checks", String(number), "--repo", repo, "--required", "--json", "bucket"])
      );
    } catch (error) {
      if (
        !/^no (required )?checks reported on the '[^'\n]+' branch$/.test(
          String(error.stderr).trim()
        )
      )
        throw error;
      return `Deferred #${number}: no required checks reported.`;
    }
    if (checks.length === 0 || !checks.every((check) => check.bucket === "pass"))
      return `Deferred #${number}: required checks have not passed.`;
  }
  const base = pull.base.sha;
  if (!shaPattern.test(base)) throw new Error("Invalid base commit");
  const ancestor = runGh([
    "api",
    `repos/${repo}/compare/${base}...${head}?per_page=1`,
    "--jq",
    ".merge_base_commit.sha"
  ]);
  if (ancestor !== base) return `Deferred #${number}: rebase and fresh CI are needed.`;

  try {
    runGh([
      "pr",
      "merge",
      String(number),
      "--repo",
      repo,
      "--squash",
      "--delete-branch",
      "--match-head-commit",
      head
    ]);
  } catch (error) {
    if (
      String(error.stderr).includes("Head branch was modified. Review and try the merge again.")
    ) {
      return `Deferred #${number}: the head changed before merging. Fresh CI is required.`;
    }
    // GitHub refuses the mutation when another PR updates the base during the merge.
    if (!String(error.stderr).includes("Base branch was modified. Review and try the merge again."))
      throw error;
    return `Deferred #${number}: GitHub rejected the merge because the base moved. The daily sweep will recheck.`;
  }
  return `Merged #${number} at its tested head ${head}.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const [kind, number] = process.argv.slice(2);
  const result = kind
    ? mergeCurrentUpdate(event.repository, Number(number), kind)
    : mergeDependabotAfterCi(event);
  process.stdout.write(result + "\n");
}
