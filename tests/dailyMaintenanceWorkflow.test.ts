import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("updates only the existing bot report body with safe aggregates even after partial pagination", async () => {
  vi.stubEnv("GITHUB_REPOSITORY", "owner/demo");
  vi.stubEnv("GITHUB_API_URL", "https://api.github.com");
  vi.stubEnv("GITHUB_TOKEN", "fixture-default");
  vi.stubEnv("DEPENDABOT_ALERTS_TOKEN", "fixture-dependabot");
  const publications: Array<Record<string, string>> = [];
  const respond = (data: unknown, status = 200, headers = {}) =>
    new Response(JSON.stringify(data), { status, headers });
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const path = new URL(url);
    const token = new Headers(options.headers).get("Authorization");
    const dependabot = path.pathname.endsWith("/dependabot/alerts");
    expect(token).toBe(dependabot ? "Bearer fixture-dependabot" : "Bearer fixture-default");
    if (path.pathname.endsWith("/issues/22") && options.method === "PATCH") {
      publications.push(JSON.parse(String(options.body)));
      return respond({});
    }
    if (path.pathname.endsWith("/issues"))
      return respond([
        {
          title: "Daily GitHub Maintenance",
          user: { login: "github-actions[bot]" },
          number: 22,
          body: "private old report"
        }
      ]);
    if (path.pathname.endsWith("/pulls")) return respond([]);
    if (dependabot) return respond({ message: "private permission information" }, 403);
    if (path.pathname.endsWith("/code-scanning/alerts") && !path.searchParams.has("page"))
      return respond([{ private: "private alert detail" }], 200, {
        link: '<https://api.github.com/repos/owner/demo/code-scanning/alerts?page=2>; rel="next"'
      });
    if (path.pathname.endsWith("/code-scanning/alerts"))
      return respond({ message: "private alert failure" }, 503);
    throw new Error("Unexpected route");
  });
  await expect(import("../scripts/daily-maintenance.mjs")).rejects.toThrow("unavailable sources");
  expect(publications).toHaveLength(1);
  expect(Object.keys(publications[0])).toEqual(["body"]);
  expect(publications[0].body).toContain("Incomplete pagination (HTTP 503)");
  expect(publications[0].body).toContain("Unavailable (HTTP 403)");
  expect(publications[0].body).toContain("Available | 0");
  expect(publications[0].body).not.toContain("private");
});
