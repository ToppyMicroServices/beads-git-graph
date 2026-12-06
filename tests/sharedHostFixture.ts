import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

import { AgentArtifactStore } from "../src/agentArtifactStore";
import { BeadsViewProvider } from "../src/beadsView";
import { DirtyEditorRegistry } from "../src/dirtyEditorRegistry";
import { LocalTaskStore } from "../src/localTaskStore";

export async function run() {
  const root = process.env.BEADS_FIXTURE_ROOT!;
  const role = process.env.BEADS_FIXTURE_ROLE!;
  const peer = role === "first" ? "second" : "first";
  const workspace = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const storage = path.join(root, "extension-storage");
  const extension = vscode.extensions.getExtension("ToppyMicroServices.beads-git-graph");
  assert(extension);
  await extension.activate();
  const signal = async (name: string, value = "ok") => {
    const destination = path.join(root, name);
    await fs.writeFile(destination + ".tmp", value);
    await fs.rename(destination + ".tmp", destination);
  };
  const wait = async (name: string) => {
    const until = Date.now() + 60_000;
    while (Date.now() < until) {
      try {
        return await fs.readFile(path.join(root, name), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error("Timed out waiting for fixture stage " + name);
  };
  const store = new LocalTaskStore(workspace);
  if (role === "first") {
    const ids = [];
    for (const output of ["report.txt", "dirty.txt"]) {
      const id = await store.execute([
        "create",
        "--title",
        "Synthetic report",
        "--type",
        "task",
        "--priority",
        "P2",
        "--silent"
      ]);
      await store.execute([
        "update",
        id,
        "--set-metadata",
        "output_path=" + output,
        "--acceptance",
        "A synthetic report exists"
      ]);
      ids.push(id);
    }
    await fs.writeFile(path.join(workspace, "dirty.txt"), "Original saved text.\n");
    await signal("task-ids", JSON.stringify(ids));
  }
  const [id, dirtyId] = JSON.parse(await wait("task-ids"));
  const registry = new DirtyEditorRegistry(path.join(storage, "dirty-targets"));
  // Instantiate the production controller in the real extension host. Substitute
  // deterministic responses and human approval; task storage, writes and VS Code
  // document events are unchanged.
  const controller = new BeadsViewProvider(
    extension.extensionUri,
    {} as never,
    new AgentArtifactStore(vscode.Uri.file(path.join(root, "artifacts-" + role))),
    registry
  );
  const test = controller as unknown as {
    assignAndStartBead(values: object): Promise<{ status: string; result: string }>;
    assertAgentWriteCapability(workspace: string): Promise<void>;
    requestTextProviderPrompt(
      options: unknown,
      prompt: string,
      signal: unknown,
      verification: boolean
    ): Promise<object>;
    confirmAgentWorkspaceEditReview(): Promise<boolean>;
  };
  const preflight = test.assertAgentWriteCapability.bind(controller);
  let synchronize = true;
  test.assertAgentWriteCapability = async (workspacePath) => {
    await preflight(workspacePath);
    if (synchronize) {
      await signal(role + "-ready");
      await wait(peer + "-ready");
    }
  };
  // Count actual successful publications of the declared output files,
  // independently of the controller's return value. Both wrappers call the real filesystem.
  const link = fs.link;
  const rename = fs.rename;
  let writes = 0;
  const outputs = new Set([path.join(workspace, "report.txt"), path.join(workspace, "dirty.txt")]);
  fs.link = async (...args) => {
    await link(...args);
    if (outputs.has(String(args[1]))) writes++;
  };
  fs.rename = async (...args) => {
    await rename(...args);
    if (outputs.has(String(args[1]))) writes++;
  };
  let generations = 0;
  test.requestTextProviderPrompt = async (_options, _prompt, _signal, verification) => {
    if (!verification) generations++;
    return {
      provider: "ollama",
      requestedModel: "fixture",
      confirmedModel: "fixture",
      text: verification
        ? JSON.stringify({
            accepted: true,
            reason: "The requested synthetic report exists.",
            evidence: ["report text"]
          })
        : "This synthetic task produced exactly one reviewed report.\n"
    };
  };
  test.confirmAgentWorkspaceEditReview = async () => true;
  const start = (issueId: string) =>
    test.assignAndStartBead({
      workspacePath: workspace,
      issueId,
      provider: "ollama",
      model: "fixture",
      ssot: "README.md",
      worktree: ""
    });
  try {
    let applied = 0;
    try {
      const result = await start(id);
      assert.equal(result.result, "edit-applied");
      applied++;
    } catch (error) {
      assert.match(String(error), /Could not claim/);
    }
    synchronize = false;
    await signal(role + "-finished");
    await wait(peer + "-finished");
    const state = (await store.list()).find((task) => task.id === id);
    assert.equal(state?.status, "in_progress");
    assert.equal(state?.assignee, "ollama:fixture");
    if (role === "first") {
      const document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(workspace, "dirty.txt"))
      );
      await vscode.window.showTextDocument(document);
      const edit = new vscode.WorkspaceEdit();
      edit.insert(document.uri, new vscode.Position(0, 0), "Unsaved in the first window.\n");
      assert(await vscode.workspace.applyEdit(edit));
      assert(document.isDirty);
      const looseFile = path.join(root, "loose.txt");
      await fs.writeFile(looseFile, "Loose saved text.\n");
      const loose = await vscode.workspace.openTextDocument(vscode.Uri.file(looseFile));
      assert.equal(vscode.workspace.getWorkspaceFolder(loose.uri), undefined);
      const looseEdit = new vscode.WorkspaceEdit();
      looseEdit.insert(loose.uri, new vscode.Position(0, 0), "Unsaved loose text.\n");
      assert(await vscode.workspace.applyEdit(looseEdit));
      assert(loose.isDirty);
      await signal("dirty-present");
      await wait("dirty-rejected");
      assert(document.isDirty);
      assert.match(document.getText(), /^Unsaved in the first window/);
    } else {
      await wait("dirty-present");
      assert.throws(() => registry.assertWritable(path.join(root, "loose.txt")), /unsaved/);
      registry.assertWritable(path.join(root, "unrelated.txt"));
      await assert.rejects(start(dirtyId), /unsaved editor changes/);
      assert.equal((await store.list()).find((task) => task.id === dirtyId)?.status, "open");
      await signal("dirty-rejected");
    }
    await signal(
      role + "-result.json",
      JSON.stringify({ pid: process.pid, generations, applied, writes })
    );
  } finally {
    fs.link = link;
    fs.rename = rename;
    controller.dispose();
    registry.dispose();
  }
}
