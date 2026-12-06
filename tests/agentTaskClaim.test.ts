import { expect, it } from "vitest";

import { readOwnedDependencies } from "../src/agentTaskClaim";

it("requires the same owner and all closed, acyclic dependencies before publishing", async () => {
  const row = (id: string, status: string, dependencyIds: string[] = [], assignee = "") => ({
    id,
    status,
    dependencyIds,
    assignee,
    type: "task"
  });
  const task = row("run", "in_progress", ["a"], "mine");
  const a = row("a", "closed", ["b"]);
  const b = row("b", "closed");
  const rows = [task, a, b];
  const read = () =>
    readOwnedDependencies("run", "mine", async (ids) => rows.filter((row) => ids.includes(row.id)));
  expect(await read()).toEqual(["a"]);
  b.status = "open";
  await expect(read()).rejects.toThrow("no longer closed");
  b.status = "closed";
  b.dependencyIds = ["a"];
  await expect(read()).rejects.toThrow("cycle");
  task.assignee = "other";
  await expect(read()).rejects.toThrow("no longer owned");
});
