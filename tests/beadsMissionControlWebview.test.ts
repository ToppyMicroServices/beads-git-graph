import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  Uri: {
    joinPath: (base: { path: string }, ...segments: string[]) => ({
      path: [base.path, ...segments].join("/"),
      toString() {
        return this.path;
      }
    })
  }
}));

import { type BeadItem } from "../src/beadsData";
import { type BeadLoadResult } from "../src/beadsViewTypes";
import { renderBeadsWebviewHtml } from "../src/beadsWebview";

function makeBead(overrides: Partial<BeadItem>): BeadItem {
  return {
    id: "task-1",
    title: "Example task",
    type: "task",
    status: "open",
    progress: null,
    priority: "P2",
    updatedAt: "2026-07-15T00:00:00Z",
    commitHash: "",
    description: "-",
    notes: "-",
    assignee: "-",
    labels: "-",
    createdAt: "2026-07-15T00:00:00Z",
    parentId: "",
    dependencyIds: [],
    readyByBd: false,
    parallelizable: false,
    parallelizableSource: "",
    parallelizableSuppressed: false,
    agent: "",
    provider: "copilot",
    model: "",
    ssot: "",
    artifact: "",
    worktree: "",
    branch: "",
    pullRequest: "",
    checkStatus: "",
    syncRisk: "",
    synthetic: false,
    syntheticKind: "",
    ...overrides
  };
}

function getTagContaining(html: string, tagName: "article" | "button" | "tr", needle: string) {
  const pattern =
    tagName === "article"
      ? /<article\b[^>]*>[\s\S]*?<\/article>/g
      : tagName === "button"
        ? /<button\b[^>]*>/g
        : /<tr\b[^>]*>/g;
  const tag = html.match(pattern)?.find((candidate) => candidate.includes(needle));
  expect(tag, `Expected a ${tagName} containing ${needle}`).toBeDefined();
  return tag ?? "";
}

function getAgentCard(html: string, issueId: string) {
  return getTagContaining(html, "article", `data-work-item-id="${issueId}"`);
}

function getGraphNodeOpeningTag(html: string, issueId: string) {
  const tag = html
    .match(/<div\b[^>]*class="graphNode graphLayoutNode [^"]*"[^>]*>/g)
    ?.find((candidate) => candidate.includes(`data-graph-id="${issueId}"`));
  expect(tag, `Expected a Graph node for ${issueId}`).toBeDefined();
  return tag ?? "";
}

function supportedCapabilities(workspace: string, workspacePath: string) {
  const capability = {
    supported: true,
    state: "supported" as const,
    reason: "The required Beads write commands are available."
  };
  return {
    planImportCapabilities: [{ workspace, workspacePath, capability }],
    agentWriteCapabilities: [{ workspace, workspacePath, capability }],
    syncCapabilities: [
      {
        workspace,
        workspacePath,
        capability: {
          supported: true as const,
          reason: "The active Beads CLI provides bd sync."
        }
      }
    ]
  };
}

describe("Agent Project Manager webview", () => {
  it("explains readiness on rows and graph nodes using the whole workspace", () => {
    const workspacePath = "/fixture";
    const render = (readinessKnown: boolean) =>
      renderBeadsWebviewHtml(
        { cspSource: "vscode-webview:", asWebviewUri: () => "vscode-webview:/view.js" } as never,
        {} as never,
        {
          groups: [
            {
              workspace: "Fixture",
              workspacePath,
              readinessKnown,
              items: [
                makeBead({ id: "parent", type: "epic" }),
                makeBead({ id: "done", status: "closed" }),
                makeBead({ id: "build", status: "in_progress" }),
                makeBead({
                  id: "ready",
                  status: "open",
                  readyByBd: true,
                  parentId: "parent",
                  dependencyIds: ["done"]
                }),
                makeBead({
                  id: "review",
                  status: "open",
                  readyByBd: false,
                  dependencyIds: ["done", "build", "<missing>"]
                }),
                makeBead({
                  id: "inconsistent",
                  status: "open",
                  readyByBd: true,
                  dependencyIds: ["build"]
                }),
                makeBead({ id: "unconfirmed", status: "open", readyByBd: false })
              ]
            }
          ],
          emptyWorkspaces: [],
          unavailableWorkspaces: [],
          bdExecutableStatus: { available: true, command: "bd", message: null },
          ...supportedCapabilities("Fixture", workspacePath),
          errors: [],
          warnings: []
        }
      );
    const html = render(true);
    for (const phrase of [
      "Ready</strong> All prerequisites closed.",
      "Not ready</strong> Blocked by build · Missing: &lt;missing&gt;",
      "Check readiness</strong> Store reports ready · Blocked by build",
      "Not ready</strong> Not returned by bd ready."
    ]) {
      expect(html.split(phrase)).toHaveLength(3);
    }
    expect(html).not.toContain("Blocked by parent");
    expect(html).not.toContain("Blocked by done");
    expect(html).toContain("Missing dependency: &lt;missing&gt;");
    expect(render(false)).toContain("Unknown</strong> Readiness check unavailable.");
  });

  it("renders a truthful, actionable mixed-work queue", () => {
    const workspacePath = "/tmp/mission&control";
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Mission Control",
          workspacePath,
          readinessKnown: true,
          items: [
            makeBead({
              id: "attention-1",
              title: "Fix blocked delivery",
              status: "blocked",
              checkStatus: "failed",
              syncRisk: "dirty"
            }),
            makeBead({
              id: "review-1",
              title: "Review implementation",
              status: "in_progress",
              pullRequest: "#42",
              checkStatus: "success"
            }),
            makeBead({
              id: "running-1",
              title: "Implement feature",
              status: "in_progress",
              progress: 40
            }),
            makeBead({
              id: "queue-1",
              title: 'Start <unsafe> & "quoted" work',
              status: "open",
              readyByBd: true,
              parallelizable: true,
              parallelizableSource: "ready",
              provider: "openai",
              model: "small-model",
              ssot: "AGENTS.md",
              artifact: "beads-response:12345678-1234-4234-8234-123456789abc",
              worktree: "../mission-queue-1"
            }),
            makeBead({
              id: "done-1",
              title: "Shipped task",
              status: "closed"
            })
          ]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      ...supportedCapabilities("Mission Control", workspacePath),
      errors: [],
      warnings: []
    };
    const webview = {
      cspSource: "vscode-webview:",
      asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
    };
    const extensionUri = { path: "/extension" };

    const html = renderBeadsWebviewHtml(webview as never, extensionUri as never, result);

    expect(html).toContain('<button id="controlView" type="button">Manage</button>');
    expect(html).toContain("Agent Work Queue");
    expect(html).toContain('<div class="agentWorkDetailsHost"></div>');
    expect(html).toContain(
      'data-graph-boundary="start" data-from-id="__beads_flow_start__" data-to-id="queue-1"'
    );
    expect(html).toContain(
      'data-graph-boundary="end" data-from-id="queue-1" data-to-id="__beads_flow_end__"'
    );
    expect(html).toContain("Visible flow begins");
    expect(html).toContain("Visible flow complete");

    for (const lane of ["attention", "review", "running", "queue", "done"]) {
      expect(html).toContain(`data-work-lane="${lane}"`);
      expect(html).toContain(`data-work-summary="${lane}">1</strong>`);
    }

    expect(html).toContain("Status is blocked");
    expect(html).toContain("Sync risk is reported as &quot;dirty&quot;");
    expect(html).toContain("Checks are reported as &quot;failed&quot;");
    expect(html).toContain(
      "Derived from Beads status and recorded Git/PR metadata. “Recorded in progress” is not live-agent monitoring."
    );
    expect(html).toContain("Status is in progress; live agent activity is not confirmed");

    expect(html).toContain('data-graph-details-id="attention-1"');
    expect(html).toContain('data-graph-details-workspace="/tmp/mission&amp;control"');
    expect(
      getTagContaining(
        getAgentCard(html, "attention-1"),
        "button",
        'data-graph-details-id="attention-1"'
      )
    ).toContain('aria-label="Details for attention-1: Fix blocked delivery"');
    expect(html).toContain('data-assign-start-id="queue-1"');
    expect(html).toContain('data-assign-start-workspace="/tmp/mission&amp;control"');
    expect(html).toContain(
      'data-assign-start-title="Start &lt;unsafe&gt; &amp; &quot;quoted&quot; work"'
    );
    expect(html).toContain('data-assign-start-provider="openai"');
    expect(
      getTagContaining(getAgentCard(html, "queue-1"), "button", 'data-assign-start-id="queue-1"')
    ).toContain(
      'aria-label="Start AI for queue-1: Start &lt;unsafe&gt; &amp; &quot;quoted&quot; work"'
    );
    expect(
      getTagContaining(getAgentCard(html, "queue-1"), "button", 'data-assign-start-id="queue-1"')
    ).toContain('data-assign-start-worktree=""');
    expect(getAgentCard(html, "queue-1")).toContain("Provider OpenAI API");
    const artifactButton = getTagContaining(
      getAgentCard(html, "queue-1"),
      "button",
      'data-artifact-uri="beads-response:12345678-1234-4234-8234-123456789abc"'
    );
    expect(artifactButton).toContain('class="openAgentArtifact executionBadge artifactBadge"');
    expect(getAgentCard(html, "queue-1")).toContain(">Open response</button>");
    expect(
      html.match(/data-artifact-uri="beads-response:12345678-1234-4234-8234-123456789abc"/g)
    ).toHaveLength(3);
    for (const issueId of ["attention-1", "review-1", "running-1", "done-1"]) {
      expect(getAgentCard(html, issueId)).not.toContain('class="assignStartBead"');
    }

    expect(html).toContain("Start &lt;unsafe&gt; &amp; &quot;quoted&quot; work");
    expect(html).not.toContain("<unsafe>");
  });

  it("keeps hidden and missing dependencies visible and reports cycles", () => {
    const workspacePath = "/tmp/graph-diagnostics";
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Graph diagnostics",
          workspacePath,
          readinessKnown: true,
          items: [
            makeBead({ id: "missing-task", dependencyIds: ["gone"] }),
            makeBead({ id: "done", status: "closed" }),
            makeBead({ id: "after-done", dependencyIds: ["done"] }),
            makeBead({ id: "cycle-a", dependencyIds: ["cycle-b"] }),
            makeBead({ id: "cycle-b", dependencyIds: ["cycle-a"] })
          ]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      ...supportedCapabilities("Graph diagnostics", workspacePath),
      errors: [],
      warnings: []
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    expect(html).toContain("Missing dependency: gone.");
    expect(html).toContain("gone (missing)");
    expect(html).toContain('data-missing-related-ids="%5B%22gone%22%5D"');
    expect(html).toContain("done (hidden)");
    expect(html).toContain("Dependency cycle includes this task.");
    expect(html).toContain("Unavailable: dependency cycle detected");
    expect(html).toContain('data-cycle="1"');
    expect(html).toContain("cycleBadge");
  });

  it("enables Start AI only when bd ready confirms the task", () => {
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Mission Control",
          workspacePath: "/tmp/mission-control",
          readinessKnown: true,
          items: [
            makeBead({
              id: "tt-icml.3.1",
              title: "Run the ready stage",
              priority: "P0",
              readyByBd: true,
              provider: "copilot",
              providerExplicit: true
            }),
            makeBead({
              id: "ready-explicit",
              readyByBd: true,
              parallelizable: true,
              parallelizableSource: "explicit"
            }),
            makeBead({ id: "unknown-1", parentId: "epic-1" }),
            makeBead({
              id: "ready-serial",
              readyByBd: true,
              parallelizableSuppressed: true
            }),
            makeBead({
              id: "explicit-unready",
              parallelizable: true,
              parallelizableSource: "explicit",
              parentId: "epic-1"
            }),
            makeBead({ id: "waiting-1", status: "waiting" }),
            makeBead({ id: "epic-1", type: "epic", readyByBd: true })
          ]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      ...supportedCapabilities("Mission Control", "/tmp/mission-control"),
      errors: [],
      warnings: []
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    const readyCard = getAgentCard(html, "tt-icml.3.1");
    const readyManageButton = getTagContaining(
      readyCard,
      "button",
      'data-assign-start-id="tt-icml.3.1"'
    );
    const readyGraphButton = getTagContaining(html, "button", 'data-assign-start-id="tt-icml.3.1"');
    expect(readyManageButton).not.toContain(" disabled");
    expect(readyManageButton).not.toContain('aria-disabled="true"');
    expect(readyGraphButton).not.toContain(" disabled");
    expect(readyGraphButton).not.toContain('aria-disabled="true"');
    expect(readyCard).toContain('data-start-eligibility="ready"');
    expect(readyCard).toContain("Provider GitHub Copilot");
    expect(
      getTagContaining(
        getAgentCard(html, "ready-explicit"),
        "button",
        'data-assign-start-id="ready-explicit"'
      )
    ).not.toContain(" disabled");
    expect(
      getTagContaining(
        getAgentCard(html, "ready-serial"),
        "button",
        'data-assign-start-id="ready-serial"'
      )
    ).not.toContain(" disabled");
    const unknownCard = getAgentCard(html, "unknown-1");
    const unknownButton = getTagContaining(
      unknownCard,
      "button",
      'data-assign-start-id="unknown-1"'
    );
    expect(unknownButton).toContain('aria-disabled="true"');
    expect(unknownButton).not.toContain(" disabled>");
    expect(unknownButton).toContain('aria-describedby="');
    expect(unknownButton).toContain("This task is not ready. Check blockers or deferred state.");
    expect(unknownCard).toContain('data-start-eligibility="not-ready"');
    expect(unknownCard).toContain('class="startAiReason"');
    expect(unknownCard).not.toContain('class="startAiReason" role="status"');
    expect(html).toContain("Advisory only; this warning does not disable Start AI.");
    expect(
      getTagContaining(
        getAgentCard(html, "explicit-unready"),
        "button",
        'data-assign-start-id="explicit-unready"'
      )
    ).toContain('aria-disabled="true"');
    const epicButton = getTagContaining(
      getAgentCard(html, "epic-1"),
      "button",
      'data-assign-start-id="epic-1"'
    );
    expect(epicButton).toContain('aria-disabled="true"');
    expect(epicButton).not.toContain(" disabled>");
    expect(epicButton).toContain("Epics cannot be started directly.");
    expect(getAgentCard(html, "epic-1")).toContain('data-start-eligibility="epic"');

    const parallelButton = getTagContaining(html, "button", 'class="startParallelBeads');
    const encodedTargets = parallelButton.match(/data-start-parallel-items="([^"]+)"/)?.[1];
    expect(encodedTargets).toBeDefined();
    const targets = JSON.parse(decodeURIComponent(encodedTargets ?? "[]")) as Array<{
      issueId: string;
      provider?: string;
    }>;
    expect(targets.map((target) => target.issueId)).toEqual(["ready-explicit", "tt-icml.3.1"]);
    expect(targets.map((target) => target.provider)).toEqual([undefined, "copilot"]);

    const waitingCard = getAgentCard(html, "waiting-1");
    expect(waitingCard).toContain("Status &quot;waiting&quot; is not recognized");
    expect(getTagContaining(html, "tr", 'data-id="waiting-1"')).not.toContain("display:none");
  });

  it("shows when bd ready could not be checked", () => {
    const workspacePath = "/tmp/readiness-unknown";
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Readiness unknown",
          workspacePath,
          readinessKnown: false,
          items: [makeBead({ id: "ready-but-unconfirmed", readyByBd: true })]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      ...supportedCapabilities("Readiness unknown", workspacePath),
      errors: [],
      warnings: []
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    const card = getAgentCard(html, "ready-but-unconfirmed");
    const button = getTagContaining(card, "button", 'data-assign-start-id="ready-but-unconfirmed"');
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toContain(" disabled>");
    expect(card).toContain('data-start-eligibility="readiness-unknown"');
    expect(card).toContain("Task readiness could not be checked.");
  });

  it("fails closed when a renderer caller omits readinessKnown", () => {
    const workspacePath = "/tmp/readiness-omitted";
    const group = {
      workspace: "Readiness omitted",
      workspacePath,
      items: [makeBead({ id: "ready-without-proof", readyByBd: true })]
    } as unknown as BeadLoadResult["groups"][number];
    const result: BeadLoadResult = {
      groups: [group],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      ...supportedCapabilities("Readiness omitted", workspacePath),
      errors: [],
      warnings: []
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    const startButtons = (html.match(/<button\b[^>]*class="assignStartBead"[^>]*>/g) ?? []).filter(
      (button) => button.includes('data-assign-start-id="ready-without-proof"')
    );
    expect(startButtons).toHaveLength(2);
    for (const button of startButtons) {
      expect(button).toContain('aria-disabled="true"');
      expect(button).not.toContain(" disabled>");
    }
    expect(html.match(/data-start-eligibility="readiness-unknown"/g)).toHaveLength(2);
  });

  it("disables provider calls when the Beads schema cannot be updated safely", () => {
    const workspacePath = "/tmp/schema-mismatch";
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Schema mismatch",
          workspacePath,
          readinessKnown: true,
          items: [
            makeBead({ id: "ready-1", readyByBd: true }),
            makeBead({ id: "ready-2", readyByBd: true })
          ]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      agentWriteCapabilities: [
        {
          workspace: "Schema mismatch",
          workspacePath,
          capability: {
            supported: false,
            state: "schema-mismatch",
            reason: "Beads schema v49 is incompatible with v53."
          }
        }
      ],
      planImportCapabilities: [
        {
          workspace: "Schema mismatch",
          workspacePath,
          capability: {
            supported: false,
            state: "schema-mismatch",
            reason: "Beads schema v49 is incompatible with v53."
          }
        }
      ],
      syncCapabilities: [
        {
          workspace: "Schema mismatch",
          workspacePath,
          capability: {
            supported: false,
            reason: "The active Beads CLI does not provide bd sync."
          }
        }
      ],
      errors: [],
      warnings: []
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    expect(html).toContain("<strong>AI actions disabled</strong>");
    expect(html).toContain("Beads schema v49 is incompatible with v53.");
    const queueStart = html.indexOf('<div class="agentWorkQueue"');
    const diagnosticStart = html.indexOf('<div class="warnings agentWriteWarning">');
    expect(queueStart).toBeGreaterThan(-1);
    expect(diagnosticStart).toBeGreaterThan(queueStart);
    expect(html).toContain('<div id="beadsErrors" hidden>');
    const startButton = getTagContaining(
      getAgentCard(html, "ready-1"),
      "button",
      'data-assign-start-id="ready-1"'
    );
    expect(startButton).toContain('aria-disabled="true"');
    expect(startButton).not.toContain(" disabled>");
    expect(startButton).toContain("AI actions are disabled because Beads cannot be updated safely");
    expect(getTagContaining(html, "button", 'class="startParallelBeads')).toContain(" disabled");
    expect(html).toContain('data-write-available="0"');
    const syncButton = getTagContaining(html, "button", 'id="syncBeads"');
    expect(syncButton).toContain(" disabled");
    expect(syncButton).toContain("The active Beads CLI does not provide bd sync.");
  });

  it("shows a completed direct-provider artifact as review, not live running work", () => {
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Mission Control",
          workspacePath: "/tmp/mission-control",
          readinessKnown: true,
          items: [
            makeBead({
              id: "response-1",
              status: "in_progress",
              provider: "anthropic",
              model: "review-model",
              artifact: "beads-response:87654321-4321-4321-8321-cba987654321"
            })
          ]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      ...supportedCapabilities("Mission Control", "/tmp/mission-control"),
      errors: [],
      warnings: []
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    expect(html).toContain('data-work-summary="review">1</strong>');
    expect(html).toContain('data-work-summary="running">0</strong>');
    expect(html).toContain("Response ready");
    expect(html).toContain(
      "A direct-provider response artifact is ready for review; no live agent is implied"
    );
  });

  it("shows applied direct-provider edits as external validation pending", () => {
    const workspacePath = "/tmp/mission-control";
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      {
        groups: [
          {
            workspace: "Mission Control",
            workspacePath,
            readinessKnown: true,
            items: [
              makeBead({
                id: "edit-applied",
                status: "in_progress",
                provider: "ollama",
                providerStatus: "edit_applied",
                contentCheckStatus: "model_passed",
                acceptanceStatus: "pending_external_validation",
                reviewStatus: "human_approved",
                outputPath: "outputs/report.md",
                acceptanceCriteria: "The report passes deterministic checks.",
                taskInstructions: "Write the report and record evidence.",
                artifact: "beads-response:87654321-4321-4321-8321-cba987654321"
              })
            ]
          }
        ],
        emptyWorkspaces: [],
        unavailableWorkspaces: [],
        bdExecutableStatus: { available: true, command: "bd", message: null },
        ...supportedCapabilities("Mission Control", workspacePath),
        errors: [],
        warnings: []
      }
    );

    expect(html).toContain("Validation pending");
    expect(html).toContain(
      "The workspace edit was applied after human review; external validation is still pending"
    );
    expect(html).not.toContain(
      "A direct-provider response artifact is ready for review; no live agent is implied"
    );
  });

  it("does not offer Start Parallel for a single ready task", () => {
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Mission Control",
          workspacePath: "/tmp/mission-control",
          readinessKnown: true,
          items: [
            makeBead({ id: "single-ready", readyByBd: true }),
            makeBead({
              id: "explicit-unready",
              parallelizable: true,
              parallelizableSource: "explicit"
            })
          ]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: true, command: "bd", message: null },
      ...supportedCapabilities("Mission Control", "/tmp/mission-control"),
      errors: [],
      warnings: []
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    expect(html).not.toContain('class="startParallelBeads');
    expect(
      getTagContaining(
        getAgentCard(html, "single-ready"),
        "button",
        'data-assign-start-id="single-ready"'
      )
    ).not.toContain(" disabled");
  });

  it("keeps Create available in a confirmed writable empty workspace", () => {
    const workspacePath = "/tmp/empty-mission-control";
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      {
        groups: [],
        emptyWorkspaces: [{ workspace: "Empty Mission Control", workspacePath }],
        unavailableWorkspaces: [],
        bdExecutableStatus: { available: true, command: "bd", message: null },
        ...supportedCapabilities("Empty Mission Control", workspacePath),
        errors: [],
        warnings: []
      }
    );

    expect(html).toContain(
      `<section data-storage-kind="beads" data-workspace-path="${workspacePath}" data-write-available="1" data-write-unavailable-reason="">`
    );
    const createButton = getTagContaining(
      html,
      "button",
      `data-create-workspace="${workspacePath}"`
    );
    expect(createButton).not.toContain(" disabled");
    expect(html).toContain(">+ Create task</button>");
    expect(html).toContain("No tasks exist yet.");
  });

  it("shows inferred provider defaults as unassigned until the user chooses one", () => {
    const workspacePath = "/tmp/mission-control";
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      {
        groups: [
          {
            workspace: "Mission Control",
            workspacePath,
            readinessKnown: true,
            items: [makeBead({ id: "unassigned", readyByBd: true })]
          }
        ],
        emptyWorkspaces: [],
        unavailableWorkspaces: [],
        bdExecutableStatus: { available: true, command: "bd", message: null },
        ...supportedCapabilities("Mission Control", workspacePath),
        errors: [],
        warnings: []
      }
    );

    expect(getAgentCard(html, "unassigned")).toContain("Provider Unassigned");
    expect(getTagContaining(html, "button", 'data-assign-start-id="unassigned"')).toContain(
      'data-assign-start-provider=""'
    );
    expect(html).not.toContain("Provider GitHub Copilot");
  });

  it("puts recorded work and bd-ready tasks first in the Graph without pulsing review work", () => {
    const workspacePath = "/tmp/mission-control";
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      {
        groups: [
          {
            workspace: "Mission Control",
            workspacePath,
            readinessKnown: true,
            items: [
              makeBead({ id: "unready", parallelizable: true }),
              makeBead({
                id: "review-response",
                status: "in_progress",
                provider: "openai",
                artifact: "beads-response:00000000-0000-4000-8000-000000000000"
              }),
              makeBead({ id: "review-pr", status: "in_progress", pullRequest: "#42" }),
              makeBead({ id: "next", readyByBd: true, model: "small-model", priority: "P1" }),
              makeBead({ id: "working", status: "in_progress", priority: "P2" })
            ]
          }
        ],
        emptyWorkspaces: [],
        unavailableWorkspaces: [],
        bdExecutableStatus: { available: true, command: "bd", message: null },
        ...supportedCapabilities("Mission Control", workspacePath),
        errors: [],
        warnings: []
      }
    );

    expect(getGraphNodeOpeningTag(html, "working")).toContain("runningGraphNode");
    expect(getGraphNodeOpeningTag(html, "working")).toContain('data-work-focus="running"');
    expect(getGraphNodeOpeningTag(html, "next")).toContain("nextReadyGraphNode");
    expect(getGraphNodeOpeningTag(html, "next")).toContain('data-work-focus="next-ready"');
    expect(getGraphNodeOpeningTag(html, "review-pr")).toContain('data-work-focus="none"');
    expect(getGraphNodeOpeningTag(html, "review-response")).toContain('data-work-focus="none"');
    expect(getGraphNodeOpeningTag(html, "unready")).toContain('data-work-focus="none"');
    expect(html).toContain("Now · Recorded");
    expect(html).toContain("Next · Ready");
    expect(html).toContain("<strong>1</strong> Now");
    expect(html).toContain("<strong>1</strong> Next");
    expect(html.indexOf('data-graph-id="working"')).toBeLessThan(
      html.indexOf('data-graph-id="next"')
    );
    expect(html.indexOf('data-graph-id="next"')).toBeLessThan(
      html.indexOf('data-graph-id="review-pr"')
    );
  });

  it("does not pulse the Now summary when no recorded work is visible", () => {
    const workspacePath = "/tmp/mission-control";
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      {
        groups: [
          {
            workspace: "Mission Control",
            workspacePath,
            readinessKnown: true,
            items: [makeBead({ id: "next", readyByBd: true })]
          }
        ],
        emptyWorkspaces: [],
        unavailableWorkspaces: [],
        bdExecutableStatus: { available: true, command: "bd", message: null },
        ...supportedCapabilities("Mission Control", workspacePath),
        errors: [],
        warnings: []
      }
    );

    expect(html).toContain('class="summaryPill graphRunningSummary isEmpty"');
    expect(html).toContain("<strong>0</strong> Now (recorded)");
    expect(html).toContain(".graphRunningSummary.isEmpty .graphRunningDot{display:none");
  });

  it("moves a linked cross-model handoff from upstream work to the downstream queue", () => {
    const render = (items: BeadItem[]) =>
      renderBeadsWebviewHtml(
        {
          cspSource: "vscode-webview:",
          asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
        } as never,
        { path: "/extension" } as never,
        {
          groups: [
            {
              workspace: "Mission Control",
              workspacePath: "/tmp/mission-control",
              readinessKnown: true,
              items
            }
          ],
          emptyWorkspaces: [],
          unavailableWorkspaces: [],
          bdExecutableStatus: { available: true, command: "bd", message: null },
          ...supportedCapabilities("Mission Control", "/tmp/mission-control"),
          errors: [],
          warnings: []
        }
      );
    const research = makeBead({
      id: "research",
      title: "Research the decision",
      readyByBd: true,
      provider: "huggingface",
      model: "reasoning-model",
      ssot: "docs/decision.md"
    });
    const implement = makeBead({
      id: "implement",
      title: "Implement the decision",
      dependencyIds: ["research"],
      provider: "ollama",
      model: "coding-model",
      ssot: "docs/decision.md"
    });

    const before = render([research, implement]);
    expect(
      getTagContaining(
        getAgentCard(before, "research"),
        "button",
        'data-assign-start-id="research"'
      )
    ).not.toContain(" disabled");
    const blockedHandoff = getTagContaining(
      getAgentCard(before, "implement"),
      "button",
      'data-assign-start-id="implement"'
    );
    expect(blockedHandoff).toContain('aria-disabled="true"');
    expect(blockedHandoff).not.toContain(" disabled>");
    expect(blockedHandoff).toContain('data-assign-start-provider="ollama"');
    expect(blockedHandoff).toContain('data-assign-start-model="coding-model"');
    expect(blockedHandoff).toContain('data-assign-start-ssot="docs/decision.md"');
    const blockedGraphHandoff = getTagContaining(
      before,
      "button",
      'data-assign-start-id="implement"'
    );
    expect(blockedGraphHandoff).toContain('aria-disabled="true"');
    expect(blockedGraphHandoff).not.toContain(" disabled>");
    expect(blockedGraphHandoff).toContain(
      "This task is not ready. Check blockers or deferred state."
    );
    expect(getAgentCard(before, "research")).toContain("Provider Hugging Face Inference");
    expect(getAgentCard(before, "implement")).toContain("Provider Ollama");
    expect(before).not.toContain('class="startParallelBeads');

    const after = render([
      { ...research, status: "closed", readyByBd: false },
      { ...implement, readyByBd: true }
    ]);
    const readyHandoff = getTagContaining(
      getAgentCard(after, "implement"),
      "button",
      'data-assign-start-id="implement"'
    );
    expect(readyHandoff).not.toContain(" disabled");
    expect(getTagContaining(after, "button", 'data-assign-start-id="implement"')).not.toContain(
      " disabled"
    );
    expect(after).toContain("<span>Depends</span><strong");
    expect(after).toContain(">research (hidden)</strong>");
  });

  it("disables state-changing actions without bd and explains derived merge work", () => {
    const result: BeadLoadResult = {
      groups: [
        {
          workspace: "Mission Control",
          workspacePath: "/tmp/mission-control",
          readinessKnown: true,
          items: [
            makeBead({
              id: "ready-1",
              readyByBd: true,
              parallelizableSource: "ready",
              parallelizable: true
            }),
            makeBead({ id: "ready-2", readyByBd: true }),
            makeBead({
              id: "merge:epic-1",
              title: "Merge parallel PRs (2)",
              synthetic: true,
              syntheticKind: "parallel-pr-merge",
              dependencyIds: ["task-1", "task-2"],
              checkStatus: "ready",
              syncRisk: "pending preflight"
            })
          ]
        }
      ],
      emptyWorkspaces: [],
      unavailableWorkspaces: [],
      bdExecutableStatus: { available: false, command: "bd", message: "not found" },
      errors: [],
      warnings: [
        {
          source: "sync",
          message: "fixture mismatch",
          workspacePath: "/tmp/mission-control"
        }
      ]
    };
    const html = renderBeadsWebviewHtml(
      {
        cspSource: "vscode-webview:",
        asWebviewUri: () => ({ toString: () => "vscode-webview:/out/beadsWebview.min.js" })
      } as never,
      { path: "/extension" } as never,
      result
    );

    const readyButton = getTagContaining(
      getAgentCard(html, "ready-1"),
      "button",
      'data-assign-start-id="ready-1"'
    );
    expect(readyButton).toContain("The Beads CLI is unavailable");
    expect(readyButton).toContain('aria-disabled="true"');
    expect(readyButton).not.toContain(" disabled>");

    const mergeCard = getAgentCard(html, "merge:epic-1");
    const mergeButton = getTagContaining(mergeCard, "button", 'data-merge-id="merge:epic-1"');
    expect(mergeButton).toContain("The Beads CLI is unavailable");
    expect(mergeButton).toContain(" disabled");

    expect(getTagContaining(html, "button", 'id="syncBeads"')).toContain(" disabled");
    expect(getTagContaining(html, "button", 'class="warningAction')).toContain(" disabled");
    expect(getTagContaining(html, "button", 'class="startParallelBeads')).toContain(" disabled");
    expect(getTagContaining(html, "button", 'data-assign-start-id="ready-1"')).toContain(
      'aria-disabled="true"'
    );
    expect(getTagContaining(html, "button", 'data-merge-id="merge:epic-1"')).toContain(" disabled");

    expect(mergeCard).toContain("Parallel tasks are closed; merge preflight is required");
    expect(mergeCard).toContain("Readiness N/A");
    expect(mergeCard).not.toContain("Readiness unknown");
    expect(html).toContain("Default (Active + Unknown)");
    expect(html).toContain(".actionBtn:disabled,.workspaceAction:disabled,.warningAction:disabled");
  });
});
