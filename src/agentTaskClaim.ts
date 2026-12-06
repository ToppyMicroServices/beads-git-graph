import { type BeadItem, normalizeBeadStatus, normalizeBeadType } from "./beadsData";

type ClaimItem = Pick<BeadItem, "id" | "type" | "status" | "assignee" | "dependencyIds">;

export function claimArgs(issueId: string, actor: string) {
  return [
    "update",
    issueId,
    "--if-assignee",
    "",
    "--if-status",
    "open",
    "--assignee",
    actor,
    "--status",
    "in_progress"
  ];
}

export function releaseClaimArgs(issueId: string, actor: string, status = "in_progress") {
  return [
    "update",
    issueId,
    "--if-assignee",
    actor,
    "--if-status",
    status,
    "--assignee",
    "",
    "--status",
    status === "in_progress" ? "open" : status
  ];
}

// While a workspace edit or a handoff is durable, a task must not be reopened.
// A failed rollback deliberately leaves ownership intact for manual recovery.
export class ExecutionClaim {
  owned = false;
  private retain = false;

  constructor(
    private readonly issueId: string,
    private readonly actor: string,
    private readonly run: (args: string[]) => Promise<string>
  ) {}
  async acquire() {
    await this.run(claimArgs(this.issueId, this.actor));
    this.owned = true;
  }
  retainForHandoff() {
    this.retain = true;
  }
  async rollback(applied: { rollback(): Promise<void> }) {
    this.retain = true;
    await applied.rollback();
    this.retain = false;
  }
  async releaseIfOwned() {
    if (this.owned && !this.retain) await this.run(releaseClaimArgs(this.issueId, this.actor));
  }
}

// bd ready excludes an in-progress task. Read the claim and its current blocking
// dependencies again before generation, finalization, and after human review.
export async function readOwnedDependencies(
  issueId: string,
  actor: string,
  load: (ids: string[]) => Promise<ClaimItem[]>
) {
  const task = (await load([issueId])).find((item) => item.id === issueId);
  if (
    !task ||
    normalizeBeadType(task.type) === "epic" ||
    normalizeBeadStatus(task.status) !== "in_progress" ||
    task.assignee !== actor
  ) {
    throw new Error(
      `Execution claim for ${issueId} is no longer owned by this run. Refresh the Tasks view.`
    );
  }
  // A missing or reopened prerequisite, including a transitive one, blocks work.
  const byId = new Map<string, string[]>();
  let frontier = [...new Set(task.dependencyIds)];
  while (frontier.length) {
    const records = new Map((await load(frontier)).map((item) => [item.id, item]));
    const next = new Set<string>();
    for (const id of frontier) {
      const item = records.get(id);
      if (!item || normalizeBeadStatus(item.status) !== "closed")
        throw new Error(`Dependency ${id} of ${issueId} is no longer closed.`);
      byId.set(id, item.dependencyIds);
      for (const dependency of item.dependencyIds) next.add(dependency);
    }
    frontier = [...next].filter((id) => !byId.has(id));
  }
  // Resolve leaves first, rejecting closed cycles just like the local ready query.
  const remaining = new Map<string, number>();
  const parents = new Map<string, string[]>();
  const leaves: string[] = [];
  for (const [id, dependencies] of byId) {
    remaining.set(id, dependencies.length);
    if (!dependencies.length) leaves.push(id);
    for (const dep of dependencies) parents.set(dep, [...(parents.get(dep) ?? []), id]);
  }
  for (let i = 0; i < leaves.length; i++) {
    for (const parent of parents.get(leaves[i]) ?? []) {
      const count = (remaining.get(parent) ?? 0) - 1;
      remaining.set(parent, count);
      if (!count) leaves.push(parent);
    }
  }
  if (leaves.length !== byId.size) throw new Error(`Dependencies for ${issueId} contain a cycle.`);
  return task.dependencyIds;
}
