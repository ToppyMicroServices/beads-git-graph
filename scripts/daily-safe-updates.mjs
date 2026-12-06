import { pathToFileURL } from "node:url";

import { buildGitHubApiUrl, resolveGitHubNextPath } from "./github-api-utils.mjs";

const API_VERSION = "2022-11-28";
const DEPENDABOT_LOGIN = "dependabot[bot]";
const LABELS = {
  automerge: {
    name: "automerge",
    color: "0E8A16",
    description: "Dependabot patch and minor updates eligible for auto-merge"
  },
  manualReview: {
    name: "manual-review",
    color: "D93F0B",
    description: "Dependency update requires manual review before merging"
  },
  needsRebase: {
    name: "needs-rebase",
    color: "FBCA04",
    description: "Dependabot was asked to rebase this pull request"
  },
  superseded: {
    name: "superseded",
    color: "6E7781",
    description: "Older dependency update replaced by a newer open pull request"
  }
};

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseSemver(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(version.trim());
  if (match === null) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10)
  };
}

function compareSemverDesc(left, right) {
  if (left.major !== right.major) return right.major - left.major;
  if (left.minor !== right.minor) return right.minor - left.minor;
  return right.patch - left.patch;
}

export function parseDependabotTitle(title) {
  const match = /^build\(deps(?:-dev)?\): bump (.+?) from (\S+) to (\S+)$/.exec(title.trim());
  if (match === null) return null;
  return {
    dependencyName: match[1],
    fromVersion: match[2],
    toVersion: match[3]
  };
}

export function classifyDependabotUpdate(title) {
  const parsedTitle = parseDependabotTitle(title);
  if (parsedTitle === null) {
    return {
      dependencyName: null,
      fromVersion: null,
      toVersion: null,
      updateType: "unknown"
    };
  }

  const fromVersion = parseSemver(parsedTitle.fromVersion);
  const toVersion = parseSemver(parsedTitle.toVersion);
  if (fromVersion === null || toVersion === null) {
    return {
      ...parsedTitle,
      updateType: "unknown"
    };
  }

  let updateType = "patch";
  if (fromVersion.major !== toVersion.major) {
    updateType = "major";
  } else if (fromVersion.minor !== toVersion.minor) {
    updateType = "minor";
  }

  return {
    ...parsedTitle,
    updateType: updateType
  };
}

export function planDependabotTriage(pullRequests) {
  const dependabotPullRequests = pullRequests
    .filter((pullRequest) => pullRequest.author === DEPENDABOT_LOGIN)
    .map((pullRequest) => ({
      ...pullRequest,
      dependency: classifyDependabotUpdate(pullRequest.title)
    }));

  const supersededBy = new Map();
  const pullRequestsByDependency = new Map();

  for (const pullRequest of dependabotPullRequests) {
    if (pullRequest.dependency.dependencyName === null) continue;
    const list = pullRequestsByDependency.get(pullRequest.dependency.dependencyName) ?? [];
    list.push(pullRequest);
    pullRequestsByDependency.set(pullRequest.dependency.dependencyName, list);
  }

  for (const dependencyPullRequests of pullRequestsByDependency.values()) {
    if (dependencyPullRequests.length < 2) continue;

    const rankedPullRequests = [...dependencyPullRequests].sort((left, right) => {
      const leftVersion = parseSemver(left.dependency.toVersion ?? "");
      const rightVersion = parseSemver(right.dependency.toVersion ?? "");
      if (leftVersion !== null && rightVersion !== null) {
        const versionComparison = compareSemverDesc(leftVersion, rightVersion);
        if (versionComparison !== 0) return versionComparison;
      }
      return right.number - left.number;
    });

    for (const pullRequest of rankedPullRequests.slice(1)) {
      supersededBy.set(pullRequest.number, rankedPullRequests[0].number);
    }
  }

  return pullRequests.map((pullRequest) => {
    if (pullRequest.author !== DEPENDABOT_LOGIN) {
      return {
        ...pullRequest,
        dependency: null,
        action: "ignore"
      };
    }

    const dependency = classifyDependabotUpdate(pullRequest.title);
    if (
      supersededBy.has(pullRequest.number) ||
      pullRequest.labels.includes(LABELS.superseded.name)
    ) {
      return {
        ...pullRequest,
        dependency: dependency,
        action: "superseded",
        supersededBy: supersededBy.get(pullRequest.number)
      };
    }

    if (
      dependency.dependencyName === "@types/vscode" ||
      pullRequest.labels.includes(LABELS.manualReview.name)
    ) {
      return {
        ...pullRequest,
        dependency: dependency,
        action: "manual-review"
      };
    }

    if (dependency.updateType === "patch" || dependency.updateType === "minor") {
      return {
        ...pullRequest,
        dependency: dependency,
        action: "automerge"
      };
    }

    return {
      ...pullRequest,
      dependency: dependency,
      action: "manual-review"
    };
  });
}

function createGithubClient() {
  const token = requireEnv("GITHUB_TOKEN");
  const repository = requireEnv("GITHUB_REPOSITORY");
  const [owner, repo] = repository.split("/");
  const apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com";

  async function githubRequest(path, init = {}) {
    const response = await fetch(buildGitHubApiUrl(apiUrl, path), {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": API_VERSION,
        ...init.headers
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw Object.assign(
        new Error(`${init.method ?? "GET"} ${path} failed (${response.status}): ${errorText}`),
        { status: response.status }
      );
    }

    if (response.status === 204) return null;
    return response.json();
  }

  async function paginate(path) {
    const results = [];
    let nextPath = path;

    while (nextPath !== null) {
      const response = await fetch(buildGitHubApiUrl(apiUrl, nextPath), {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": API_VERSION
        }
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`GET ${nextPath} failed (${response.status}): ${errorText}`);
      }

      const page = await response.json();
      results.push(...page);

      const linkHeader = response.headers.get("link") ?? "";
      const nextMatch = linkHeader.match(/<([^>]+)>; rel="next"/);
      nextPath = nextMatch === null ? null : resolveGitHubNextPath(apiUrl, nextMatch[1]);
    }

    return results;
  }

  return {
    owner,
    repo,
    githubRequest,
    paginate
  };
}

async function ensureLabelExists(githubClient, label) {
  try {
    await githubClient.githubRequest(`/repos/${githubClient.owner}/${githubClient.repo}/labels`, {
      method: "POST",
      body: JSON.stringify(label)
    });
  } catch (error) {
    if (!String(error.message).includes("(422)")) {
      throw error;
    }
  }
}

async function readOpenPullRequests(githubClient) {
  const issues = await githubClient.paginate(
    `/repos/${githubClient.owner}/${githubClient.repo}/issues?state=open&per_page=100`
  );
  const openPullRequestIssues = issues.filter((issue) => issue.pull_request !== undefined);

  return Promise.all(
    openPullRequestIssues.map(async (issue) => {
      const pullRequest = await githubClient.githubRequest(
        `/repos/${githubClient.owner}/${githubClient.repo}/pulls/${issue.number}`
      );
      return {
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
        author: issue.user?.login ?? "unknown",
        updatedAt: issue.updated_at,
        labels: (issue.labels ?? []).map((label) =>
          typeof label === "string" ? label : (label.name ?? "")
        ),
        draft: pullRequest.draft,
        mergeableState: pullRequest.mergeable_state ?? "unknown"
      };
    })
  );
}

async function updateTriageLabels(client, pull, add, remove) {
  const path = `/repos/${client.owner}/${client.repo}/issues/${pull.number}/labels`;
  const missing = add.filter((name) => !pull.labels.includes(name));
  if (missing.length > 0)
    await client.githubRequest(path, { method: "POST", body: JSON.stringify({ labels: missing }) });
  for (const name of remove.filter((name) => pull.labels.includes(name))) {
    try {
      await client.githubRequest(`${path}/${encodeURIComponent(name)}`, { method: "DELETE" });
    } catch (error) {
      if (error.status !== 404) throw error;
      const current = await client.paginate(`${path}?per_page=100`);
      if (current.some((label) => label.name === name)) throw error;
    }
  }
}

async function addComment(githubClient, pullRequestNumber, body) {
  await githubClient.githubRequest(
    `/repos/${githubClient.owner}/${githubClient.repo}/issues/${pullRequestNumber}/comments`,
    {
      method: "POST",
      body: JSON.stringify({ body })
    }
  );
}

export async function triagePullRequest(githubClient, pullRequest) {
  const { automerge, manualReview, needsRebase, superseded } = LABELS;
  if (pullRequest.action === "superseded") {
    await updateTriageLabels(
      githubClient,
      pullRequest,
      [manualReview.name, superseded.name],
      [automerge.name, needsRebase.name]
    );
    if (pullRequest.supersededBy) {
      const marker = `<!-- beads-superseded-by:${pullRequest.supersededBy} -->`;
      const comments = await githubClient.paginate(
        `/repos/${githubClient.owner}/${githubClient.repo}/issues/${pullRequest.number}/comments?per_page=100`
      );
      if (
        !comments.some(
          (comment) =>
            comment.user?.login === "github-actions[bot]" && comment.body?.includes(marker)
        )
      ) {
        await addComment(
          githubClient,
          pullRequest.number,
          `Newer update #${pullRequest.supersededBy} covers this dependency. This PR remains open for manual review.\n\n${marker}`
        );
      }
    }
    return;
  }

  if (pullRequest.action === "automerge") {
    const behind = pullRequest.mergeableState === "behind";
    if (behind && !pullRequest.labels.includes(needsRebase.name)) {
      await addComment(githubClient, pullRequest.number, "@dependabot rebase");
    }
    await updateTriageLabels(
      githubClient,
      pullRequest,
      behind ? [automerge.name, needsRebase.name] : [automerge.name],
      behind ? [] : [needsRebase.name]
    );
    return;
  }
  await updateTriageLabels(
    githubClient,
    pullRequest,
    [manualReview.name],
    [automerge.name, needsRebase.name]
  );
}

export async function main() {
  const githubClient = createGithubClient();
  await Promise.all(Object.values(LABELS).map((label) => ensureLabelExists(githubClient, label)));

  const openPullRequests = await readOpenPullRequests(githubClient);
  const triagedPullRequests = planDependabotTriage(openPullRequests);

  for (const pullRequest of triagedPullRequests) {
    if (pullRequest.action === "ignore") continue;
    await triagePullRequest(githubClient, pullRequest);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
