import { describe, expect, it } from "vitest";

import { buildDailyMaintenanceBody, collectCount } from "../scripts/daily-maintenance-report.mjs";

describe("public maintenance report", () => {
  const earlier = "2026-12-05T10:40:48.795Z";
  const now = "2026-12-06T10:40:48.795Z";
  it("publishes only counts and canonical links, including verified empty feeds", () => {
    const data = {
      pulls: { count: 2, title: "PRIVATE-PR-TITLE" },
      "code-scanning": { count: 1, title: "PRIVATE-RULE" },
      dependabot: { count: 0 }
    };
    const text = buildDailyMaintenanceBody("owner/repo", now, data);
    expect(text).toContain(`| Dependabot | Available | 0 | ${now} |`);
    expect(text).toContain("https://github.com/owner/repo/security/code-scanning");
    expect(text).not.toContain("PRIVATE");
  });
  it("retains the last success for failed feeds without echoing previous detail or exception bodies", () => {
    const previous =
      buildDailyMaintenanceBody("owner/repo", earlier, {
        pulls: { count: 1 },
        "code-scanning": { count: 1 },
        dependabot: { count: 2 }
      }) + "\nPRIVATE";
    const text = buildDailyMaintenanceBody(
      "owner/repo",
      now,
      {
        pulls: { count: 0 },
        "code-scanning": { partial: true, httpStatus: 403 },
        dependabot: { httpStatus: 403, message: "PRIVATE" }
      },
      previous
    );
    expect(text).toContain(`| Code scanning | Incomplete pagination (HTTP 403) | — | ${earlier} |`);
    expect(text).toContain(`| Dependabot | Unavailable (HTTP 403) | — | ${earlier} |`);
    expect(text).not.toContain("PRIVATE");
  });
  it("counts all pages and rejects a partial or malformed second page", async () => {
    expect(
      await collectCount(async (next: string) =>
        next ? { items: [{}], next: null } : { items: [{}, {}], next: "next" }
      )
    ).toBe(3);
    await expect(
      collectCount(async (next: string) => {
        if (next) throw Object.assign(new Error("private response"), { httpStatus: 403 });
        return { items: [{}], next: "next" };
      })
    ).rejects.toMatchObject({ partial: true, httpStatus: 403 });
    await expect(collectCount(async () => ({ items: {}, next: null }))).rejects.toMatchObject({
      partial: false
    });
  });
});
