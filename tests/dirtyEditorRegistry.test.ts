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

it("preserves a handed-off file after an ambiguous response and rejects ownership lost just before publication", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "beads-owner-"));
  try {
    const file = path.join(root, "report.txt");
    await fs.writeFile(file, "Original text.\n");
    const snapshot = await readAgentWorkspaceTarget(root, "report.txt");
    const candidate = "A reviewed file handed off to the application's next owner.\n";
    let own = true;
    const owner = async () => {
      if (!own) throw new Error("Ownership changed");
    };
    let reads = 0;
    await expect(
      applyAgentWorkspaceEdit(
        root,
        "report.txt",
        candidate,
        snapshot,
        () => {},
        async () => {
          if (++reads === 2) own = false;
          await owner();
        }
      )
    ).rejects.toThrow("Ownership changed");
    expect(await fs.readFile(file, "utf8")).toBe("Original text.\n");
    own = true;
    const applied = await applyAgentWorkspaceEdit(
      root,
      "report.txt",
      candidate,
      snapshot,
      () => {},
      owner
    );
    own = false; // Server committed the handoff; client received no success response.
    await expect(applied.rollback()).rejects.toThrow("Ownership changed");
    expect(await fs.readFile(file, "utf8")).toBe(candidate);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
