import { buildDailyMaintenanceBody, collectCount, feeds } from "./daily-maintenance-report.mjs";
import { buildGitHubApiUrl, resolveGitHubNextPath } from "./github-api-utils.mjs";

const repository = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
if (!repository || !token) throw new Error("Missing repository or GitHub token");
const apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com";
const root = `/repos/${repository}`;
const issueTitle = "Daily GitHub Maintenance";
const label = "daily-update";

async function request(path, options = {}) {
  const response = await fetch(buildGitHubApiUrl(apiUrl, path), {
    ...options,
    redirect: "error",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    }
  });
  if (!response.ok)
    throw Object.assign(new Error(`GitHub request failed (HTTP ${response.status})`), {
      httpStatus: response.status
    });
  return response;
}

async function page(path) {
  const response = await request(path);
  const nextLink = response.headers.get("link")?.match(/<([^>]+)>; rel="next"/)?.[1];
  return {
    items: await response.json(),
    next: nextLink ? resolveGitHubNextPath(apiUrl, nextLink) : null
  };
}

async function findReport() {
  let path = `${root}/issues?state=all&labels=${label}&per_page=100`;
  while (path) {
    const result = await page(path);
    const issue = result.items.find(
      (item) =>
        !item.pull_request &&
        item.title === issueTitle &&
        item.user?.login === "github-actions[bot]"
    );
    if (issue) return issue;
    path = result.next;
  }
  return null;
}

const generatedAt = new Date().toISOString();
const previous = await findReport();
const results = {};
await Promise.all(
  feeds.map(async (feed) => {
    try {
      const feedPath = `${root}/${feed.api}`;
      const paths = new Set([feedPath]);
      const repositoryId = process.env.GITHUB_REPOSITORY_ID;
      if (repositoryId && /^\d+$/.test(repositoryId))
        paths.add(`/repositories/${repositoryId}/${feed.api}`);
      const first = `${feedPath}?state=open&per_page=100`;
      results[feed.key] = {
        count: await collectCount((next) => {
          if (next && !paths.has(next.split("?")[0]))
            throw new Error("Unexpected feed pagination path");
          return page(next ?? first);
        })
      };
    } catch (error) {
      results[feed.key] = { httpStatus: error.httpStatus, partial: error.partial };
    }
  })
);
if (Number.isSafeInteger(results.dependabot.count))
  console.log(`Open Dependabot alerts: ${results.dependabot.count} (collected ${generatedAt})`);
const body = buildDailyMaintenanceBody(repository, generatedAt, results, previous?.body);
if (previous) {
  await request(`${root}/issues/${previous.number}`, {
    method: "PATCH",
    body: JSON.stringify({ body })
  });
} else {
  try {
    await request(`${root}/labels`, {
      method: "POST",
      body: JSON.stringify({
        name: label,
        color: "1D76DB",
        description: "Daily GitHub maintenance summary"
      })
    });
  } catch (error) {
    if (error.httpStatus !== 422) throw error;
    await request(`${root}/labels/${label}`);
  }
  await request(`${root}/issues`, {
    method: "POST",
    body: JSON.stringify({ title: issueTitle, body, labels: [label] })
  });
}
if (feeds.some((feed) => results[feed.key].count === undefined))
  throw new Error("The maintenance report was updated with unavailable sources.");
