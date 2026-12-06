import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

import { expect, it } from "vitest";

import { applyAgentWorkspaceEdit, readAgentWorkspaceTarget } from "../src/agentWorkspaceEdit";
import { DirtyEditorRegistry } from "../src/dirtyEditorRegistry";

it("preserves an unsaved target held by another window both on apply and rollback", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "beads-dirty-"));
  const first = new DirtyEditorRegistry(path.join(root, "registry"));
  const second = new DirtyEditorRegistry(path.join(root, "registry"));
  try {
    const file = path.join(root, "saved.txt");
    const previous = "An existing file owned by the user.\n";
    const candidate = "An updated candidate that the user has explicitly reviewed.\n";
    await fs.writeFile(file, previous);
    const snapshot = await readAgentWorkspaceTarget(root, "saved.txt");
    const guard = () => first.assertWritable(file);
    second.setDirty(file, true);
    await expect(
      applyAgentWorkspaceEdit(root, "saved.txt", candidate, snapshot, guard)
    ).rejects.toThrow("unsaved");
    expect(await fs.readFile(file, "utf8")).toBe(previous);
    first.setDirty(file, true);
    second.setDirty(file, false);
    expect(guard).toThrow("unsaved");
    first.setDirty(file, false);
    const applied = await applyAgentWorkspaceEdit(root, "saved.txt", candidate, snapshot, guard);
    second.setDirty(file, true);
    await expect(applied.rollback()).rejects.toThrow("unsaved");
    expect(await fs.readFile(file, "utf8")).toBe(candidate);
  } finally {
    first.dispose();
    second.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
