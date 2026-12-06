export const feeds = [
  { key: "pulls", name: "Pull requests", dashboard: "pulls", api: "pulls" },
  {
    key: "code-scanning",
    name: "Code scanning",
    dashboard: "security/code-scanning",
    api: "code-scanning/alerts"
  },
  {
    key: "dependabot",
    name: "Dependabot",
    dashboard: "security/dependabot",
    api: "dependabot/alerts"
  }
];

export function buildDailyMaintenanceBody(repository, generatedAt, results, previousBody = "") {
  const lastSuccess = new Map();
  for (const match of previousBody.matchAll(
    /<!-- maintenance-last-success:(pulls|code-scanning|dependabot):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) -->/g
  )) {
    if (Number.isFinite(Date.parse(match[2])) && match[2] <= generatedAt)
      lastSuccess.set(match[1], match[2]);
  }
  const lines = [
    "# Daily GitHub Maintenance",
    "",
    `Collection attempted: ${generatedAt}`,
    "",
    "| Source | Collection status | Open | Last successful collection (UTC) | Dashboard |",
    "| --- | --- | ---: | --- | --- |"
  ];
  for (const feed of feeds) {
    const result = results[feed.key];
    const available = Number.isSafeInteger(result?.count) && result.count >= 0;
    if (available) lastSuccess.set(feed.key, generatedAt);
    const failure = result?.partial ? "Incomplete pagination" : "Unavailable";
    const status = available
      ? "Available"
      : failure + (Number.isInteger(result?.httpStatus) ? ` (HTTP ${result.httpStatus})` : "");
    lines.push(
      `| ${feed.name} | ${status} | ${available ? result.count : "—"} | ${lastSuccess.get(feed.key) ?? "Unknown"} | [${feed.name}](https://github.com/${repository}/${feed.dashboard}) |`
    );
  }
  lines.push(
    "",
    "Alert details are available to authorized readers in the security dashboards.",
    ""
  );
  for (const [source, timestamp] of lastSuccess)
    lines.push(`<!-- maintenance-last-success:${source}:${timestamp} -->`);
  return lines.join("\n");
}

export async function collectCount(readPage) {
  let count = 0;
  let next;
  do {
    try {
      const page = await readPage(next);
      if (!Array.isArray(page.items)) throw new Error("Invalid feed response");
      count += page.items.length;
      next = page.next;
    } catch (error) {
      throw Object.assign(new Error("Feed collection failed"), {
        partial: Boolean(next),
        httpStatus: error.httpStatus
      });
    }
  } while (next);
  return count;
}
