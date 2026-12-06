import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";
import { build } from "esbuild";

const root = await mkdtemp(path.join(tmpdir(), "beads-host-pair-"));
const workspace = path.join(root, "workspace");
const storage = path.join(root, "extension-storage");
await Promise.all([mkdir(workspace), mkdir(storage)]);
const extensionDevelopmentPath = process.cwd();
const extensionTestsPath = path.join(root, "shared-host-fixture.cjs");
await build({
  entryPoints: ["tests/sharedHostFixture.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["vscode"],
  outfile: extensionTestsPath
});
const vscodeExecutablePath = await downloadAndUnzipVSCode("1.120.0");
async function host(role) {
  const profile = path.join(root, "profile-" + role);
  const global = path.join(profile, "User", "globalStorage");
  await mkdir(global, { recursive: true });
  // Separate profiles force two independent Electron windows. Share only the
  // extension's storage, as two windows using the same VS Code profile would.
  await symlink(storage, path.join(global, "toppymicroservices.beads-git-graph"), "dir");
  return runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath,
    extensionTestsPath,
    extensionTestsEnv: { BEADS_FIXTURE_ROOT: root, BEADS_FIXTURE_ROLE: role },
    launchArgs: [
      workspace,
      "--user-data-dir=" + profile,
      "--extensions-dir=" + path.join(root, "extensions-" + role),
      "--disable-extensions",
      "--disable-workspace-trust",
      "--disable-telemetry",
      "--disable-sync",
      "--disable-gpu",
      "--password-store=basic",
      "--no-sandbox"
    ]
  });
}
const settled = await Promise.allSettled(["first", "second"].map(host));
for (const result of settled) if (result.status === "rejected") throw result.reason;
const results = await Promise.all(
  ["first", "second"].map(async (r) =>
    JSON.parse(await readFile(path.join(root, r + "-result.json"), "utf8"))
  )
);
assert.notEqual(results[0].pid, results[1].pid);
assert.equal(
  results.reduce((n, r) => n + r.generations, 0),
  1
);
assert.equal(
  results.reduce((n, r) => n + r.applied, 0),
  1
);
assert.equal(
  results.reduce((n, r) => n + r.writes, 0),
  1
);
assert.equal(
  await readFile(path.join(workspace, "report.txt"), "utf8"),
  "This synthetic task produced exactly one reviewed report.\n"
);
assert.equal(await readFile(path.join(workspace, "dirty.txt"), "utf8"), "Original saved text.\n");
process.stdout.write(
  "Two VS Code extension hosts: one generation, one reviewed write, one losing claim. Other-window dirty buffer, loose file, and original disk text preserved.\n"
);
