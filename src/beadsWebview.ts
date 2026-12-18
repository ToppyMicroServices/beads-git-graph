import * as vscode from "vscode";

import { normalizeAgentArtifactReference } from "./agentArtifactReference";
import { anonymizeAgentIdentity, buildAgentAliasMap } from "./agentDisplay";
import type { AgentExecutionSnapshot } from "./agentExecutionTrace";
import { renderAgentExecutionPanel, renderAgentPlan } from "./agentExecutionView";
import { getAgentProviderDefinition, resolveAgentProviderId } from "./agentProvider";
import {
  type BeadHierarchyItem,
  type BeadItem,
  beadShortDate,
  beadStatusLabel,
  buildBeadDependencyGraph,
  normalizeBeadPriority,
  normalizeBeadStatus,
  normalizeBeadType
} from "./beadsData";
import {
  computeGraphBoundaryState,
  formatGraphRelationPartition,
  partitionGraphRelationIds
} from "./beadsGraphModel";
import { beadUpdatedTimestamp, flattenBeadHierarchy } from "./beadsHierarchy";
import {
  AGENT_WORK_LANES,
  type AgentWorkItem,
  type AgentWorkLane,
  buildAgentWorkQueue,
  compareGraphWorkFocusOrder,
  deriveGraphWorkFocus,
  deriveStartAiEligibility,
  type StartAiEligibility
} from "./beadsProjectState";
import { type BeadLoadResult } from "./beadsViewTypes";
import { escapeHtml, getNonce } from "./utils";

const BEADS_WEBVIEW_SCRIPT = "beadsWebview.min.js";
const GRAPH_NODE_WIDTH = 252;
const GRAPH_NODE_HEIGHT_ESTIMATE = 140;
const GRAPH_LEVEL_GAP = 56;
const GRAPH_LEVEL_COLUMN_GAP = 24;
const GRAPH_LANE_GAP = 30;
const GRAPH_PADDING_X = 28;
const GRAPH_PADDING_Y = 44;
const GRAPH_BOUNDARY_NODE_HEIGHT_ESTIMATE = 62;
const GRAPH_START_ID = "__beads_flow_start__";
const GRAPH_END_ID = "__beads_flow_end__";

function getRawAssigneeLabel(item: BeadItem) {
  return item.assignee.trim() !== "" && item.assignee !== "-" ? item.assignee.trim() : "";
}

function getRawAgentLabel(item: BeadItem, normalizedStatus: string) {
  if (item.agent.trim() !== "") {
    return item.agent.trim();
  }

  return normalizedStatus === "in_progress" ? getRawAssigneeLabel(item) : "";
}

function getRawModelLabel(item: BeadItem, normalizedStatus: string) {
  return item.model.trim() !== "" ? item.model.trim() : getRawAgentLabel(item, normalizedStatus);
}

function getDisplayLabel(value: string, agentAliases: ReadonlyMap<string, string>) {
  return anonymizeAgentIdentity(value, agentAliases);
}

function hasExplicitProvider(item: Pick<BeadItem, "provider" | "providerExplicit">) {
  return (
    item.providerExplicit === true ||
    (item.providerExplicit === undefined && item.provider !== "copilot")
  );
}

function getProviderLabel(item: BeadItem) {
  return hasExplicitProvider(item)
    ? getAgentProviderDefinition(resolveAgentProviderId(item.provider)).label
    : "Unassigned";
}

function isDerivedMergeTask(item: BeadItem) {
  return item.synthetic && item.syntheticKind === "parallel-pr-merge";
}

function encodeJsonData(value: unknown) {
  return escapeHtml(encodeURIComponent(JSON.stringify(value)));
}

function renderWorkspaceCreateAction(
  workspacePath: string,
  workspaceTitle: string,
  writeAvailable: boolean,
  unavailableReason: string
) {
  const label = writeAvailable
    ? `Create task in ${workspaceTitle}`
    : `Task creation unavailable in ${workspaceTitle}: ${unavailableReason}`;
  return `<button class="workspaceCreateBead workspaceAction workspaceCreateAction" type="button" data-create-workspace="${escapeHtml(workspacePath)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${writeAvailable ? "" : " disabled"}>+ Create task</button>`;
}

function renderArtifactAction(artifactUri: string) {
  const normalizedUri = artifactUri.trim();
  if (normalizedUri === "") {
    return "";
  }
  const reference = normalizeAgentArtifactReference(normalizedUri);
  return reference === null
    ? `<span class="executionBadge artifactBadge" title="${escapeHtml(normalizedUri)}">Artifact recorded</span>`
    : `<button class="openAgentArtifact executionBadge artifactBadge" type="button" data-artifact-uri="${escapeHtml(reference)}" title="Open the stored response artifact">Open response</button>`;
}

function getBeadDetailsId(workspacePath: string, issueId: string) {
  return `bead-details-${encodeURIComponent(`${workspacePath}:${issueId}`).replace(/%/g, "_")}`;
}

type StartAiSurface = "graph" | "manage";

function renderStartAiAction(
  surface: StartAiSurface,
  item: BeadItem,
  workspacePath: string,
  eligibility: StartAiEligibility
) {
  const taskActionContext = `${item.id}: ${item.title}`;
  const reasonId = `${getBeadDetailsId(workspacePath, item.id)}-start-reason-${surface}`;
  const title = eligibility.enabled
    ? "Choose a provider and model, attach SSOT/context, and start this task."
    : eligibility.reason;
  const describedBy = eligibility.enabled ? "" : ` aria-describedby="${escapeHtml(reasonId)}"`;
  const reason = eligibility.enabled
    ? ""
    : `<span id="${escapeHtml(reasonId)}" class="startAiReason">Cannot start: ${escapeHtml(eligibility.reason)}</span>`;

  return `<div class="startAiAction" data-start-eligibility="${escapeHtml(eligibility.code)}"><button class="assignStartBead" type="button" data-assign-start-id="${escapeHtml(item.id)}" data-assign-start-workspace="${escapeHtml(workspacePath)}" data-assign-start-title="${escapeHtml(item.title)}" data-assign-start-agent="${escapeHtml(item.agent.trim())}" data-assign-start-provider="${escapeHtml(hasExplicitProvider(item) ? item.provider : "")}" data-assign-start-model="${escapeHtml(item.model.trim())}" data-assign-start-ssot="${escapeHtml(item.ssot.trim())}" data-assign-start-worktree="${escapeHtml(isCodingSessionProvider(item) ? item.worktree.trim() : "")}" title="${escapeHtml(title)}" aria-label="${escapeHtml(`Start AI for ${taskActionContext}`)}"${describedBy}${eligibility.enabled ? "" : ' aria-disabled="true"'}>Start AI</button>${reason}</div>`;
}

function isDefaultVisibleStatus(status: string) {
  return (
    status === "open" || status === "in_progress" || status === "blocked" || status === "other"
  );
}

function isCodingSessionProvider(item: BeadItem) {
  return hasExplicitProvider(item) && resolveAgentProviderId(item.provider) === "copilot";
}

function getWorktreeLabel(item: BeadItem) {
  if (!isCodingSessionProvider(item) || item.worktree.trim() === "") {
    return "";
  }

  return (
    item.worktree
      .split(/[\\/]/)
      .filter((part) => part !== "")
      .pop() ?? item.worktree
  );
}

function getPullRequestLabel(item: BeadItem) {
  const value = item.pullRequest.trim();
  if (value === "") {
    return "";
  }

  return value.startsWith("#") ? value : `#${value}`;
}

function hasPassedChecks(item: BeadItem) {
  return ["passed", "success", "successful", "green", "ready"].includes(
    item.checkStatus.trim().toLowerCase()
  );
}

function hasBlockingSyncRisk(item: BeadItem) {
  return ["blocked", "dirty", "detached", "high", "stale"].includes(
    item.syncRisk.trim().toLowerCase()
  );
}

function normalizeRecordedState(value: string | undefined) {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function getExecutionStateLabel(item: BeadItem, normalizedStatus: string, derivedMerge: boolean) {
  if (derivedMerge) {
    return normalizedStatus === "open" ? "Merge ready" : "Waiting PRs";
  }
  if (hasBlockingSyncRisk(item)) {
    return "Sync risk";
  }
  if (item.pullRequest.trim() !== "" && hasPassedChecks(item)) {
    return "Checks passed";
  }
  if (item.pullRequest.trim() !== "") {
    return "PR open";
  }
  if (
    normalizedStatus === "in_progress" &&
    hasExplicitProvider(item) &&
    resolveAgentProviderId(item.provider) !== "copilot" &&
    normalizeRecordedState(item.providerStatus) === "edit_applied"
  ) {
    return "Validation pending";
  }
  if (
    normalizedStatus === "in_progress" &&
    hasExplicitProvider(item) &&
    resolveAgentProviderId(item.provider) !== "copilot" &&
    item.artifact.trim() !== ""
  ) {
    return "Response ready";
  }
  if (normalizedStatus === "in_progress") {
    return "Recorded in progress";
  }
  if (normalizedStatus === "closed") {
    return "Done";
  }
  if (normalizedStatus === "open" && item.readyByBd) {
    return "Ready next";
  }
  if (
    (isCodingSessionProvider(item) && item.worktree.trim() !== "") ||
    item.model.trim() !== "" ||
    item.agent.trim() !== ""
  ) {
    return "Assigned";
  }
  if (item.readyByBd) {
    return "Ready";
  }
  return "";
}

function renderReadiness(
  item: BeadItem,
  itemsById: ReadonlyMap<string, BeadItem>,
  readinessKnown: boolean,
  isLocal: boolean
) {
  const status = normalizeBeadStatus(item.status);
  const missing: string[] = [];
  const waiting: string[] = [];
  for (const id of new Set(item.dependencyIds)) {
    const target = itemsById.get(id);
    if (!target) missing.push(id);
    else if (normalizeBeadStatus(target.status) !== "closed") waiting.push(id);
  }
  const state = (kind: string, label: string, reason: string) =>
    `<div class="taskReadiness ${kind}"><strong>${label}</strong> ${escapeHtml(reason)}</div>`;
  if (item.synthetic) return state("neutral", "Merge gate", "Check the associated pull requests.");
  if (status === "closed") return state("neutral", "Closed", "No start needed.");
  if (waiting.length || missing.length) {
    const reasons = [
      waiting.length ? `Blocked by ${waiting.join(", ")}` : "",
      missing.length ? `Missing: ${missing.join(", ")}` : ""
    ].filter(Boolean);
    if (status === "in_progress") return state("waiting", "In progress", reasons.join(" · "));
    if (item.readyByBd && readinessKnown) {
      return state("waiting", "Check readiness", `Store reports ready · ${reasons.join(" · ")}`);
    }
    return state("waiting", "Not ready", reasons.join(" · "));
  }
  if (status === "in_progress") return state("neutral", "In progress", "Already started.");
  if (status === "blocked") return state("waiting", "Not ready", "Marked blocked.");
  if (status !== "open") return state("neutral", "Not ready", `Status: ${item.status}`);
  if (normalizeBeadType(item.type) === "epic")
    return state("neutral", "Epic", "Review child tasks.");
  if (!readinessKnown) return state("neutral", "Unknown", "Readiness check unavailable.");
  if (!item.readyByBd) {
    return state(
      "waiting",
      "Not ready",
      isLocal ? "Local readiness unconfirmed." : "Not returned by bd ready."
    );
  }
  const reason = item.dependencyIds.length
    ? "All prerequisites closed."
    : "No prerequisites listed.";
  return state("confirmed", "Ready", reason);
}

function hasNoDependencyIntent(item: BeadItem) {
  return item.labels
    .split(/[, ]+/)
    .map((label) => label.trim().toLowerCase())
    .some((label) => ["no-deps", "no-dependencies", "independent"].includes(label));
}

function buildDependencyLintWarnings(
  items: BeadItem[],
  cycleIds: ReadonlySet<string> = new Set<string>()
) {
  const siblingCounts = new Map<string, number>();
  const knownIds = new Set(items.map((item) => item.id));
  for (const item of items) {
    const parentId = item.parentId.trim();
    if (parentId !== "") {
      siblingCounts.set(parentId, (siblingCounts.get(parentId) ?? 0) + 1);
    }
  }

  const warnings = new Map<string, string>();
  for (const item of items) {
    const structuralWarnings: string[] = [];
    const missingDependencyIds = item.dependencyIds.filter((id) => !knownIds.has(id));
    if (missingDependencyIds.length > 0) {
      structuralWarnings.push(`Missing dependency: ${missingDependencyIds.join(", ")}.`);
    }
    if (cycleIds.has(item.id)) {
      structuralWarnings.push("Dependency cycle includes this task.");
    }
    if (structuralWarnings.length > 0) {
      warnings.set(item.id, structuralWarnings.join(" "));
      continue;
    }

    const status = normalizeBeadStatus(item.status);
    if (
      item.synthetic ||
      status === "closed" ||
      normalizeBeadType(item.type) === "epic" ||
      item.dependencyIds.length > 0 ||
      hasNoDependencyIntent(item)
    ) {
      continue;
    }

    if (item.readyByBd) {
      warnings.set(item.id, "Ready with no blocked-by dependency.");
      continue;
    }

    const parentId = item.parentId.trim();
    if (
      parentId !== "" &&
      (siblingCounts.get(parentId) ?? 0) > 1 &&
      (status === "open" || status === "in_progress")
    ) {
      warnings.set(
        item.id,
        "Sibling task has no dependency edge. Advisory only; this warning does not disable Start AI."
      );
    }
  }

  return warnings;
}

function isLowMergeRisk(value: string) {
  return ["", "low", "ok", "ready", "clean", "synced"].includes(value.trim().toLowerCase());
}

function hasReadyCheckStatus(value: string) {
  return ["", "passed", "success", "successful", "green", "ready", "skipped"].includes(
    value.trim().toLowerCase()
  );
}

function buildMergeRiskWarnings(items: BeadItem[]) {
  const warnings = new Map<string, string>();
  for (const item of items) {
    if (item.synthetic && item.syntheticKind !== "parallel-pr-merge") {
      continue;
    }

    const reasons = [];
    const syncRisk = item.syncRisk.trim();
    const checkStatus = item.checkStatus.trim();
    const status = normalizeBeadStatus(item.status);
    if (syncRisk !== "" && !isLowMergeRisk(syncRisk)) {
      reasons.push(`sync risk: ${syncRisk}`);
    }
    if (checkStatus !== "" && !hasReadyCheckStatus(checkStatus)) {
      reasons.push(`checks: ${checkStatus}`);
    }
    if (
      item.parallelizable &&
      !item.synthetic &&
      isCodingSessionProvider(item) &&
      (status === "open" || status === "in_progress") &&
      item.worktree.trim() === ""
    ) {
      reasons.push("missing worktree");
    }
    if (item.syntheticKind === "parallel-pr-merge" && item.dependencyIds.length > 0) {
      reasons.push(`merge gate for ${item.dependencyIds.length} task(s)`);
    }

    if (reasons.length > 0) {
      warnings.set(item.id, reasons.join("; "));
    }
  }

  return warnings;
}

const AGENT_WORK_LANE_LABELS: Record<AgentWorkLane, string> = {
  attention: "Needs attention",
  review: "Review",
  running: "Recorded in progress",
  queue: "Queue",
  done: "Done"
};

function renderAgentWorkCard(
  entry: AgentWorkItem,
  workspacePath: string,
  agentAliases: ReadonlyMap<string, string>,
  writeAvailable: boolean,
  writeUnavailableReason: string,
  readinessKnown: boolean,
  isLocal = false
) {
  const item = entry.item;
  const normalizedStatus = normalizeBeadStatus(item.status);
  const normalizedPriority = normalizeBeadPriority(item.priority);
  const normalizedType = normalizeBeadType(item.type);
  const ownerLabel = getDisplayLabel(getRawAgentLabel(item, normalizedStatus), agentAliases);
  const providerLabel = getProviderLabel(item);
  const modelLabel = getDisplayLabel(getRawModelLabel(item, normalizedStatus), agentAliases);
  const progressLabel = item.progress === null ? "" : `Reported ${item.progress}%`;
  const readinessLabel =
    entry.readiness === "confirmed"
      ? "Ready confirmed"
      : entry.readiness === "not-confirmed"
        ? readinessKnown
          ? "Not ready"
          : "Readiness unknown"
        : item.syntheticKind === "parallel-pr-merge"
          ? "Readiness N/A"
          : "";
  const meta = [
    ownerLabel === ""
      ? ""
      : `<span class="executionBadge ownerBadge">Owner ${escapeHtml(ownerLabel)}</span>`,
    item.synthetic
      ? ""
      : `<span class="executionBadge providerBadge">Provider ${escapeHtml(providerLabel)}</span>`,
    modelLabel === ""
      ? ""
      : `<span class="executionBadge modelBadge">Model ${escapeHtml(modelLabel)}</span>`,
    renderArtifactAction(item.artifact),
    progressLabel === ""
      ? ""
      : `<span class="executionBadge stateBadge">${escapeHtml(progressLabel)}</span>`,
    readinessLabel === ""
      ? ""
      : `<span class="executionBadge ${entry.readiness === "confirmed" ? "parallelBadge" : ""}">${escapeHtml(readinessLabel)}</span>`,
    item.pullRequest.trim() === ""
      ? ""
      : `<span class="executionBadge prBadge">PR ${escapeHtml(getPullRequestLabel(item))}</span>`,
    item.checkStatus.trim() === ""
      ? ""
      : `<span class="executionBadge checkBadge">Checks ${escapeHtml(item.checkStatus.trim())}</span>`
  ]
    .filter((value) => value !== "")
    .join("");
  const taskActionContext = `${item.id}: ${item.title}`;
  const detailsAction = `<button class="graphDetailsBead agentWorkDetails" type="button" data-graph-details-id="${escapeHtml(item.id)}" data-graph-details-workspace="${escapeHtml(workspacePath)}" aria-label="${escapeHtml(`Details for ${taskActionContext}`)}">Details</button>`;
  let primaryAction = "";
  if (entry.lane === "queue" && !item.synthetic) {
    const eligibility = deriveStartAiEligibility(item, {
      writeAvailable,
      writeUnavailableReason,
      readinessKnown
    });
    primaryAction = renderStartAiAction("manage", item, workspacePath, eligibility);
  } else if (
    entry.lane === "queue" &&
    item.syntheticKind === "parallel-pr-merge" &&
    item.dependencyIds.length > 0
  ) {
    const mergeTitle = writeAvailable
      ? isLocal
        ? "Check agent worktrees and auto-merge their PRs."
        : "Check agent worktrees, auto-merge their PRs, then sync Beads."
      : writeUnavailableReason;
    primaryAction = `<button class="mergeParallelPrs" type="button" data-merge-id="${escapeHtml(item.id)}" data-merge-workspace="${escapeHtml(workspacePath)}" data-merge-title="${escapeHtml(item.title)}" data-merge-dependencies="${escapeHtml(item.dependencyIds.join(","))}" title="${escapeHtml(mergeTitle)}" aria-label="${escapeHtml(`Merge PRs for ${taskActionContext}`)}"${writeAvailable ? "" : " disabled"}>Merge PRs</button>`;
  }

  return `<article class="agentWorkCard" data-status="${escapeHtml(normalizedStatus)}" data-work-item-id="${escapeHtml(item.id)}"><div class="agentWorkCardTop"><span class="beadId">${escapeHtml(item.id)}</span><span class="priorityBadge priority-${escapeHtml(normalizedPriority.toLowerCase())}">${escapeHtml(normalizedPriority)}</span></div><div class="agentWorkCardTitle">${escapeHtml(item.title)}</div><div class="agentWorkCardMeta"><span class="typeBadge type-${escapeHtml(normalizedType)}">${escapeHtml(item.type)}</span>${meta}</div><div class="agentWorkReason">${escapeHtml(entry.reason)}</div><div class="agentWorkCardActions">${detailsAction}${primaryAction}</div></article>`;
}

function renderAgentWorkQueue(
  items: BeadItem[],
  workspacePath: string,
  agentAliases: ReadonlyMap<string, string>,
  writeAvailable: boolean,
  writeUnavailableReason: string,
  readinessKnown: boolean,
  diagnosticHtml: string,
  executionSnapshot?: AgentExecutionSnapshot,
  isLocal = false
) {
  const queue = buildAgentWorkQueue(items);
  const overview = AGENT_WORK_LANES.map(
    (lane) =>
      `<span class="agentWorkOverviewPill ${lane}"><span>${AGENT_WORK_LANE_LABELS[lane]}</span><strong data-work-summary="${lane}">${queue.counts[lane]}</strong></span>`
  ).join("");
  const lanes = AGENT_WORK_LANES.map((lane) => {
    const cards = queue.lanes[lane]
      .map((entry) =>
        renderAgentWorkCard(
          entry,
          workspacePath,
          agentAliases,
          writeAvailable,
          writeUnavailableReason,
          readinessKnown,
          isLocal
        )
      )
      .join("");
    return `<div class="agentWorkLane" data-work-lane="${lane}"><div class="agentWorkLaneHeader"><span>${AGENT_WORK_LANE_LABELS[lane]}</span><span class="agentWorkLaneCount">${queue.counts[lane]}</span></div><div class="agentWorkLaneCards">${cards}<div class="agentWorkLaneEmpty"${queue.counts[lane] === 0 ? "" : " hidden"}>No matching work</div></div></div>`;
  }).join("");

  return `<div class="agentWorkQueue" data-workspace-path="${escapeHtml(workspacePath)}">${diagnosticHtml}<div class="agentWorkQueueHeader"><div><div class="agentWorkQueueTitle">Agent Work Queue</div><div class="agentWorkQueueHint">Derived from ${isLocal ? "task" : "Beads"} status and recorded Git/PR metadata. “Recorded in progress” is not live-agent monitoring.</div></div><div class="agentWorkOverview">${overview}</div></div>${renderAgentPlan(items, workspacePath, agentAliases)}${renderAgentExecutionPanel(workspacePath, executionSnapshot)}<div class="agentWorkDetailsHost"></div><div class="agentWorkLanes">${lanes}</div></div>`;
}

function renderBeadsDependencyGraph(
  hierarchyItems: BeadHierarchyItem[],
  workspacePath: string,
  agentAliases: ReadonlyMap<string, string>,
  writeAvailable: boolean,
  writeUnavailableReason: string,
  readinessKnown: boolean,
  isLocal = false
) {
  const items = hierarchyItems.map((entry) => entry.item);
  const graph = buildBeadDependencyGraph(items);
  const dependencyWarnings = buildDependencyLintWarnings(items, graph.cycleIds);
  const mergeRiskWarnings = buildMergeRiskWarnings(items);
  const maxLevel = Math.max(0, ...graph.nodes.map((node) => node.level));
  const nodesByLevel = new Map<number, typeof graph.nodes>();
  const blocksById = new Map<string, string[]>();
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const hierarchyById = new Map(hierarchyItems.map((entry) => [entry.item.id, entry]));
  const graphWorkFocusById = new Map(
    items.map((item) => [item.id, deriveGraphWorkFocus(item)] as const)
  );
  const runningCount = Array.from(graphWorkFocusById.values()).filter(
    (focus) => focus === "running"
  ).length;
  const nextReadyCount = Array.from(graphWorkFocusById.values()).filter(
    (focus) => focus === "next-ready"
  ).length;
  const defaultVisibleIds = new Set(
    items
      .filter((item) => isDefaultVisibleStatus(normalizeBeadStatus(item.status)))
      .map((item) => item.id)
  );
  const boundaryState = computeGraphBoundaryState(
    items.map((item) => item.id),
    graph.edges
  );

  const renderGraphRelation = (
    label: string,
    relatedIds: string[],
    missingIds: string[] = [],
    extraClass: string = ""
  ) => {
    if (relatedIds.length === 0) {
      return "";
    }
    const partition = partitionGraphRelationIds(relatedIds, defaultVisibleIds, new Set(missingIds));
    const relationClasses = [
      "graphRelation",
      extraClass,
      partition.hiddenIds.length > 0 ? "hasHiddenRelation" : "",
      partition.missingIds.length > 0 ? "hasMissingRelation" : ""
    ]
      .filter((value) => value !== "")
      .join(" ");
    return `<div class="${relationClasses}" data-related-ids="${encodeJsonData(relatedIds)}" data-missing-related-ids="${encodeJsonData(missingIds)}"><span>${escapeHtml(label)}</span><strong class="graphRelationValue">${escapeHtml(formatGraphRelationPartition(partition))}</strong></div>`;
  };

  for (const edge of graph.edges) {
    blocksById.set(edge.fromId, [...(blocksById.get(edge.fromId) ?? []), edge.toId]);
  }
  for (const node of graph.nodes) {
    const nodes = nodesByLevel.get(node.level) ?? [];
    nodes.push(node);
    nodesByLevel.set(node.level, nodes);
  }
  for (const nodes of nodesByLevel.values()) {
    nodes.sort((left, right) =>
      compareGraphWorkFocusOrder(
        graphWorkFocusById.get(left.item.id),
        left.item.id,
        graphWorkFocusById.get(right.item.id),
        right.item.id
      )
    );
  }

  const dependencyEdgeHtml = graph.edges
    .map(
      (edge) =>
        `<span class="graphEdge" data-from-id="${escapeHtml(edge.fromId)}" data-to-id="${escapeHtml(edge.toId)}" data-critical="${edge.critical ? "1" : "0"}" data-cycle="${edge.cycle ? "1" : "0"}"></span>`
    )
    .join("");
  const boundaryEdgeHtml = graph.nodes
    .flatMap((node) => {
      const id = node.item.id;
      return [
        `<span class="graphEdge" data-graph-boundary="start" data-from-id="${GRAPH_START_ID}" data-to-id="${escapeHtml(id)}" data-critical="0" data-cycle="0"${boundaryState.startIds.has(id) ? "" : " hidden"}></span>`,
        `<span class="graphEdge" data-graph-boundary="end" data-from-id="${escapeHtml(id)}" data-to-id="${GRAPH_END_ID}" data-critical="0" data-cycle="0"${boundaryState.endIds.has(id) ? "" : " hidden"}></span>`
      ];
    })
    .join("");
  const edgeHtml = dependencyEdgeHtml + boundaryEdgeHtml;
  const levelCount = maxLevel + 1;
  const levelLayouts = Array.from({ length: levelCount }, (_, level) => {
    const nodes = nodesByLevel.get(level) ?? [];
    const rowCount = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, nodes.length))));
    const columnCount = Math.max(1, Math.ceil(Math.max(1, nodes.length) / rowCount));
    const width =
      columnCount * GRAPH_NODE_WIDTH + Math.max(0, columnCount - 1) * GRAPH_LEVEL_COLUMN_GAP;

    return { nodes, rowCount, columnCount, width, x: 0 };
  });
  const startLevelX = GRAPH_PADDING_X;
  let nextLevelX = startLevelX + GRAPH_NODE_WIDTH + GRAPH_LEVEL_GAP;
  for (const layout of levelLayouts) {
    layout.x = nextLevelX;
    nextLevelX += layout.width + GRAPH_LEVEL_GAP;
  }
  const endLevelX = nextLevelX;
  const graphRowCount = Math.max(1, ...levelLayouts.map((layout) => layout.rowCount));
  const graphBodyHeight =
    graphRowCount * GRAPH_NODE_HEIGHT_ESTIMATE + Math.max(0, graphRowCount - 1) * GRAPH_LANE_GAP;
  const graphWidth = endLevelX + GRAPH_NODE_WIDTH + GRAPH_PADDING_X;
  const graphHeight = GRAPH_PADDING_Y * 2 + graphBodyHeight;
  const boundaryNodeY =
    GRAPH_PADDING_Y + Math.max(0, (graphBodyHeight - GRAPH_BOUNDARY_NODE_HEIGHT_ESTIMATE) / 2);
  const taskLevelGuideHtml = Array.from({ length: levelCount }, (_, level) => {
    const layout = levelLayouts[level];
    const x = layout.x + layout.width / 2;
    const label = level === 0 ? "Root" : `L${level + 1}`;
    const detail = level === 0 ? "No visible dependency" : "After visible deps";

    return `<span class="graphLevelGuide" data-graph-level="${level + 1}" data-graph-task-level="${level}" style="--graph-guide-x:${x}px"><span class="graphLevelLabel"><strong>${label}</strong><small>${detail}</small></span></span>`;
  }).join("");
  const levelGuideHtml = `<span class="graphLevelGuide graphBoundaryGuide" data-graph-level="0" data-graph-boundary="start" style="--graph-guide-x:${startLevelX + GRAPH_NODE_WIDTH / 2}px"><span class="graphLevelLabel"><strong>Start</strong><small>Visible flow begins</small></span></span>${taskLevelGuideHtml}<span class="graphLevelGuide graphBoundaryGuide" data-graph-level="${maxLevel + 2}" data-graph-boundary="end" style="--graph-guide-x:${endLevelX + GRAPH_NODE_WIDTH / 2}px"><span class="graphLevelLabel"><strong>End</strong><small>Visible flow complete</small></span></span>`;
  const nodeHtml = Array.from({ length: levelCount }, (_, level) => {
    const layout = levelLayouts[level];
    const rowOffset =
      ((graphRowCount - layout.rowCount) * (GRAPH_NODE_HEIGHT_ESTIMATE + GRAPH_LANE_GAP)) / 2;

    return layout.nodes
      .map((node, lane) => {
        const item = node.item;
        const graphWorkFocus = graphWorkFocusById.get(item.id) ?? "none";
        const column = Math.floor(lane / layout.rowCount);
        const row = lane % layout.rowCount;
        const x = layout.x + column * (GRAPH_NODE_WIDTH + GRAPH_LEVEL_COLUMN_GAP);
        const y = GRAPH_PADDING_Y + rowOffset + row * (GRAPH_NODE_HEIGHT_ESTIMATE + GRAPH_LANE_GAP);
        const normalizedStatus = normalizeBeadStatus(item.status);
        const normalizedPriority = normalizeBeadPriority(item.priority);
        const normalizedType = normalizeBeadType(item.type);
        const rawAgentLabel = getRawAgentLabel(item, normalizedStatus);
        const rawModelLabel = getRawModelLabel(item, normalizedStatus);
        const ownerLabel = getDisplayLabel(rawAgentLabel, agentAliases);
        const providerLabel = getProviderLabel(item);
        const modelLabel = getDisplayLabel(rawModelLabel, agentAliases);
        const worktreeLabel = getWorktreeLabel(item);
        const pullRequestLabel = getPullRequestLabel(item);
        const ssotLabel = item.ssot.trim();
        const artifactLabel = item.artifact.trim();
        const branchLabel = item.branch.trim();
        const checkStatusLabel = item.checkStatus.trim();
        const syncRiskLabel = item.syncRisk.trim();
        const derivedMerge = isDerivedMergeTask(item);
        const executionStateLabel = getExecutionStateLabel(item, normalizedStatus, derivedMerge);
        const graphWorkBadge =
          graphWorkFocus === "running"
            ? `<span class="graphWorkBadge running" title="${isLocal ? "The task is recorded" : "Beads records this task"} as in progress. Live agent activity is not confirmed."><span class="graphRunningDot" aria-hidden="true"></span>Now · Recorded</span>`
            : graphWorkFocus === "next-ready"
              ? `<span class="graphWorkBadge nextReady" title="${isLocal ? "All task dependencies are complete." : "bd ready confirms this open task can start now."}">Next · Ready</span>`
              : "";
        const dependencyWarning = dependencyWarnings.get(item.id) ?? "";
        const mergeRiskWarning = mergeRiskWarnings.get(item.id) ?? "";
        const blocks = (blocksById.get(item.id) ?? []).sort((a, b) => a.localeCompare(b));
        const missingDependencyIds = item.dependencyIds
          .filter((id) => !itemsById.has(id))
          .sort((a, b) => a.localeCompare(b));
        const hierarchyEntry = hierarchyById.get(item.id);
        const parentId = hierarchyEntry?.parentId ?? item.parentId.trim();
        const epicId = hierarchyEntry?.epicId ?? "";
        const depth = hierarchyEntry?.depth ?? 0;
        const dependencyLines = [
          parentId !== "" && itemsById.has(parentId)
            ? renderGraphRelation("Parent", [parentId], [], "graphParentRelation")
            : "",
          renderGraphRelation("Depends", item.dependencyIds, missingDependencyIds),
          renderGraphRelation("Blocks", blocks)
        ]
          .filter((line) => line !== "")
          .join("");
        const startEligibility = deriveStartAiEligibility(item, {
          writeAvailable,
          writeUnavailableReason,
          readinessKnown
        });
        const initialDisplay = isDefaultVisibleStatus(normalizedStatus) ? "" : "display:none;";
        const taskActionContext = `${item.id}: ${item.title}`;
        const actionHtml = derivedMerge
          ? `<button class="mergeParallelPrs" type="button" data-merge-id="${escapeHtml(item.id)}" data-merge-workspace="${escapeHtml(workspacePath)}" data-merge-title="${escapeHtml(item.title)}" data-merge-dependencies="${escapeHtml(item.dependencyIds.join(","))}" title="${escapeHtml(writeAvailable ? (isLocal ? "Check agent worktrees and auto-merge their PRs." : "Check agent worktrees, auto-merge their PRs, then sync Beads.") : writeUnavailableReason)}" aria-label="${escapeHtml(`Merge PRs for ${taskActionContext}`)}"${writeAvailable ? "" : " disabled"}>Merge PRs</button>`
          : renderStartAiAction("graph", item, workspacePath, startEligibility);
        const graphBadges = [
          executionStateLabel === "" || graphWorkFocus !== "none"
            ? ""
            : `<span class="executionBadge stateBadge">${escapeHtml(executionStateLabel)}</span>`,
          derivedMerge ? `<span class="executionBadge mergeBadge">Merge PR</span>` : "",
          ownerLabel === ""
            ? ""
            : `<span class="executionBadge ownerBadge">Owner ${escapeHtml(ownerLabel)}</span>`,
          derivedMerge
            ? ""
            : `<span class="executionBadge providerBadge">Provider ${escapeHtml(providerLabel)}</span>`,
          modelLabel === ""
            ? ""
            : `<span class="executionBadge modelBadge">Model ${escapeHtml(modelLabel)}</span>`,
          renderArtifactAction(artifactLabel),
          worktreeLabel === ""
            ? ""
            : `<span class="executionBadge worktreeBadge">WT ${escapeHtml(worktreeLabel)}</span>`,
          branchLabel === ""
            ? ""
            : `<span class="executionBadge branchBadge">BR ${escapeHtml(branchLabel)}</span>`,
          pullRequestLabel === ""
            ? ""
            : `<span class="executionBadge prBadge">PR ${escapeHtml(pullRequestLabel)}</span>`,
          checkStatusLabel === ""
            ? ""
            : `<span class="executionBadge checkBadge">Checks ${escapeHtml(checkStatusLabel)}</span>`,
          syncRiskLabel === ""
            ? ""
            : `<span class="executionBadge syncRiskBadge" title="Merge/sync risk">${escapeHtml(syncRiskLabel)}</span>`,
          ssotLabel === "" ? "" : `<span class="executionBadge ssotBadge">SSOT</span>`,
          dependencyWarning === ""
            ? ""
            : `<span class="executionBadge dependencyWarningBadge" title="${escapeHtml(dependencyWarning)}">Dep warn</span>`,
          mergeRiskWarning === ""
            ? ""
            : `<span class="executionBadge mergeRiskWarningBadge" title="${escapeHtml(mergeRiskWarning)}">Risk</span>`
        ]
          .filter((badge) => badge !== "")
          .join("");
        return `<div class="graphNode graphLayoutNode ${graphWorkFocus === "running" ? "runningGraphNode " : graphWorkFocus === "next-ready" ? "nextReadyGraphNode " : ""}${node.critical ? "criticalGraphNode" : ""}${node.cycle ? " cycleGraphNode" : ""}${dependencyWarning === "" ? "" : " dependencyWarningGraphNode"}${mergeRiskWarning === "" ? "" : " mergeRiskGraphNode"}" data-graph-id="${escapeHtml(item.id)}" data-graph-level="${level + 1}" data-graph-lane="${lane}" data-status="${escapeHtml(normalizedStatus)}" data-work-focus="${graphWorkFocus}" data-critical="${node.critical ? "1" : "0"}" data-cycle="${node.cycle ? "1" : "0"}" data-parent-id="${escapeHtml(parentId)}" data-epic-id="${escapeHtml(epicId ?? "")}" data-depth="${depth}" style="${initialDisplay}--graph-x:${x}px;--graph-y:${y}px"><div class="graphNodeTop"><span class="typeBadge type-${escapeHtml(normalizedType)}">${escapeHtml(item.type)}</span>${graphWorkBadge}<span class="criticalBadge"${node.critical ? "" : " hidden"}>Longest chain</span><span class="cycleBadge"${node.cycle ? "" : " hidden"}>Cycle</span></div><div class="beadId">${escapeHtml(item.id)}</div><div class="graphNodeTitle">${escapeHtml(item.title)}</div><div class="graphNodeBadges"><span class="statusBadge status-${escapeHtml(normalizedStatus.replace(/_/g, "-"))}">${escapeHtml(beadStatusLabel(normalizedStatus))}</span><span class="priorityBadge priority-${escapeHtml(normalizedPriority.toLowerCase())}">${escapeHtml(normalizedPriority)}</span>${graphBadges}</div>${renderReadiness(item, itemsById, readinessKnown, isLocal)}${dependencyWarning === "" ? "" : `<div class="graphWarning">${escapeHtml(dependencyWarning)}</div>`}${mergeRiskWarning === "" ? "" : `<div class="graphWarning graphMergeRisk">${escapeHtml(mergeRiskWarning)}</div>`}${dependencyLines === "" ? "" : `<div class="graphRelations">${dependencyLines}</div>`}<div class="graphNodeActions"><button class="graphDetailsBead" type="button" data-graph-details-id="${escapeHtml(item.id)}" data-graph-details-workspace="${escapeHtml(workspacePath)}" aria-label="${escapeHtml(`Details for ${taskActionContext}`)}">Details</button>${actionHtml}</div></div>`;
      })
      .join("");
  }).join("");
  const boundaryNodeHtml = `<div class="graphBoundaryNode graphLayoutNode" data-graph-id="${GRAPH_START_ID}" data-graph-boundary="start" data-graph-level="0" style="--graph-x:${startLevelX}px;--graph-y:${boundaryNodeY}px"><span class="graphBoundaryIcon" aria-hidden="true">▶</span><strong>Start</strong><small>Visible flow begins</small></div><div class="graphBoundaryNode graphLayoutNode" data-graph-id="${GRAPH_END_ID}" data-graph-boundary="end" data-graph-level="${maxLevel + 2}" style="--graph-x:${endLevelX}px;--graph-y:${boundaryNodeY}px"><span class="graphBoundaryIcon" aria-hidden="true">✓</span><strong>End</strong><small>Visible flow complete</small></div>`;
  const dependencyWarningSummary =
    dependencyWarnings.size > 0
      ? `<span class="summaryPill dependencyWarningSummary">${dependencyWarnings.size} warnings</span>`
      : "";
  const dependencyWarningHtml =
    dependencyWarnings.size > 0
      ? `<details class="graphIssueDrawer dependencyIssueDrawer"><summary><span>Dependency warnings</span><strong>${dependencyWarnings.size}</strong></summary><div class="graphWarningBand">${Array.from(
          dependencyWarnings.entries()
        )
          .map(
            ([id, message]) =>
              `<span data-warning-id="${escapeHtml(id)}">${escapeHtml(id)}: ${escapeHtml(message)}</span>`
          )
          .join("")}</div></details>`
      : "";
  const mergeRiskSummary =
    mergeRiskWarnings.size > 0
      ? `<span class="summaryPill mergeRiskSummary">${mergeRiskWarnings.size} risk</span>`
      : "";
  const mergeRiskHtml =
    mergeRiskWarnings.size > 0
      ? `<details class="graphIssueDrawer mergeRiskIssueDrawer"><summary><span>Merge/worktree risk</span><strong>${mergeRiskWarnings.size}</strong></summary><div class="graphRiskBand">${Array.from(
          mergeRiskWarnings.entries()
        )
          .map(
            ([id, message]) =>
              `<span data-risk-id="${escapeHtml(id)}">${escapeHtml(id)}: ${escapeHtml(message)}</span>`
          )
          .join("")}</div></details>`
      : "";
  const graphWorkSummary = `<span class="summaryPill graphRunningSummary${runningCount === 0 ? " isEmpty" : ""}" aria-label="${runningCount} Now, recorded in progress; live activity is not confirmed" title="${isLocal ? "These tasks are recorded" : "Beads records these tasks"} as in progress; this is not a live heartbeat"><span class="graphRunningDot" aria-hidden="true"></span><strong>${runningCount}</strong> Now (recorded)</span><span class="summaryPill graphNextSummary" title="${isLocal ? "Open tasks with completed dependencies" : "Open tasks confirmed by bd ready"}"><strong>${nextReadyCount}</strong> Next</span>`;
  const criticalSummary = `<span class="summaryPill criticalSummary" title="${escapeHtml(graph.criticalPathIds.join(" -> "))}"${graph.criticalPathIds.length > 0 ? "" : " hidden"}>${graph.criticalPathIds.length} chain</span>`;
  const cycleSummary = `<span class="summaryPill cycleSummary"${graph.cycleIds.size > 0 ? "" : " hidden"}>${graph.cycleIds.size} cycle</span>`;
  const pathUnavailable = graph.cycleIds.size > 0;
  const pathText = pathUnavailable
    ? "Unavailable: dependency cycle detected"
    : graph.criticalPathIds.length > 0
      ? graph.criticalPathIds.join(" -> ")
      : "No dependency path yet";
  const criticalPathHtml = `<div class="graphPathStrip${graph.criticalPathIds.length > 0 ? "" : " emptyCriticalPath"}${pathUnavailable ? " cycleGraphPath" : ""}"><span>Longest Chain</span><strong class="graphPathValue" title="${escapeHtml(pathText)}">${escapeHtml(pathText)}</strong></div>`;
  const graphLegendHtml =
    '<div class="graphLegend"><span class="runningLegend">Now (recorded)</span><span class="nextReadyLegend">Next ready</span><span class="flowLegend">Visible flow</span><span class="dependencyLegend">Dependency</span><span class="criticalLegend">Longest chain</span><span class="cycleLegend">Cycle</span><span class="parentLegend">Parent (selected)</span><span class="riskLegend">Merge/worktree risk</span></div>';
  const graphIssuesHtml = `<div class="graphIssueStack">${dependencyWarningHtml}${mergeRiskHtml}</div>`;

  return `<div class="graphPane" data-workspace-path="${escapeHtml(workspacePath)}"><div class="graphHeader"><div><div class="workspaceName">Execution Map</div><div class="graphGestureHint">A new viewport focuses Now/Next; saved views keep their position · Point anywhere and wheel to zoom there · Drag to pan · Option/Alt+drag a box to zoom · Double-click to fit all</div></div><div class="graphHeaderActions"><div class="workspaceSummary">${graphWorkSummary}<span class="summaryPill dependencySummary">${graph.edges.length} deps</span>${criticalSummary}${cycleSummary}${dependencyWarningSummary}${mergeRiskSummary}</div><div class="graphControls" role="group" aria-label="Graph zoom controls"><button type="button" data-graph-action="out" title="Zoom out" aria-label="Zoom out">−</button><span class="graphZoomValue" aria-live="polite">100%</span><button type="button" data-graph-action="in" title="Zoom in" aria-label="Zoom in">+</button><button type="button" data-graph-action="focus" title="Center recorded in-progress and ready-next tasks"${runningCount + nextReadyCount === 0 ? " disabled" : ""}>Focus</button><button type="button" data-graph-action="fit">Fit all</button></div></div></div>${graphIssuesHtml}<div class="graphDetailsHost"></div><div class="graphMapFrame"><div class="graphMapHeader"><div class="graphMapHeaderMain">${criticalPathHtml}${graphLegendHtml}</div><svg class="graphMiniMap" role="img" aria-label="Graph overview. The outlined rectangle is the current viewport."></svg></div><div class="graphScroller" tabindex="0" aria-label="Dependency graph. Point anywhere and wheel to zoom around that location. Drag to pan, Option or Alt drag a box to zoom, use arrow keys to pan, press F to focus Now and Next, and press zero to fit all."><div class="graphCanvas" data-graph-width="${graphWidth}" data-graph-height="${graphHeight}" style="width:${graphWidth}px;height:${graphHeight}px"><div class="graphContent" style="width:${graphWidth}px;height:${graphHeight}px;--graph-node-width:${GRAPH_NODE_WIDTH}px">${edgeHtml}<svg class="dependencyOverlay" aria-hidden="true"></svg>${levelGuideHtml}<div class="graphNodes">${boundaryNodeHtml}${nodeHtml}</div></div></div><div class="graphZoomSelection" hidden></div></div></div></div>`;
}

export function renderBeadsWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  result: BeadLoadResult
) {
  const nonce = getNonce();
  const rows = result.groups;
  const localWorkspacePaths = new Set(
    [...rows, ...result.emptyWorkspaces, ...(result.localWorkspaces ?? [])]
      .filter((workspace) => workspace.storageKind === "local")
      .map((workspace) => workspace.workspacePath)
  );
  const hasBeadsWorkspaces = [
    ...rows,
    ...result.emptyWorkspaces,
    ...result.unavailableWorkspaces
  ].some((workspace) => workspace.storageKind !== "local");
  const showWorkspaceLabel =
    rows.length + result.emptyWorkspaces.length + result.unavailableWorkspaces.length > 1;
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "out", BEADS_WEBVIEW_SCRIPT)
  );

  let bodyHtml = "";
  if (
    rows.length === 0 &&
    result.emptyWorkspaces.length === 0 &&
    result.unavailableWorkspaces.length === 0
  ) {
    bodyHtml =
      '<div class="empty">Open a folder to create tasks, connect dependencies, and plan AI work.</div>';
  } else {
    const agentAliases = buildAgentAliasMap(
      rows.flatMap((group) =>
        group.items.flatMap((item) => [item.agent, item.assignee, item.model])
      )
    );
    const populatedHtml = rows
      .map((group) => {
        const isLocal = group.storageKind === "local";
        const taskStoreAvailable = isLocal || result.bdExecutableStatus.available;
        const agentWriteCapability = (result.agentWriteCapabilities ?? []).find(
          (entry) => entry.workspacePath === group.workspacePath
        )?.capability;
        const workspaceWriteCapability = (result.planImportCapabilities ?? []).find(
          (entry) => entry.workspacePath === group.workspacePath
        )?.capability;
        const writeAvailable = taskStoreAvailable && agentWriteCapability?.supported === true;
        const writeUnavailableReason = writeAvailable
          ? ""
          : !taskStoreAvailable
            ? "The Beads CLI is unavailable; configure bd before changing task state."
            : agentWriteCapability?.supported === false
              ? `AI actions are disabled because ${isLocal ? "tasks" : "Beads"} cannot be updated safely: ${agentWriteCapability.reason}`
              : `AI actions are unavailable because ${isLocal ? "task" : "Beads"} write capability is unconfirmed.`;
        const readinessKnown = group.readinessKnown;
        const workspaceWriteAvailable =
          taskStoreAvailable && workspaceWriteCapability?.supported === true;
        const workspaceWriteUnavailableReason = workspaceWriteAvailable
          ? ""
          : !taskStoreAvailable
            ? "The Beads CLI is unavailable; configure bd before changing task state."
            : workspaceWriteCapability?.supported === false
              ? `${isLocal ? "Task" : "Beads"} changes are disabled: ${workspaceWriteCapability.reason}`
              : `${isLocal ? "Task" : "Beads"} changes are disabled because write capability is unconfirmed.`;
        const writeCapabilityWarning =
          agentWriteCapability?.supported === false
            ? `<div class="warnings agentWriteWarning"><strong>AI actions disabled</strong><div>${escapeHtml(agentWriteCapability.reason)}</div></div>`
            : "";
        const flatItems = flattenBeadHierarchy(group.items);
        const childCountByParent = new Map<string, number>();
        let activeCount = 0;
        let blockedCount = 0;
        let parallelCount = 0;
        const models = new Set<string>();
        for (const entry of flatItems) {
          const status = normalizeBeadStatus(entry.item.status);
          if (status === "open" || status === "in_progress" || status === "blocked") {
            activeCount += 1;
          }
          if (status === "blocked") {
            blockedCount += 1;
          }
          if (entry.item.parallelizable) {
            parallelCount += 1;
          }
          const modelLabel = getDisplayLabel(getRawModelLabel(entry.item, status), agentAliases);
          if (modelLabel !== "") {
            models.add(modelLabel);
          }
          if (entry.parentId !== null) {
            childCountByParent.set(
              entry.parentId,
              (childCountByParent.get(entry.parentId) ?? 0) + 1
            );
          }
        }
        const workspaceTitle = showWorkspaceLabel ? group.workspace : "Tasks";
        const parallelReadyCandidates = flatItems
          .map((entry) => entry.item)
          .filter((item) => {
            const status = normalizeBeadStatus(item.status);
            return (
              item.readyByBd &&
              readinessKnown &&
              normalizeBeadType(item.type) !== "epic" &&
              !item.parallelizableSuppressed &&
              !item.synthetic &&
              status === "open"
            );
          });
        const parallelStartTargets =
          parallelReadyCandidates.length < 2
            ? []
            : parallelReadyCandidates.map((item) => ({
                issueId: item.id,
                title: item.title,
                ...(hasExplicitProvider(item) ? { provider: item.provider } : {}),
                ...(item.model.trim() === "" ? {} : { model: item.model }),
                ssot: item.ssot,
                worktree: isCodingSessionProvider(item) ? item.worktree : ""
              }));
        const parallelStartTargetIds = new Set(
          parallelStartTargets.map((target) => target.issueId)
        );
        const skippedParallelTargets = flatItems
          .map((entry) => entry.item)
          .filter((item) => {
            const status = normalizeBeadStatus(item.status);
            return (
              !parallelStartTargetIds.has(item.id) &&
              !item.synthetic &&
              (status === "open" || status === "in_progress" || status === "blocked")
            );
          })
          .map((item) => {
            const status = normalizeBeadStatus(item.status);
            const reason =
              status === "blocked"
                ? "blocked"
                : status === "in_progress"
                  ? "already in progress"
                  : item.parallelizableSuppressed
                    ? "marked serial"
                    : !item.readyByBd
                      ? isLocal
                        ? "dependencies are not complete"
                        : "not reported ready by bd"
                      : "fewer than two ready tasks";
            return { issueId: item.id, title: item.title, reason };
          });
        const workspaceSummary = [
          `<span class="summaryPill">${flatItems.length} total</span>`,
          `<span class="summaryPill activeSummary">${activeCount} active</span>`,
          blockedCount > 0
            ? `<span class="summaryPill blockedSummary">${blockedCount} blocked</span>`
            : "",
          parallelCount > 0
            ? `<span class="summaryPill parallelSummary">${parallelCount} parallel</span>`
            : "",
          models.size > 0
            ? `<span class="summaryPill modelSummary">${models.size} models</span>`
            : ""
        ]
          .filter((pill) => pill !== "")
          .join("");
        const dependencyWarnings = buildDependencyLintWarnings(
          flatItems.map((entry) => entry.item)
        );
        const itemsById = new Map(flatItems.map(({ item }) => [item.id, item]));
        const itemRows = flatItems
          .map(({ item, parentId, epicId, depth, orderIndex, guideColumns, isLastSibling }) => {
            const normalizedStatus = normalizeBeadStatus(item.status);
            const statusLabel = beadStatusLabel(normalizedStatus);
            const progressLabel =
              normalizedStatus === "in_progress" && item.progress !== null
                ? `${item.progress}%`
                : "";
            const normalizedPriority = normalizeBeadPriority(item.priority);
            const normalizedType = normalizeBeadType(item.type);
            const updatedTs = beadUpdatedTimestamp(item.updatedAt);
            const typeSortOrder =
              normalizedType === "epic"
                ? 0
                : normalizedType === "feature"
                  ? 1
                  : normalizedType === "bug"
                    ? 2
                    : normalizedType === "task"
                      ? 3
                      : 9;
            const prioritySortOrder = parseInt(normalizedPriority.substring(1), 10);
            const shortUpdated = beadShortDate(item.updatedAt);
            const worktreeLabel = getWorktreeLabel(item);
            const pullRequestLabel = getPullRequestLabel(item);
            const rawAgentLabel = getRawAgentLabel(item, normalizedStatus);
            const rawModelLabel = getRawModelLabel(item, normalizedStatus);
            const rowAgentLabel = getDisplayLabel(rawAgentLabel, agentAliases);
            const providerLabel = getProviderLabel(item);
            const rowModelLabel = getDisplayLabel(rawModelLabel, agentAliases);
            const rowAssigneeLabel = getDisplayLabel(getRawAssigneeLabel(item), agentAliases);
            const branchLabel = item.branch.trim();
            const artifactLabel = item.artifact.trim();
            const checkStatusLabel = item.checkStatus.trim();
            const syncRiskLabel = item.syncRisk.trim();
            const executionStateLabel = getExecutionStateLabel(
              item,
              normalizedStatus,
              isDerivedMergeTask(item)
            );
            const dependencyWarning = dependencyWarnings.get(item.id) ?? "";
            const executionBadges = [
              executionStateLabel === ""
                ? ""
                : `<span class="executionBadge stateBadge">${escapeHtml(executionStateLabel)}</span>`,
              isDerivedMergeTask(item)
                ? `<span class="executionBadge mergeBadge">Merge PR</span>`
                : "",
              item.parallelizable
                ? `<span class="executionBadge parallelBadge" title="${escapeHtml(item.parallelizableSource === "ready" ? "Ready and unblocked; can run alongside other ready tasks." : "Marked as parallelizable.")}">${escapeHtml(item.parallelizableSource === "ready" ? "Parallel ready" : "Parallel OK")}</span>`
                : "",
              rowAgentLabel === ""
                ? ""
                : `<span class="executionBadge ownerBadge">Owner ${escapeHtml(rowAgentLabel)}</span>`,
              isDerivedMergeTask(item)
                ? ""
                : `<span class="executionBadge providerBadge">Provider ${escapeHtml(providerLabel)}</span>`,
              rowModelLabel === ""
                ? ""
                : `<span class="executionBadge modelBadge">Model ${escapeHtml(rowModelLabel)}</span>`,
              renderArtifactAction(artifactLabel),
              item.ssot.trim() === "" ? "" : `<span class="executionBadge ssotBadge">SSOT</span>`,
              worktreeLabel === ""
                ? ""
                : `<span class="executionBadge worktreeBadge">WT ${escapeHtml(worktreeLabel)}</span>`,
              branchLabel === ""
                ? ""
                : `<span class="executionBadge branchBadge">BR ${escapeHtml(branchLabel)}</span>`,
              pullRequestLabel === ""
                ? ""
                : `<span class="executionBadge prBadge">PR ${escapeHtml(pullRequestLabel)}</span>`,
              checkStatusLabel === ""
                ? ""
                : `<span class="executionBadge checkBadge">Checks ${escapeHtml(checkStatusLabel)}</span>`,
              syncRiskLabel === ""
                ? ""
                : `<span class="executionBadge syncRiskBadge" title="Merge/sync risk">${escapeHtml(syncRiskLabel)}</span>`,
              dependencyWarning === ""
                ? ""
                : `<span class="executionBadge dependencyWarningBadge" title="${escapeHtml(dependencyWarning)}">Dep warn</span>`
            ]
              .filter((badge) => badge !== "")
              .join("");
            const parallelTitle = item.parallelizable
              ? item.parallelizableSource === "ready"
                ? "Ready and unblocked; can run alongside other ready tasks."
                : "Marked as parallelizable."
              : "Not marked as parallelizable.";
            const parallelLabel =
              item.parallelizableSource === "ready" ? "Ready" : item.parallelizable ? "OK" : "";
            const parallelCell =
              parallelLabel === ""
                ? `<span class="parallelEmpty" title="${escapeHtml(parallelTitle)}">-</span>`
                : `<span class="parallelMarker ${escapeHtml(item.parallelizableSource === "ready" ? "readyParallelMarker" : "explicitParallelMarker")}" title="${escapeHtml(parallelTitle)}">${escapeHtml(parallelLabel)}</span>`;
            const serializedItem = {
              ...item,
              storageKind: group.storageKind ?? "beads",
              workspacePath: group.workspacePath,
              editable: isLocal && workspaceWriteAvailable && !item.synthetic,
              normalizedStatus,
              displayAgent: rowAgentLabel,
              displayAssignee: rowAssigneeLabel === "" ? "-" : rowAssigneeLabel,
              displayModel: rowModelLabel === "" ? "-" : rowModelLabel,
              parentId: parentId ?? "",
              epicId: epicId ?? ""
            };
            const treeWidth = depth > 0 ? depth * 18 : 0;
            const childCount = childCountByParent.get(item.id) ?? 0;
            const detailsId = getBeadDetailsId(group.workspacePath, item.id);
            const initialRowStyle = isDefaultVisibleStatus(normalizedStatus)
              ? ""
              : ' style="display:none"';
            const rowClasses = [
              "beadRow",
              childCount > 0 ? "hasChildren" : "",
              dependencyWarning === "" ? "" : "dependencyWarningRow",
              item.parallelizable ? "parallelRow" : "",
              item.parallelizableSource === "ready"
                ? "parallelReadyRow"
                : item.parallelizable
                  ? "parallelExplicitRow"
                  : ""
            ]
              .filter((className) => className !== "")
              .join(" ");
            const hierarchyToggle =
              childCount > 0
                ? `<button class="collapseToggle" type="button" aria-expanded="true" title="Toggle subprojects"><span class="collapseIcon" aria-hidden="true">▾</span></button>`
                : '<span class="collapseSpacer" aria-hidden="true"></span>';
            return `<tr class="${rowClasses}"${initialRowStyle} data-id="${escapeHtml(item.id)}" data-workspace-path="${escapeHtml(group.workspacePath)}" data-details-id="${escapeHtml(detailsId)}" data-parent-id="${escapeHtml(parentId ?? "")}" data-epic-id="${escapeHtml(epicId ?? "")}" data-bead-type="${escapeHtml(normalizedType)}" data-depth="${depth}" data-child-count="${childCount}" data-order-index="${orderIndex}" data-guide-columns="${guideColumns.map((value) => (value ? "1" : "0")).join("")}" data-last-sibling="${isLastSibling ? "1" : "0"}" data-status="${escapeHtml(normalizedStatus)}" data-parallelizable="${item.parallelizable ? "1" : "0"}" data-parallel-source="${escapeHtml(item.parallelizableSource)}" data-item="${escapeHtml(encodeURIComponent(JSON.stringify(serializedItem)))}" data-updated-ts="${updatedTs}" data-type-sort="${typeSortOrder}" data-priority-sort="${Number.isNaN(prioritySortOrder) ? 9 : prioritySortOrder}"><td><span class="typeBadge type-${escapeHtml(normalizedType)}">${escapeHtml(item.type)}</span></td><td class="parallelCell">${parallelCell}</td><td><div class="titleCell" style="--tree-width:${treeWidth}px">${hierarchyToggle}<div class="titleContent"><div class="beadId">${escapeHtml(item.id)}</div><button class="beadTitle beadDetailsButton" type="button" aria-expanded="false" aria-controls="${escapeHtml(detailsId)}">${escapeHtml(item.title)}</button>${renderReadiness(item, itemsById, readinessKnown, isLocal)}${executionBadges === "" ? "" : `<div class="beadMeta">${executionBadges}</div>`}</div><button class="rowActionsButton" type="button" aria-haspopup="menu" aria-controls="rowContextMenu" aria-expanded="false" aria-label="${escapeHtml(`Actions for ${item.id}: ${item.title}`)}" title="Task actions">•••</button></div></td><td><div class="statusCell"><span class="statusBadge status-${escapeHtml(normalizedStatus.replace(/_/g, "-"))}">${escapeHtml(statusLabel)}</span>${progressLabel === "" ? "" : `<span class="progressText">${escapeHtml(progressLabel)}</span>`}</div></td><td><span class="priorityBadge priority-${escapeHtml(normalizedPriority.toLowerCase())}">${escapeHtml(normalizedPriority)}</span></td><td class="updatedCell" title="${escapeHtml(item.updatedAt)}">${escapeHtml(shortUpdated)}</td></tr>`;
          })
          .join("");
        const graphHtml = renderBeadsDependencyGraph(
          flatItems,
          group.workspacePath,
          agentAliases,
          writeAvailable,
          writeUnavailableReason,
          readinessKnown,
          isLocal
        );
        const agentWorkQueueHtml = renderAgentWorkQueue(
          flatItems.map((entry) => entry.item),
          group.workspacePath,
          agentAliases,
          writeAvailable,
          writeUnavailableReason,
          readinessKnown,
          writeCapabilityWarning,
          result.executionSnapshot,
          isLocal
        );
        const createAction = renderWorkspaceCreateAction(
          group.workspacePath,
          workspaceTitle,
          workspaceWriteAvailable,
          workspaceWriteUnavailableReason
        );
        const parallelAction =
          parallelStartTargets.length > 1
            ? `<button class="startParallelBeads workspaceAction" type="button" data-start-parallel-workspace="${escapeHtml(group.workspacePath)}" data-start-parallel-items="${encodeJsonData(parallelStartTargets)}" data-start-parallel-skipped="${encodeJsonData(skippedParallelTargets)}" title="${escapeHtml(writeAvailable ? `Assign and start the parallel-ready tasks currently visible through filters${skippedParallelTargets.length > 0 ? `; ${skippedParallelTargets.length} visible active task(s) may be skipped with reasons` : ""}` : writeUnavailableReason)}" aria-label="${escapeHtml(`Start ${parallelStartTargets.length} currently visible parallel-ready tasks in ${workspaceTitle}`)}"${writeAvailable ? "" : " disabled"}>${parallelStartTargets.length} Start Parallel</button>`
            : "";

        return `<section data-storage-kind="${group.storageKind ?? "beads"}" data-workspace-path="${escapeHtml(group.workspacePath)}" data-write-available="${workspaceWriteAvailable ? "1" : "0"}" data-write-unavailable-reason="${escapeHtml(workspaceWriteUnavailableReason)}"><div class="workspaceHeader"><div class="workspaceName">${escapeHtml(workspaceTitle)}</div><div class="workspaceHeaderRight"><div class="workspaceSummary">${workspaceSummary}</div>${createAction}${parallelAction}</div></div><div class="tableWrap"><svg class="hierarchyOverlay" aria-hidden="true"></svg><table><thead><tr><th aria-sort="none"><button class="sortToggle" data-sort-key="type" type="button" title="Sort by type">Type <span class="sortIcon" data-sort-key="type"> </span></button></th><th>Parallel</th><th>Title</th><th>Status</th><th aria-sort="none"><button class="sortToggle" data-sort-key="priority" type="button" title="Sort by priority">Priority <span class="sortIcon" data-sort-key="priority"> </span></button></th><th aria-sort="none"><button class="sortToggle" data-sort-key="updated" type="button" title="Sort by updated">Updated <span class="sortIcon" data-sort-key="updated"> </span></button></th></tr></thead><tbody>${itemRows}</tbody></table></div>${graphHtml}${agentWorkQueueHtml}</section>`;
      })
      .join("");
    const emptyHtml = result.emptyWorkspaces
      .map((workspace) => {
        const isLocal = workspace.storageKind === "local";
        const taskStoreAvailable = isLocal || result.bdExecutableStatus.available;
        const capability = (result.planImportCapabilities ?? []).find(
          (entry) => entry.workspacePath === workspace.workspacePath
        )?.capability;
        const writeAvailable = taskStoreAvailable && capability?.supported === true;
        const unavailableReason = writeAvailable
          ? ""
          : !taskStoreAvailable
            ? "The Beads CLI is unavailable; configure bd before changing task state."
            : capability?.supported === false
              ? `${isLocal ? "Task" : "Beads"} changes are disabled: ${capability.reason}`
              : `${isLocal ? "Task" : "Beads"} changes are disabled because write capability is unconfirmed.`;
        const workspaceTitle = showWorkspaceLabel ? workspace.workspace : "Tasks";
        const createAction = renderWorkspaceCreateAction(
          workspace.workspacePath,
          workspaceTitle,
          writeAvailable,
          unavailableReason
        );
        return `<section data-storage-kind="${workspace.storageKind ?? "beads"}" data-workspace-path="${escapeHtml(workspace.workspacePath)}" data-write-available="${writeAvailable ? "1" : "0"}" data-write-unavailable-reason="${escapeHtml(unavailableReason)}"><div class="workspaceHeader"><div class="workspaceName">${escapeHtml(workspaceTitle)}</div><div class="workspaceHeaderRight">${createAction}</div></div><div class="empty">No tasks exist yet. Use <strong>Create task</strong> to add the first one.${isLocal ? " You can also open <strong>Plan</strong> to review and import a task plan. Tasks and dependencies are saved in <code>.taskgraph/tasks.json</code> when you first create or import tasks. No Beads installation is needed." : ""}${writeAvailable ? "" : `<div class="emptyActionReason">${escapeHtml(unavailableReason)}</div>`}</div></section>`;
      })
      .join("");
    const unavailableHtml = result.unavailableWorkspaces
      .map(
        (workspace) =>
          `<section data-workspace-path="${escapeHtml(workspace.workspacePath)}" data-write-available="0" data-write-unavailable-reason="The Beads CLI is unavailable; configure bd before changing task state.">${showWorkspaceLabel ? `<div class="meta"><strong>${escapeHtml(workspace.workspace)}</strong></div>` : ""}<div class="empty">Beads is initialized, but the configured <code>bd</code> executable is unavailable, so current <code>.beads</code> data cannot be loaded. Set <code>beads-git-graph.bdPath</code> to a valid executable or install <code>bd</code> on PATH.</div></section>`
      )
      .join("");

    bodyHtml = populatedHtml + emptyHtml + unavailableHtml;
  }

  const syncCapabilities = (result.syncCapabilities ?? []).filter(
    (entry) => !localWorkspacePaths.has(entry.workspacePath)
  );
  const syncAvailable =
    result.bdExecutableStatus.available &&
    syncCapabilities.some((entry) => entry.capability.supported);
  const syncUnavailableReason = !result.bdExecutableStatus.available
    ? result.bdExecutableStatus.message?.trim() ||
      "The Beads CLI is unavailable; configure bd before syncing."
    : syncCapabilities.length === 0
      ? "No initialized Beads workspace is available to sync."
      : syncCapabilities
          .filter((entry) => !entry.capability.supported)
          .map((entry) => `${entry.workspace}: ${entry.capability.reason}`)
          .join(" · ") || "The active Beads CLI does not provide bd sync.";
  const warningHtml =
    result.warnings.length > 0
      ? `<div class="warnings"><strong>Sync warnings</strong><ul>${result.warnings
          .map((warning) => {
            const workspaceSyncCapability = syncCapabilities.find(
              (entry) => entry.workspacePath === warning.workspacePath
            )?.capability;
            const workspaceSyncAvailable =
              result.bdExecutableStatus.available && workspaceSyncCapability?.supported === true;
            const workspaceSyncReason = !result.bdExecutableStatus.available
              ? "The Beads CLI is unavailable; configure bd before syncing."
              : (workspaceSyncCapability?.reason ??
                "The active Beads CLI does not provide bd sync.");
            return `<li>${escapeHtml(warning.source)}: ${escapeHtml(warning.message)}${warning.workspacePath && !localWorkspacePaths.has(warning.workspacePath) ? ` <button class="warningAction" type="button" data-sync-workspace="${escapeHtml(warning.workspacePath)}" title="${escapeHtml(workspaceSyncAvailable ? "Sync this Beads workspace." : workspaceSyncReason)}"${workspaceSyncAvailable ? "" : " disabled"}>Sync Now</button>` : ""}</li>`;
          })
          .join("")}</ul></div>`
      : "";
  const errorHtml =
    result.errors.length > 0
      ? `<div class="errors"><strong>Parse errors</strong><ul>${result.errors.map((error) => `<li>${escapeHtml(error.source)}: ${escapeHtml(error.message)}</li>`).join("")}</ul></div>`
      : "";
  const planImportCapabilities = result.planImportCapabilities ?? [];
  const planWorkspaceOptions =
    planImportCapabilities.length === 0
      ? '<option value="">Open a workspace folder</option>'
      : planImportCapabilities
          .map(
            ({ workspace, workspacePath, capability }) =>
              `<option value="${escapeHtml(workspacePath)}" data-storage-kind="${localWorkspacePaths.has(workspacePath) ? "local" : "beads"}" data-plan-capability="${escapeHtml(encodeURIComponent(JSON.stringify(capability)))}">${escapeHtml(workspace)}</option>`
          )
          .join("");
  const planDraftHtml = `<section id="planDraftView" aria-label="AI task planning"><div class="planDraftHeader"><div><div class="workspaceName">AI Plan &amp; Parallel Run</div><p>Turn one goal into dependency-linked tasks, review the draft, then import and run only ready work.</p></div><label>Target workspace<select id="planDraftWorkspace"${planImportCapabilities.length === 0 ? " disabled" : ""}>${planWorkspaceOptions}</select></label></div><ol class="planFlow" aria-label="Planning workflow"><li><strong>1</strong><span>Describe goal</span></li><li><strong>2</strong><span>Review AI draft</span></li><li><strong>3</strong><span>Import tasks</span></li><li><strong>4</strong><span>Run ready tasks</span></li></ol><div class="planGoalComposer"><label for="planGoalText">What should this project accomplish?</label><textarea id="planGoalText" maxlength="4000" placeholder="Example: Compare three implementation approaches, build the selected one, and have a separate AI review the result."></textarea><div class="planGoalActions"><button id="generatePlanDraftWithAi" type="button"${planImportCapabilities.length === 0 ? ' title="Open a workspace folder first." disabled' : ""}>Generate task plan with AI</button><span id="planGenerationStatus" role="status" aria-live="polite">Nothing is sent until you choose Generate and approve the provider request.</span></div><p class="planPrivacyHint">AI generation creates an editable local draft only. It never imports tasks automatically. Do not include credentials or other secrets; response artifacts and imported task records are stored as plain text and task records may be Git-tracked.</p></div><details class="planAdvanced"><summary>Advanced: view or edit Plan Draft JSON</summary><div class="planDraftEditor"><label for="planDraftText">Draft JSON</label><textarea id="planDraftText" spellcheck="false" placeholder="Generate a draft, paste version 1 JSON, or load the example."></textarea><div class="planDraftEditorActions"><button id="loadPlanDraftExample" type="button">Load example</button><button id="previewPlanDraft" type="button">Preview edited JSON</button></div></div></details><div id="planDraftPreview" tabindex="-1" aria-label="Plan draft preview"><div class="empty">Generate or preview a draft to see tasks, validation errors, dependency levels, the longest dependency chain, parallel candidates, provider/model transitions, and pending mutations.</div></div></section>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:6px;background:var(--vscode-editor-background);font-size:13px;}
body[data-view-mode="loading"]>*{visibility:hidden;}
body[data-has-beads-workspaces="0"] #syncBeads{display:none;}
[hidden]{display:none!important;}
.toolbar{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:8px;margin-bottom:6px;padding:6px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));box-shadow:0 1px 4px rgba(0,0,0,.12);}
.toolbarMain{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;}
.toolbarActions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 0 auto;}
.toolbarStatsRow{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px;}
.filterEmptyState{display:flex;align-items:center;gap:8px;min-width:0;color:var(--vscode-descriptionForeground);font-size:11px;}
.filterEmptyState[hidden]{display:none;}
.filterEmptyState button{min-height:22px;padding:1px 8px;background:transparent;color:var(--vscode-textLink-foreground);border-color:var(--vscode-panel-border);}
.viewToggle{display:inline-flex;border:1px solid var(--vscode-panel-border);border-radius:6px;overflow:hidden;background:rgba(128,128,128,.08);}
.viewToggle button{height:24px;border:none;border-radius:0;background:transparent;color:var(--vscode-foreground);padding:0 9px;}
.viewToggle button.active{background:var(--vscode-button-background);color:var(--vscode-button-foreground);font-weight:700;}
.preset{height:24px;background:var(--vscode-dropdown-background);color:var(--vscode-dropdown-foreground);border:1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));border-radius:6px;padding:0 6px;font-size:11px;}
.chips{display:flex;gap:6px;flex-wrap:wrap;}
.chips:empty{display:none;}
.chip{display:inline-flex;align-items:center;gap:6px;min-height:20px;padding:2px 8px;border-radius:999px;font-size:11px;border:1px solid var(--vscode-panel-border);background:rgba(128,128,128,.12);}
.chip .remove{background:transparent;border:none;color:inherit;cursor:pointer;line-height:1;padding:0;font-size:12px;opacity:.8;}
.chip.status-open{border-left:3px solid #10b981;}
.chip.status-in_progress{border-left:3px solid #3b82f6;}
.chip.status-blocked{border-left:3px solid #ef4444;}
.chip.status-closed{border-left:3px solid #6b7280;}
.menu{position:relative;}
.menuPopup{display:none;position:absolute;top:30px;left:0;z-index:20;min-width:140px;background:var(--vscode-menu-background);border:1px solid var(--vscode-menu-border, var(--vscode-panel-border));box-shadow:0 4px 14px var(--vscode-widget-shadow);padding:6px;border-radius:8px;}
.menuPopup.open{display:block;}
.menuPopup button{display:block;width:100%;margin:2px 0;text-align:left;background:transparent;color:var(--vscode-menu-foreground);border:1px solid transparent;padding:4px 6px;border-radius:4px;}
.menuPopup button:hover{background:var(--vscode-menu-selectionBackground);color:var(--vscode-menu-selectionForeground);}
.contextMenu{display:none;position:fixed;z-index:40;min-width:140px;background:var(--vscode-menu-background);border:1px solid var(--vscode-menu-border, var(--vscode-panel-border));box-shadow:0 6px 18px var(--vscode-widget-shadow);padding:4px;border-radius:6px;}
.contextMenu.open{display:block;}
.contextMenu button{display:block;width:100%;margin:0;text-align:left;background:transparent;color:var(--vscode-menu-foreground);border:1px solid transparent;padding:6px 8px;border-radius:4px;}
.contextMenu button:hover:not(:disabled){background:var(--vscode-menu-selectionBackground);color:var(--vscode-menu-selectionForeground);}
.contextMenu button:disabled{opacity:.45;cursor:default;}
button{border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-background);color:var(--vscode-button-foreground);padding:4px 8px;cursor:pointer;border-radius:6px;font-size:11px;}
button:hover{background:var(--vscode-button-hoverBackground);}
button:focus-visible,select:focus-visible,.graphScroller:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px;}
#clearFilters{display:none;}
.actionBtn{display:inline-flex;align-items:center;justify-content:center;height:24px;padding:0 10px;border-radius:6px;background:rgba(128,128,128,.1);border:1px solid rgba(128,128,128,.5);gap:6px;transition:border-color .18s ease, background-color .18s ease, box-shadow .18s ease;}
.actionBtn:hover:not(:disabled){background:rgba(128,128,128,.2);}
.actionBtn:disabled,.workspaceAction:disabled,.warningAction:disabled{opacity:.45;cursor:default;}
button[data-pending-action="1"]:disabled{opacity:.72;cursor:progress;}
#syncBeads{min-width:68px;}
body[data-bd-available="1"][data-has-sync-warnings="1"] #syncBeads{border-color:var(--vscode-editorWarning-foreground, #f59e0b);background:rgba(245,158,11,.18);}
body[data-bd-available="1"][data-has-sync-warnings="1"] #syncBeads .toolbarActionLabel{font-weight:700;}
#openGitGraph{min-width:74px;}
#refresh{width:auto;min-width:80px;font-size:14px;line-height:1;}
.toolbarIcon{display:block;color:var(--vscode-button-foreground);}
.toolbarIcon.switchIcon{width:18px;height:18px;}
.toolbarIcon.refreshIcon{width:18px;height:18px;}
.toolbarActionLabel{color:var(--vscode-button-foreground);font-size:11px;line-height:1;}
.workspaceHeader{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:8px 0 5px;min-width:0;}
.workspaceName{font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.workspaceHeaderRight{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;min-width:0;}
.workspaceSummary{display:flex;justify-content:flex-end;gap:4px;flex-wrap:wrap;}
.workspaceAction{height:22px;padding:0 8px;border-radius:6px;border-color:rgba(34,197,94,.55);background:rgba(34,197,94,.16);color:var(--vscode-testing-iconPassed,#22c55e);font-weight:750;white-space:nowrap;}
.workspaceCreateAction{border-color:var(--vscode-panel-border);background:rgba(128,128,128,.1);color:var(--vscode-foreground);}
.summaryPill{display:inline-flex;align-items:center;min-height:18px;padding:1px 6px;border:1px solid var(--vscode-panel-border);border-radius:999px;background:rgba(128,128,128,.1);color:var(--vscode-descriptionForeground);font-size:10px;font-weight:600;white-space:nowrap;}
.activeSummary{border-color:rgba(59,130,246,.4);color:var(--vscode-textLink-foreground,#3b82f6);}
.blockedSummary{border-color:rgba(239,68,68,.5);color:var(--vscode-errorForeground,#ef4444);}
.parallelSummary{border-color:rgba(34,197,94,.45);color:var(--vscode-testing-iconPassed,#22c55e);}
.modelSummary{border-color:rgba(234,179,8,.5);color:var(--vscode-charts-yellow,#d97706);}
section{margin-bottom:12px;}
#beadsWorkspaceViews{overflow-anchor:none;}
.tableWrap{position:relative;border:1px solid var(--vscode-panel-border);border-radius:8px;overflow:hidden;background:var(--vscode-editor-background);}
body[data-view-mode="graph"] .tableWrap,body[data-view-mode="control"] .tableWrap{display:none;}
body[data-view-mode="table"] .graphPane,body[data-view-mode="control"] .graphPane{display:none;}
body[data-view-mode="table"] .agentWorkQueue,body[data-view-mode="graph"] .agentWorkQueue{display:none;}
body[data-view-mode="table"] .agentWriteWarning,body[data-view-mode="graph"] .agentWriteWarning{display:none;}
#beadsErrors{display:none!important;}
body[data-view-mode="plan"] #beadsWorkspaceViews{display:none;}
body:not([data-view-mode="plan"]) #planDraftView{display:none;}
body:not([data-view-mode="control"]) #parallelBatchResult{display:none;}
body[data-view-mode="plan"] .toolbarStatsRow{display:none;}
body[data-view-mode="plan"] .preset,body[data-view-mode="plan"] #chips,body[data-view-mode="plan"] .toolbarMain>.menu,body[data-view-mode="plan"] #clearFilters{display:none;}
.hierarchyOverlay{position:absolute;inset:0;z-index:0;width:100%;height:100%;pointer-events:none;overflow:visible;}
table{position:relative;z-index:1;width:100%;border-collapse:separate;border-spacing:0;font-size:13px;table-layout:fixed;}
th,td{text-align:left;border-bottom:1px solid var(--vscode-panel-border);padding:6px 5px;vertical-align:middle;font-size:13px;}
tbody tr:last-child td{border-bottom:none;}
th{position:sticky;top:0;z-index:2;font-weight:700;line-height:18px;padding:6px 5px;opacity:.95;background:var(--vscode-sideBar-background,var(--vscode-editor-background));box-shadow:0 1px 0 var(--vscode-panel-border);}
th:nth-child(1){width:52px;}th:nth-child(2){width:72px;}th:nth-child(4){width:78px;}th:nth-child(5){width:56px;}th:nth-child(6){width:84px;}
.sortToggle{display:inline-flex;align-items:center;justify-content:flex-start;width:100%;gap:4px;background:transparent;border:none;color:inherit;padding:0;cursor:pointer;font:inherit;}
.sortToggle:hover{text-decoration:underline;}
.beadRow{cursor:pointer;transition:background-color .12s ease;}
.beadRow:hover{background:rgba(128,128,128,.08);}
.beadRow.selected{background:rgba(59,130,246,.16);}
.beadRow.selected td:first-child{box-shadow:inset 3px 0 0 var(--vscode-textLink-foreground,#3b82f6);}
.beadRow.parallelReadyRow td{background:linear-gradient(90deg, rgba(34,197,94,.1), transparent 190px);}
.beadRow.dependencyWarningRow td{background:linear-gradient(90deg, rgba(245,158,11,.13), transparent 210px);}
.parallelCell{text-align:center;}
.parallelMarker{display:inline-flex;align-items:center;justify-content:center;min-width:42px;min-height:19px;padding:1px 6px;border-radius:999px;border:1px solid rgba(34,197,94,.62);font-size:10px;font-weight:750;line-height:15px;color:var(--vscode-testing-iconPassed, #22c55e);background:rgba(34,197,94,.16);white-space:nowrap;}
.explicitParallelMarker{border-color:rgba(59,130,246,.62);color:var(--vscode-textLink-foreground, #3b82f6);background:rgba(59,130,246,.14);}
.parallelEmpty{display:inline-flex;align-items:center;justify-content:center;min-width:42px;color:var(--vscode-descriptionForeground);opacity:.45;font-size:11px;}
.beadId{font-size:10px;color:var(--vscode-descriptionForeground);margin-bottom:2px;}
.titleCell{position:relative;display:flex;align-items:flex-start;gap:6px;min-width:0;padding-left:calc(var(--tree-width, 0px) + 4px);}
.titleContent{min-width:0;flex:1 1 auto;}
.taskReadiness{margin-top:4px;font-size:11px;line-height:1.4;white-space:normal;overflow-wrap:anywhere;color:var(--vscode-descriptionForeground);}
.taskReadiness strong{color:var(--vscode-foreground);margin-right:3px;}
.taskReadiness.waiting strong{color:var(--vscode-editorWarning-foreground,#f59e0b);}
.taskReadiness.confirmed strong{color:var(--vscode-testing-iconPassed,#73c991);}
.rowActionsButton{display:inline-flex;align-items:center;justify-content:center;flex:0 0 26px;width:26px;height:22px;margin-top:0;padding:0;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--vscode-descriptionForeground);font-size:11px;letter-spacing:-1px;}
.rowActionsButton:hover,.rowActionsButton:focus-visible{border-color:var(--vscode-panel-border);background:rgba(128,128,128,.12);color:var(--vscode-foreground);}
.collapseToggle{display:inline-flex;align-items:center;justify-content:center;flex:0 0 18px;width:18px;height:18px;margin-top:1px;padding:0;border-radius:5px;border:1px solid transparent;background:transparent;color:var(--vscode-descriptionForeground);}
.collapseToggle:hover{border-color:var(--vscode-panel-border);background:rgba(128,128,128,.12);}
.collapseToggle[aria-expanded="false"] .collapseIcon{transform:rotate(-90deg);}
.collapseIcon{display:block;line-height:1;transition:transform .12s ease;}
.collapseSpacer{flex:0 0 18px;width:18px;height:18px;}
.hierarchyGuideShadow{fill:none;stroke:rgba(0,0,0,.18);stroke-width:3.8;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;opacity:.45;}
.hierarchyGuideLine{fill:none;stroke:var(--vscode-textLink-foreground, #4da3ff);stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;opacity:1;}
.hierarchyGuideVertical{stroke-linecap:butt;}
.hierarchyGuideNodeShadow{fill:rgba(0,0,0,.22);vector-effect:non-scaling-stroke;opacity:.4;}
.hierarchyGuideNode{fill:var(--vscode-textLink-foreground, #4da3ff);vector-effect:non-scaling-stroke;opacity:1;}
.beadTitle{font-size:13px;font-weight:650;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.beadDetailsButton{display:block;width:100%;padding:0;border:none;border-radius:2px;background:transparent;color:inherit;text-align:left;font:inherit;}
.beadDetailsButton:hover{background:transparent;text-decoration:underline;}
.beadMeta{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:4px;}
.executionBadge{display:inline-flex;align-items:center;max-width:100%;padding:1px 6px;border-radius:6px;border:1px solid rgba(128,128,128,.42);font-size:10px;font-weight:650;line-height:15px;color:var(--vscode-descriptionForeground);background:rgba(128,128,128,.1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.stateBadge{border-color:rgba(20,184,166,.55);color:var(--vscode-charts-cyan,#14b8a6);background:rgba(20,184,166,.13);}
.ownerBadge{border-color:rgba(14,165,233,.55);color:var(--vscode-textLink-foreground,#0ea5e9);background:rgba(14,165,233,.12);}
.parallelBadge{border-color:rgba(34,197,94,.65);color:var(--vscode-testing-iconPassed, #22c55e);background:rgba(34,197,94,.16);}
.mergeBadge{border-color:rgba(249,115,22,.55);color:var(--vscode-charts-orange, #f97316);background:rgba(249,115,22,.14);}
.modelBadge{border-color:rgba(59,130,246,.55);color:var(--vscode-textLink-foreground, #3b82f6);background:rgba(59,130,246,.12);}
.providerBadge{border-color:rgba(168,85,247,.55);color:var(--vscode-charts-purple, #a855f7);background:rgba(168,85,247,.12);}
.artifactBadge{border-color:rgba(20,184,166,.55);color:var(--vscode-charts-green, #14b8a6);background:rgba(20,184,166,.12);}
.ssotBadge{border-color:rgba(168,85,247,.5);color:var(--vscode-charts-purple,#a855f7);background:rgba(168,85,247,.12);}
.worktreeBadge{border-color:rgba(234,179,8,.55);color:var(--vscode-charts-yellow, #d97706);background:rgba(234,179,8,.12);}
.branchBadge{border-color:rgba(20,184,166,.5);color:var(--vscode-charts-cyan,#14b8a6);background:rgba(20,184,166,.12);}
.prBadge{border-color:rgba(249,115,22,.55);color:var(--vscode-charts-orange,#f97316);background:rgba(249,115,22,.13);}
.checkBadge{border-color:rgba(34,197,94,.55);color:var(--vscode-testing-iconPassed,#22c55e);background:rgba(34,197,94,.13);}
.syncRiskBadge{border-color:rgba(239,68,68,.55);color:var(--vscode-errorForeground,#ef4444);background:rgba(239,68,68,.13);}
.dependencyWarningBadge{border-color:rgba(245,158,11,.62);color:var(--vscode-editorWarning-foreground,#f59e0b);background:rgba(245,158,11,.15);}
.statusCell{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.typeBadge,.statusBadge,.priorityBadge{display:inline-flex;align-items:center;justify-content:center;padding:1px 6px;border-radius:6px;font-size:10px;font-weight:650;white-space:nowrap;}
.priorityBadge{min-width:34px;}
.progressText{font-size:10px;font-weight:700;color:var(--vscode-textLink-foreground);white-space:nowrap;}
.type-feature{background:#16a34a;color:#fff;}
.type-bug{background:#dc2626;color:#fff;}
.type-task{background:#eab308;color:#1f2937;}
.type-epic{background:#9333ea;color:#fff;}
.type-other{background:#64748b;color:#fff;}
.status-open{background:#10b981;color:#fff;}
.status-in-progress{background:#3b82f6;color:#fff;}
.status-blocked{background:#ef4444;color:#fff;}
.status-closed{background:#6b7280;color:#fff;}
.status-other{background:#64748b;color:#fff;}
.priority-p0{background:#ef4444;color:#fff;}
.priority-p1{background:#f97316;color:#fff;}
.priority-p2{background:#facc15;color:#1f2937;}
.priority-p3{background:#22c55e;color:#fff;}
.priority-p4{background:#6b7280;color:#fff;}
.empty{font-size:12px;line-height:1.5;opacity:.9;}
.emptyActionReason{margin-top:6px;color:var(--vscode-descriptionForeground);font-size:11px;}
.updatedCell{font-size:10px;white-space:nowrap;text-align:right;}
.warnings,.errors{margin-top:10px;padding-top:8px;border-top:1px solid var(--vscode-panel-border);font-size:12px;}
.warnings ul,.errors ul{margin:6px 0 0;padding-left:18px;}
.warnings strong{color:var(--vscode-editorWarning-foreground, var(--vscode-textLink-foreground));}
.warningAction{margin-left:8px;padding:1px 8px;font-size:11px;line-height:1.6;vertical-align:middle;}
.commitLink{font-size:11px;padding:2px 6px;}
.stats{font-size:11px;opacity:.85;margin:0;white-space:nowrap;}
.inlineDetailsRow td{padding:0 4px 8px;border-bottom:none;}
.details{margin:0;padding:10px;border:1px solid var(--vscode-panel-border);font-size:12px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));border-radius:8px;box-shadow:0 1px 4px rgba(0,0,0,.1);}
.detailsHeader{display:grid;gap:4px;margin-bottom:8px;}
.detailsTitle{font-size:13px;font-weight:700;line-height:1.3;}
.detailsId{color:var(--vscode-descriptionForeground);font-size:11px;}
.detailsPills{display:flex;flex-wrap:wrap;gap:4px;}
.detailPill{display:inline-flex;align-items:center;min-height:18px;padding:1px 6px;border-radius:6px;border:1px solid var(--vscode-panel-border);background:rgba(128,128,128,.1);font-size:10px;font-weight:650;color:var(--vscode-descriptionForeground);}
.detailsGrid{display:grid;grid-template-columns:minmax(80px,110px) minmax(0,1fr);gap:5px 10px;}
.detailsGrid .key{opacity:.78;font-size:11px;}
.detailsGrid div:nth-child(2n){min-width:0;overflow-wrap:anywhere;}
.detailsDescription{margin-top:8px;padding-top:8px;border-top:1px solid var(--vscode-panel-border);white-space:pre-wrap;line-height:1.45;}
.agentWorkQueue{border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-editor-background);overflow:hidden;}
.agentPlanPanel,.agentExecutionPanel{min-width:0;padding:10px 12px;border-bottom:1px solid var(--vscode-panel-border);}
.agentExecutionSectionHeader{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;}
.agentExecutionSectionHeader h3{font-size:12px;margin:0;}
.agentExecutionSectionHeader>span,.agentExecutionHint{font-size:11px;color:var(--vscode-descriptionForeground);}
.agentExecutionHint{margin:5px 0 8px;line-height:1.4;}
.agentPlanList,.agentExecutionList{list-style:none;margin:0;padding:0;overflow:auto;overscroll-behavior:contain;overflow-anchor:none;border:1px solid var(--vscode-panel-border);border-radius:5px;}
.agentPlanList{max-height:260px;}
.agentExecutionList{height:200px;}
.agentPlanRow,.agentExecutionRow{padding:8px;min-width:0;border-bottom:1px solid var(--vscode-panel-border);overflow-wrap:anywhere;}
.agentPlanRow{padding-left:calc(8px + var(--plan-depth,0)*12px);}
.agentPlanRow[data-dispatch-policy="preferred"]{border-left:3px solid var(--vscode-textLink-foreground,#3b82f6);}
.agentPlanRow[data-dispatch-policy="pinned"]{border-left:3px solid var(--vscode-charts-orange,#f97316);}
.agentExecutionHeading{display:flex;gap:8px;justify-content:space-between;align-items:flex-start;}
.agentExecutionHeading>span{min-width:0;flex:1;font-weight:600;}
.agentExecutionHeading>button{flex:none;font-size:11px;padding:2px 6px;}
.agentPlanRelations,.agentPlanAssignment,.agentPlanStatus,.agentExecutionMeta{display:block;font-size:11px;color:var(--vscode-descriptionForeground);margin-top:3px;}
.agentExecutionPhase{display:inline-block;margin-top:5px;font-size:11px;}
.agentExecutionTime{display:block;margin-top:3px;font-size:10px;color:var(--vscode-descriptionForeground);}
.agentExecutionRow[data-execution-active="1"] .agentExecutionPhase{color:var(--vscode-textLink-foreground);}
.agentExecutionEmpty{padding:12px;color:var(--vscode-descriptionForeground);font-size:11px;}
.agentWorkQueueHeader{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:10px 12px;border-bottom:1px solid var(--vscode-panel-border);background:var(--vscode-sideBar-background,var(--vscode-editor-background));}
.agentWorkQueueTitle{font-size:12px;font-weight:800;}
.agentWorkQueueHint{margin-top:2px;color:var(--vscode-descriptionForeground);font-size:10px;line-height:1.35;}
.agentWorkOverview{display:flex;justify-content:flex-end;gap:4px;flex-wrap:wrap;}
.agentWorkOverviewPill{display:grid;grid-template-columns:auto auto;gap:4px;align-items:center;min-height:20px;padding:2px 7px;border:1px solid var(--vscode-panel-border);border-radius:999px;background:rgba(128,128,128,.08);font-size:10px;color:var(--vscode-descriptionForeground);}
.agentWorkOverviewPill strong{color:var(--vscode-foreground);font-size:11px;}
.agentWorkOverviewPill.attention{border-color:rgba(239,68,68,.55);color:var(--vscode-errorForeground,#ef4444);}
.agentWorkOverviewPill.review{border-color:rgba(249,115,22,.55);color:var(--vscode-charts-orange,#f97316);}
.agentWorkOverviewPill.running{border-color:rgba(59,130,246,.5);color:var(--vscode-textLink-foreground,#3b82f6);}
.agentWorkOverviewPill.queue{border-color:rgba(34,197,94,.5);color:var(--vscode-testing-iconPassed,#22c55e);}
.agentWorkLanes{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;padding:10px;align-items:start;}
.agentWorkLane{display:grid;grid-template-rows:auto minmax(0,1fr);min-width:0;border:1px solid var(--vscode-panel-border);border-radius:8px;background:rgba(128,128,128,.045);overflow:hidden;}
.agentWorkLaneHeader{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 8px;border-bottom:1px solid var(--vscode-panel-border);font-size:11px;font-weight:800;}
.agentWorkLaneCount{display:inline-flex;align-items:center;justify-content:center;min-width:20px;min-height:18px;padding:0 5px;border-radius:999px;background:rgba(128,128,128,.14);font-size:10px;}
.agentWorkLane[data-work-lane="attention"] .agentWorkLaneHeader{color:var(--vscode-errorForeground,#ef4444);}
.agentWorkLane[data-work-lane="review"] .agentWorkLaneHeader{color:var(--vscode-charts-orange,#f97316);}
.agentWorkLane[data-work-lane="running"] .agentWorkLaneHeader{color:var(--vscode-textLink-foreground,#3b82f6);}
.agentWorkLane[data-work-lane="queue"] .agentWorkLaneHeader{color:var(--vscode-testing-iconPassed,#22c55e);}
.agentWorkLaneCards{display:grid;align-content:start;gap:6px;padding:6px;max-height:460px;overflow:auto;}
.agentWorkCard{display:grid;gap:5px;padding:8px;border:1px solid var(--vscode-panel-border);border-radius:7px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));box-shadow:0 1px 2px rgba(0,0,0,.08);}
.agentWorkCardTop,.agentWorkCardMeta,.agentWorkCardActions{display:flex;align-items:center;gap:5px;flex-wrap:wrap;}
.agentWorkCardTop{justify-content:space-between;}
.agentWorkCardTitle{font-size:11px;font-weight:750;line-height:1.35;overflow-wrap:anywhere;}
.agentWorkReason{color:var(--vscode-descriptionForeground);font-size:10px;line-height:1.35;overflow-wrap:anywhere;}
.agentWorkCardActions{align-items:flex-start;justify-content:flex-end;margin-top:2px;}
.agentWorkLaneEmpty{padding:10px 8px;color:var(--vscode-descriptionForeground);font-size:10px;text-align:center;}
.parallelBatchResult{display:grid;gap:9px;margin:0 0 10px;padding:11px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-editor-background);}
.parallelBatchHeader{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;}
.parallelBatchHeader h2{margin:0;font-size:13px;}
.parallelBatchHeader p{margin:3px 0 0;color:var(--vscode-descriptionForeground);font-size:10px;}
.parallelBatchSummary{display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;}
.parallelBatchList{display:grid;gap:6px;margin:0;padding:0;list-style:none;}
.parallelBatchItem{display:grid;grid-template-columns:minmax(120px,.7fr) minmax(100px,.45fr) minmax(180px,1.4fr) auto;align-items:center;gap:8px;padding:7px 8px;border:1px solid var(--vscode-panel-border);border-radius:7px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));}
.parallelBatchTask{min-width:0;font-size:11px;font-weight:750;overflow-wrap:anywhere;}
.parallelBatchStatus{font-size:10px;font-weight:800;text-transform:uppercase;}
.parallelBatchStatus[data-status="edit-applied"],.parallelBatchStatus[data-status="response-ready"],.parallelBatchStatus[data-status="session-started"],.parallelBatchStatus[data-status="prompt-prepared"]{color:var(--vscode-testing-iconPassed,#22c55e);}
.parallelBatchStatus[data-status="failed"]{color:var(--vscode-errorForeground,#ef4444);}
.parallelBatchStatus[data-status="cancelled"],.parallelBatchStatus[data-status="skipped"]{color:var(--vscode-editorWarning-foreground,#f59e0b);}
.parallelBatchMessage{min-width:0;color:var(--vscode-descriptionForeground);font-size:10px;line-height:1.35;overflow-wrap:anywhere;}
.parallelBatchRetry{white-space:nowrap;background:transparent;color:var(--vscode-foreground);border-color:var(--vscode-panel-border);}
.graphPane{position:relative;display:flex;flex-direction:column;height:clamp(360px,calc(100vh - 132px),900px);border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-editor-background);overflow:hidden;padding:0;}
.graphHeader{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:0;position:sticky;top:0;left:0;z-index:5;background:var(--vscode-editor-background);padding:10px 12px 8px;border-bottom:1px solid var(--vscode-panel-border);}
.graphHeaderActions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;}
.graphGestureHint{margin-top:2px;color:var(--vscode-descriptionForeground);font-size:10px;line-height:1.3;}
.graphControls{display:inline-flex;align-items:center;gap:2px;border:1px solid var(--vscode-panel-border);border-radius:6px;padding:2px;background:rgba(128,128,128,.08);}
.graphControls button{min-width:24px;height:22px;padding:0 6px;background:transparent;color:var(--vscode-foreground);}
.graphControls button:hover{background:rgba(128,128,128,.18);}
.graphZoomValue{min-width:38px;text-align:center;color:var(--vscode-descriptionForeground);font-size:10px;font-variant-numeric:tabular-nums;}
.graphRunningSummary{border-color:rgba(59,130,246,.62);color:var(--vscode-textLink-foreground,#3b82f6);}
.graphRunningSummary.isEmpty .graphRunningDot{display:none;animation:none;}
.graphNextSummary{border-color:rgba(34,197,94,.62);color:var(--vscode-testing-iconPassed,#22c55e);}
.graphRunningSummary strong,.graphNextSummary strong{font-variant-numeric:tabular-nums;}
.criticalSummary{border-color:rgba(236,72,153,.5);color:var(--vscode-charts-pink,#ec4899);}
.cycleSummary{border-color:rgba(168,85,247,.55);color:var(--vscode-charts-purple,#a855f7);}
.dependencyWarningSummary{border-color:rgba(245,158,11,.55);color:var(--vscode-editorWarning-foreground,#f59e0b);}
.mergeRiskSummary{border-color:rgba(239,68,68,.55);color:var(--vscode-errorForeground,#ef4444);}
.graphIssueStack{position:absolute;z-index:8;left:16px;bottom:16px;display:grid;gap:6px;width:min(400px,calc(50% - 24px));max-height:calc(100% - 116px);padding:0;overflow:auto;pointer-events:none;}
.graphIssueStack:empty,.graphDetailsHost:empty,.agentWorkDetailsHost:empty{display:none;}
.graphDetailsHost{position:absolute;z-index:9;top:88px;right:16px;bottom:16px;display:flex;align-items:flex-end;width:min(440px,calc(100% - 32px));pointer-events:none;}
.graphDetailsHost .graphSelectedDetails{width:100%;max-height:100%;pointer-events:auto;}
.agentWorkDetailsHost{display:grid;gap:6px;margin:8px 0 10px;}
.graphSelectedDetails{position:relative;max-height:min(300px,38vh);overflow:auto;border:1px solid var(--vscode-focusBorder,var(--vscode-panel-border));border-radius:8px;background:var(--vscode-editor-background);box-shadow:0 4px 14px rgba(0,0,0,.18);}
.graphSelectedDetails .details{border:0;border-radius:0;}
.graphSelectedDetailsClose{position:sticky;z-index:2;top:6px;float:right;margin:6px 6px -32px 0;width:26px;height:26px;padding:0;border-radius:999px;background:var(--vscode-button-secondaryBackground,var(--vscode-button-background));color:var(--vscode-button-secondaryForeground,var(--vscode-button-foreground));}
.graphIssueDrawer{border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));box-shadow:0 4px 14px rgba(0,0,0,.18);pointer-events:auto;}
.graphIssueDrawer summary{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:28px;padding:4px 8px;cursor:pointer;list-style:none;font-size:11px;font-weight:750;color:var(--vscode-descriptionForeground);}
.graphIssueDrawer summary::-webkit-details-marker{display:none;}
.graphIssueDrawer summary::before{content:"";width:0;height:0;border-top:4px solid transparent;border-bottom:4px solid transparent;border-left:5px solid currentColor;opacity:.8;}
.graphIssueDrawer[open] summary::before{transform:rotate(90deg);}
.graphIssueDrawer summary span{margin-right:auto;}
.graphIssueDrawer summary strong{display:inline-flex;align-items:center;min-height:18px;padding:1px 7px;border-radius:999px;border:1px solid currentColor;font-size:10px;}
.dependencyIssueDrawer summary{color:var(--vscode-editorWarning-foreground,#f59e0b);}
.mergeRiskIssueDrawer summary{color:var(--vscode-errorForeground,#ef4444);}
.graphMapFrame{display:flex;flex:1 1 auto;flex-direction:column;min-height:0;margin:10px 12px 12px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));overflow:hidden;}
.graphMapHeader{display:grid;grid-template-columns:minmax(0,1fr) 170px;align-items:center;gap:10px;padding:8px 10px;border-bottom:1px solid var(--vscode-panel-border);background:rgba(128,128,128,.06);}
.graphMapHeaderMain{display:grid;gap:6px;min-width:0;}
.graphMiniMap{box-sizing:border-box;width:170px;height:78px;border:1px solid var(--vscode-panel-border);border-radius:6px;background:var(--vscode-editor-background);}
.graphMiniMapEdge{stroke:rgba(148,163,184,.72);stroke-width:1.25;vector-effect:non-scaling-stroke;}
.graphMiniMapEdge.chain{stroke:var(--vscode-charts-pink,#ec4899);stroke-width:1.8;}
.graphMiniMapEdge.cycle{stroke:var(--vscode-charts-purple,#a855f7);stroke-width:1.8;}
.graphMiniMapNode{fill:color-mix(in srgb,var(--vscode-foreground) 36%,transparent);stroke:var(--vscode-panel-border);stroke-width:1;vector-effect:non-scaling-stroke;}
.graphMiniMapNode.boundary{fill:color-mix(in srgb,var(--vscode-textLink-foreground,#3b82f6) 52%,transparent);}
.graphMiniMapNode.running{stroke:var(--vscode-textLink-foreground,#3b82f6);stroke-width:2;}
.graphMiniMapNode.nextReady{stroke:var(--vscode-testing-iconPassed,#22c55e);stroke-width:2;}
.graphMiniMapNode.running:not(.chain):not(.cycle){fill:color-mix(in srgb,var(--vscode-textLink-foreground,#3b82f6) 55%,transparent);}
.graphMiniMapNode.nextReady:not(.chain):not(.cycle){fill:color-mix(in srgb,var(--vscode-testing-iconPassed,#22c55e) 48%,transparent);}
.graphMiniMapNode.chain{fill:color-mix(in srgb,var(--vscode-charts-pink,#ec4899) 65%,transparent);}
.graphMiniMapNode.cycle{fill:color-mix(in srgb,var(--vscode-charts-purple,#a855f7) 65%,transparent);}
.graphMiniMapViewport{fill:color-mix(in srgb,var(--vscode-focusBorder,#3b82f6) 12%,transparent);stroke:var(--vscode-focusBorder,#3b82f6);stroke-width:2;vector-effect:non-scaling-stroke;}
.graphPathStrip{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:8px;min-width:0;}
.graphPathStrip span{font-size:10px;font-weight:800;text-transform:uppercase;color:var(--vscode-charts-pink,#ec4899);letter-spacing:0;}
.graphPathStrip strong{font-size:11px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.emptyCriticalPath span,.emptyCriticalPath strong{color:var(--vscode-descriptionForeground);}
.cycleGraphPath span,.cycleGraphPath strong{color:var(--vscode-charts-purple,#a855f7);}
.graphLegend{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin:0;}
.graphLegend span{display:inline-flex;align-items:center;gap:5px;min-height:18px;padding:1px 7px;border-radius:999px;border:1px solid var(--vscode-panel-border);font-size:10px;font-weight:700;color:var(--vscode-descriptionForeground);background:rgba(128,128,128,.08);}
.graphLegend span::before{content:"";width:14px;height:0;border-top:2px solid currentColor;}
.runningLegend{color:var(--vscode-textLink-foreground,#3b82f6)!important;}
.nextReadyLegend{color:var(--vscode-testing-iconPassed,#22c55e)!important;}
.runningLegend::before,.nextReadyLegend::before{width:8px!important;height:8px!important;border:0!important;border-radius:999px;background:currentColor;}
.flowLegend{color:var(--vscode-textLink-foreground,#3b82f6)!important;}
.dependencyLegend{color:rgba(148,163,184,.95)!important;}
.criticalLegend{color:var(--vscode-charts-pink,#ec4899)!important;}
.criticalLegend::before{border-top-width:3px!important;}
.cycleLegend{color:var(--vscode-charts-purple,#a855f7)!important;}
.cycleLegend::before{border-top-width:3px!important;border-top-style:dotted!important;}
.parentLegend{color:var(--vscode-textLink-foreground,#3b82f6)!important;}
.parentLegend::before{border-top-style:dashed!important;}
.riskLegend{color:var(--vscode-errorForeground,#ef4444)!important;}
.riskLegend::before{height:7px!important;border:1px solid currentColor!important;border-radius:2px;background:rgba(239,68,68,.12);}
.graphWarningBand{display:flex;flex-wrap:wrap;gap:4px;margin:0;padding:0 8px 8px;max-height:92px;overflow:auto;}
.graphWarningBand span{display:inline-flex;align-items:center;min-height:18px;padding:1px 6px;border-radius:6px;border:1px solid rgba(245,158,11,.5);background:rgba(245,158,11,.12);color:var(--vscode-editorWarning-foreground,#f59e0b);font-size:10px;font-weight:650;}
.graphRiskBand{display:flex;flex-wrap:wrap;gap:4px;margin:0;padding:0 8px 8px;max-height:92px;overflow:auto;}
.graphRiskBand span{display:inline-flex;align-items:center;min-height:18px;padding:1px 6px;border-radius:6px;border:1px solid rgba(239,68,68,.5);background:rgba(239,68,68,.12);color:var(--vscode-errorForeground,#ef4444);font-size:10px;font-weight:650;}
.graphScroller{position:relative;flex:1 1 auto;min-height:0;overflow:hidden;background:var(--vscode-editor-background);cursor:grab;user-select:none;}
.graphScroller.isPanning{cursor:grabbing;}
.graphCanvas{position:relative;min-width:100%;min-height:100%;overflow:hidden;background-color:var(--vscode-editor-background);background-image:linear-gradient(rgba(128,128,128,.1) 1px, transparent 1px),linear-gradient(90deg, rgba(128,128,128,.1) 1px, transparent 1px);background-size:48px 48px;}
.graphContent{position:absolute;left:0;top:0;transform:translate(var(--graph-pan-x,0px),var(--graph-pan-y,0px)) scale(var(--graph-zoom,1));transform-origin:0 0;}
.graphZoomSelection{position:absolute;z-index:6;border:1px solid var(--vscode-focusBorder,#3b82f6);background:rgba(59,130,246,.16);box-shadow:0 0 0 1px rgba(59,130,246,.18) inset;pointer-events:none;}
.dependencyOverlay{position:absolute;inset:0;z-index:1;width:100%;height:100%;pointer-events:none;overflow:visible;}
.dependencyPath{fill:none;stroke:rgba(148,163,184,.8);stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;}
.dependencyPath.boundaryDependencyPath{stroke:var(--vscode-textLink-foreground,#3b82f6);stroke-width:1.8;}
.dependencyPath.criticalDependencyPath{stroke:var(--vscode-charts-pink,#ec4899);stroke-width:2;}
.dependencyPath.cycleDependencyPath{stroke:var(--vscode-charts-purple,#a855f7);stroke-width:2;stroke-dasharray:4 3;}
.graphParentPath{fill:none;stroke:var(--vscode-textLink-foreground,#3b82f6);stroke-width:1.4;stroke-dasharray:6 5;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;}
.dependencyArrowHead{fill:rgba(148,163,184,.88);}
.boundaryDependencyArrowHead{fill:var(--vscode-textLink-foreground,#3b82f6);}
.criticalDependencyArrowHead{fill:var(--vscode-charts-pink,#ec4899);}
.cycleDependencyArrowHead{fill:var(--vscode-charts-purple,#a855f7);}
.graphLevelGuide{position:absolute;top:0;bottom:18px;left:var(--graph-guide-x);z-index:0;border-left:1px dashed rgba(128,128,128,.28);}
.graphLevelLabel{position:absolute;top:10px;left:8px;display:grid;gap:1px;min-width:82px;color:var(--vscode-descriptionForeground);letter-spacing:0;}
.graphLevelLabel strong{font-size:11px;font-weight:800;line-height:1.1;color:var(--vscode-foreground);}
.graphLevelLabel small{font-size:10px;font-weight:650;line-height:1.15;color:var(--vscode-descriptionForeground);}
.graphRoutes{display:grid;gap:5px;margin:6px 0 10px}.graphRoutes div{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px}.graphRoutes button{overflow-wrap:anywhere;}
.graphNodes{position:absolute;inset:0;z-index:2;}
.graphNode{box-sizing:border-box;position:absolute;left:var(--graph-x);top:var(--graph-y);width:var(--graph-node-width,280px);border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));padding:8px;box-shadow:0 1px 3px rgba(0,0,0,.12);}
.graphNode.runningGraphNode{outline:2px solid var(--vscode-textLink-foreground,#3b82f6);outline-offset:2px;}
.graphNode.nextReadyGraphNode{outline:2px solid var(--vscode-testing-iconPassed,#22c55e);outline-offset:2px;}
@keyframes graphRunningPulse{0%,100%{opacity:.32;}50%{opacity:1;}}
.graphRunningDot{display:inline-block;flex:0 0 8px;width:8px;height:8px;border-radius:999px;background:currentColor;box-shadow:0 0 0 2px color-mix(in srgb,currentColor 18%,transparent);animation:graphRunningPulse 1.8s ease-in-out infinite;}
.graphWorkBadge{display:inline-flex;align-items:center;gap:5px;min-height:17px;padding:1px 6px;border-radius:999px;font-size:10px;font-weight:800;white-space:nowrap;}
.graphWorkBadge.running{border:1px solid rgba(59,130,246,.62);background:rgba(59,130,246,.14);color:var(--vscode-textLink-foreground,#3b82f6);}
.graphWorkBadge.nextReady{border:1px solid rgba(34,197,94,.62);background:rgba(34,197,94,.14);color:var(--vscode-testing-iconPassed,#22c55e);}
.graphBoundaryNode{box-sizing:border-box;position:absolute;left:var(--graph-x);top:var(--graph-y);display:grid;grid-template-columns:32px 1fr;grid-template-rows:auto auto;column-gap:9px;align-items:center;width:var(--graph-node-width,280px);min-height:62px;padding:9px 12px;border:1px solid var(--vscode-focusBorder,var(--vscode-textLink-foreground,#3b82f6));border-radius:999px;background:color-mix(in srgb,var(--vscode-textLink-foreground,#3b82f6) 12%,var(--vscode-editor-background));box-shadow:0 2px 8px rgba(0,0,0,.15);}
.graphBoundaryIcon{grid-row:1 / 3;display:grid;place-items:center;width:30px;height:30px;border-radius:999px;background:var(--vscode-textLink-foreground,#3b82f6);color:var(--vscode-button-foreground,#fff);font-size:13px;font-weight:800;}
.graphBoundaryNode strong{font-size:13px;line-height:1.2;}
.graphBoundaryNode small{color:var(--vscode-descriptionForeground);font-size:10px;font-weight:650;line-height:1.2;}
.graphNode.criticalGraphNode{border-color:rgba(236,72,153,.62);box-shadow:inset 3px 0 0 var(--vscode-charts-pink,#ec4899), 0 1px 3px rgba(0,0,0,.12);}
.graphNode.cycleGraphNode{border-color:rgba(168,85,247,.68);box-shadow:inset 3px 0 0 var(--vscode-charts-purple,#a855f7), 0 1px 3px rgba(0,0,0,.12);}
.graphNode.dependencyWarningGraphNode{border-color:rgba(245,158,11,.58);box-shadow:inset 3px 0 0 var(--vscode-editorWarning-foreground,#f59e0b), 0 1px 3px rgba(0,0,0,.12);}
.graphNode.mergeRiskGraphNode{border-color:rgba(239,68,68,.58);box-shadow:inset 3px 0 0 var(--vscode-errorForeground,#ef4444), 0 1px 3px rgba(0,0,0,.12);}
.graphNodeTop{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:5px;}
.criticalBadge{display:inline-flex;align-items:center;min-height:17px;padding:1px 6px;border-radius:999px;border:1px solid rgba(236,72,153,.55);background:rgba(236,72,153,.14);color:var(--vscode-charts-pink,#ec4899);font-size:10px;font-weight:750;white-space:nowrap;}
.criticalBadge[hidden]{display:none;}
.cycleBadge{display:inline-flex;align-items:center;min-height:17px;padding:1px 6px;border-radius:999px;border:1px solid rgba(168,85,247,.58);background:rgba(168,85,247,.14);color:var(--vscode-charts-purple,#a855f7);font-size:10px;font-weight:750;white-space:nowrap;}
.cycleBadge[hidden]{display:none;}
.graphNodeTitle{font-size:12px;font-weight:700;line-height:1.3;margin:2px 0 7px;overflow-wrap:anywhere;}
.graphNodeBadges{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}
.graphWarning{margin-top:7px;padding:5px 6px;border-radius:6px;border:1px solid rgba(245,158,11,.5);background:rgba(245,158,11,.12);color:var(--vscode-editorWarning-foreground,#f59e0b);font-size:10px;font-weight:650;line-height:1.35;}
.graphMergeRisk{border-color:rgba(239,68,68,.5);background:rgba(239,68,68,.12);color:var(--vscode-errorForeground,#ef4444);}
.graphRelations{display:grid;gap:3px;margin-top:7px;padding-top:7px;border-top:1px solid var(--vscode-panel-border);}
.graphRelation{display:grid;grid-template-columns:54px minmax(0,1fr);gap:5px;font-size:10px;color:var(--vscode-descriptionForeground);line-height:1.35;}
.graphRelation span{font-weight:700;color:var(--vscode-foreground);}
.graphRelationValue{font:inherit;font-weight:400;overflow-wrap:anywhere;}
.graphRelation.hasHiddenRelation .graphRelationValue{color:var(--vscode-editorWarning-foreground,#f59e0b);}
.graphRelation.hasMissingRelation .graphRelationValue{color:var(--vscode-errorForeground,#ef4444);font-weight:650;}
.graphParentRelation{border-left:2px dashed var(--vscode-textLink-foreground,#3b82f6);padding-left:5px;}
.graphNodeActions{position:relative;z-index:3;display:flex;align-items:flex-start;justify-content:flex-end;gap:6px;flex-wrap:wrap;margin-top:8px;}
.graphDetailsBead{height:24px;padding:0 8px;background:transparent;color:var(--vscode-foreground);border-color:var(--vscode-panel-border);}
.assignStartBead,.mergeParallelPrs{height:24px;padding:0 8px;font-weight:650;}
.mergeParallelPrs{border-color:rgba(249,115,22,.55);background:rgba(249,115,22,.16);color:var(--vscode-charts-orange,#f97316);}
.assignStartBead:disabled,.assignStartBead[aria-disabled="true"],.mergeParallelPrs:disabled{opacity:.45;cursor:default;}
.startAiAction{display:grid;justify-items:end;gap:3px;min-width:0;max-width:190px;}
.startAiReason{color:var(--vscode-descriptionForeground);font-size:10px;line-height:1.3;text-align:right;overflow-wrap:anywhere;}
.agentWorkCardActions .startAiAction{flex:1 1 150px;max-width:100%;}
.graphNodeActions .startAiAction{flex:1 1 145px;}
.planDraftHeader{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:10px;padding:12px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));}
.planDraftHeader p{margin:4px 0 0;color:var(--vscode-descriptionForeground);}
.planDraftHeader label{display:grid;gap:4px;min-width:min(320px,45%);font-size:11px;font-weight:700;}
.planDraftHeader select{min-width:0;height:28px;background:var(--vscode-dropdown-background);color:var(--vscode-dropdown-foreground);border:1px solid var(--vscode-dropdown-border,var(--vscode-panel-border));border-radius:6px;padding:0 7px;}
.planFlow{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:0 0 10px;padding:0;list-style:none;}
.planFlow li{display:flex;align-items:center;gap:7px;min-width:0;padding:8px;border:1px solid var(--vscode-panel-border);border-radius:7px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));}
.planFlow strong{display:grid;place-items:center;flex:0 0 22px;width:22px;height:22px;border-radius:999px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);font-size:11px;}
.planFlow span{font-size:11px;font-weight:700;}
.planGoalComposer{display:grid;gap:7px;padding:12px;border:1px solid var(--vscode-focusBorder,var(--vscode-panel-border));border-radius:8px;background:var(--vscode-editor-background);}
.planGoalComposer>label{font-size:14px;font-weight:750;}
.planGoalComposer textarea{box-sizing:border-box;width:100%;min-height:100px;resize:vertical;padding:10px;border:1px solid var(--vscode-input-border,var(--vscode-panel-border));border-radius:6px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);font-family:var(--vscode-font-family);line-height:1.45;}
.planGoalActions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
.planGoalActions button{font-weight:750;}
#planGenerationStatus{min-width:180px;flex:1;color:var(--vscode-descriptionForeground);font-size:11px;}
#planGenerationStatus[data-status="error"]{color:var(--vscode-errorForeground);}
#planGenerationStatus[data-status="success"]{color:var(--vscode-testing-iconPassed,#3fb950);}
.planDependencyFlow{display:grid;grid-template-columns:150px minmax(0,1fr);gap:8px;padding:7px 9px;border:1px solid var(--vscode-panel-border);border-radius:7px;background:rgba(128,128,128,.06);}
.planDependencyFlow span{overflow-wrap:anywhere;color:var(--vscode-descriptionForeground);}
.planExecutionWarnings{padding:8px 10px;border:1px solid rgba(245,158,11,.58);border-radius:7px;background:rgba(245,158,11,.12);color:var(--vscode-editorWarning-foreground,#f59e0b);}
.planExecutionWarnings ul{margin:6px 0 0;padding-left:20px;}
.planExecutionWarnings li{margin:3px 0;}
.planPrivacyHint{margin:0;color:var(--vscode-descriptionForeground);font-size:11px;}
.planAdvanced{margin-top:10px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-editor-background);}
.planAdvanced>summary{cursor:pointer;padding:9px 12px;font-weight:700;}
.planAdvanced .planDraftEditor{border:0;border-top:1px solid var(--vscode-panel-border);border-radius:0;}
.planDraftEditor{display:grid;gap:6px;padding:12px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-editor-background);}
.planDraftEditor>label{font-weight:700;}
.planDraftEditor textarea{box-sizing:border-box;width:100%;min-height:220px;resize:vertical;padding:10px;border:1px solid var(--vscode-input-border,var(--vscode-panel-border));border-radius:6px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);font-family:var(--vscode-editor-font-family);line-height:1.45;}
.planDraftEditorActions,.planPreviewActions{display:flex;justify-content:flex-end;gap:8px;}
#planDraftPreview{margin-top:10px;}
.planPreviewResult{display:grid;gap:10px;}
.planValidation,.planCapability{display:grid;gap:3px;padding:9px 10px;border:1px solid var(--vscode-panel-border);border-radius:7px;}
.planValidationValid,.planCapability.supported{border-color:rgba(34,197,94,.48);background:rgba(34,197,94,.1);}
.planValidationInvalid,.planCapability.disabled{border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.1);}
.planValidation ul{margin:5px 0 0;padding-left:20px;}
.planDraftSummary{padding:12px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-editor-background);}
.planDraftSummary h2{margin:0 0 8px;font-size:16px;}
.planDraftStats{display:flex;gap:7px;flex-wrap:wrap;margin-bottom:10px;}
.planDraftStats span{padding:2px 7px;border:1px solid var(--vscode-panel-border);border-radius:999px;font-size:11px;}
.planPathSummary,.planParallelSummary,.planProviderTransitionSummary,.planDependencyFlow{display:grid;grid-template-columns:190px minmax(0,1fr);gap:8px;margin:5px 0;}
.planDraftGraph{display:flex;align-items:stretch;gap:12px;overflow-x:auto;margin:12px 0;padding:10px;border:1px solid var(--vscode-panel-border);border-radius:7px;}
.planDraftLevel{display:grid;align-content:start;gap:6px;min-width:180px;}
.planDraftLevelLabel{font-size:10px;font-weight:750;color:var(--vscode-descriptionForeground);text-transform:uppercase;}
.planDraftNode{display:grid;gap:3px;padding:7px;border:1px solid var(--vscode-panel-border);border-radius:6px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));}
.planDraftNode.critical{border-color:rgba(236,72,153,.62);box-shadow:inset 3px 0 0 var(--vscode-charts-pink,#ec4899);}
.planDraftNode span{font-size:11px;color:var(--vscode-descriptionForeground);}
.planDraftTasks{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:8px;}
.planDraftTask{padding:9px;border:1px solid var(--vscode-panel-border);border-radius:7px;background:var(--vscode-sideBar-background,var(--vscode-editor-background));font-size:11px;line-height:1.45;}
.planDraftTaskHeader{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:6px;}
.planDraftTask ul{margin:3px 0 6px;padding-left:18px;}
.planMutationPreview{padding:10px;border:1px solid var(--vscode-panel-border);border-radius:8px;background:var(--vscode-editor-background);}
.planMutationPreview summary{cursor:pointer;font-weight:700;}
.planMutationPreview ol{display:grid;gap:7px;margin:8px 0 0;padding-left:22px;}
.planMutationPreview li span{display:inline-block;min-width:95px;font-size:10px;font-weight:750;text-transform:uppercase;color:var(--vscode-descriptionForeground);}
.planMutationPreview li.localTaskMutation span{display:block;font-size:12px;font-weight:400;text-transform:none;overflow-wrap:anywhere;}
.planMutationPreview code{display:block;margin-top:2px;overflow-wrap:anywhere;white-space:pre-wrap;}
@media (prefers-reduced-motion:reduce){
  .graphRunningDot{animation:none;opacity:1;}
}
@media (max-width:560px){
  .toolbar{grid-template-columns:1fr;gap:6px;}
  .toolbarActions{justify-content:stretch;}
  .toolbarActions .actionBtn{flex:1 1 0;min-width:0;}
  .workspaceHeader{align-items:flex-start;flex-direction:column;gap:4px;}
  .workspaceHeaderRight{justify-content:flex-start;}
  .workspaceSummary{justify-content:flex-start;}
  .hierarchyOverlay{display:none;}
  table,tbody{display:block;}
  thead{display:none;}
  .beadRow{display:grid;grid-template-columns:48px 56px minmax(0,1fr) 44px 74px;grid-template-areas:"type parallel title title title" "type parallel status priority updated";gap:4px 6px;padding:7px 6px;border-bottom:1px solid var(--vscode-panel-border);}
  .beadRow td{display:flex;align-items:center;min-width:0;border-bottom:none;padding:0;}
  .beadRow td:first-child{grid-area:type;align-items:flex-start;padding-top:2px;}
  .beadRow td:nth-child(2){grid-area:parallel;align-items:flex-start;padding-top:2px;}
  .beadRow td:nth-child(3){grid-area:title;}
  .beadRow td:nth-child(4){grid-area:status;}
  .beadRow td:nth-child(5){grid-area:priority;}
  .beadRow td:nth-child(6){grid-area:updated;justify-content:flex-end;}
  .titleCell{width:100%;padding-left:calc(var(--tree-width, 0px) * .65);}
  .beadTitle{white-space:normal;overflow:hidden;}
  .executionBadge{max-width:132px;}
  .statusCell{gap:4px;}
  .updatedCell{text-align:right;}
  .inlineDetailsRow{display:block;}
  .inlineDetailsRow td{display:block;padding:0 6px 8px;}
  .detailsGrid{grid-template-columns:82px minmax(0,1fr);}
  .agentWorkQueueHeader{display:grid;}
  .agentWorkOverview{justify-content:flex-start;}
  .agentWorkLanes{grid-template-columns:1fr;}
  .agentWorkLaneCards{max-height:none;}
  .parallelBatchHeader{display:grid;}
  .parallelBatchSummary{justify-content:flex-start;}
  .parallelBatchItem{grid-template-columns:1fr auto;}
  .parallelBatchMessage{grid-column:1/-1;}
  .graphPane{height:clamp(320px,calc(100vh - 118px),820px);padding:8px;}
  .graphHeader{position:relative;flex:0 0 auto;padding:8px;margin:-8px -8px 0;}
  .graphHeaderActions{justify-content:flex-start;}
  .graphIssueStack{position:relative;flex:0 0 auto;top:auto;right:auto;bottom:auto;left:auto;width:auto;max-height:28%;margin-top:8px;padding:0;}
  .graphDetailsHost{inset:auto 0 0;width:auto;height:min(62%,520px);}
  .graphDetailsHost .graphSelectedDetails{max-height:100%;border-right:0;border-bottom:0;border-left:0;border-radius:10px 10px 0 0;box-shadow:0 -8px 24px rgba(0,0,0,.28);}
  .graphMapFrame{margin:8px 0 0;}
  .graphMapHeader{grid-template-columns:1fr;align-items:start;}
  .graphMiniMap{width:100%;height:68px;}
  .graphLegend{justify-content:flex-start;}
  .graphCanvas{min-height:100%;}
  .planDraftHeader{display:grid;}
  .planDraftHeader label{min-width:0;}
  .planFlow{grid-template-columns:repeat(2,minmax(0,1fr));}
  .planGoalActions{align-items:stretch;}
  .planPathSummary,.planParallelSummary,.planModelTransitionSummary,.planProviderTransitionSummary,.planDependencyFlow{grid-template-columns:1fr;gap:2px;}
  .planDraftEditor textarea{min-height:180px;}
}
code{font-family:var(--vscode-editor-font-family);}
</style>
</head>
<body data-has-beads-workspaces="${hasBeadsWorkspaces ? "1" : "0"}" data-bd-available="${result.bdExecutableStatus.available ? "1" : "0"}" data-sync-available="${syncAvailable ? "1" : "0"}" data-sync-unavailable-reason="${escapeHtml(syncUnavailableReason)}" data-has-sync-warnings="${result.warnings.length > 0 ? "1" : "0"}" data-view-mode="loading">
<div class="toolbar">
  <div class="toolbarMain">
    <div class="viewToggle" role="group" aria-label="Task view mode">
      <button id="tableView" type="button">Table</button>
      <button id="graphView" type="button">Graph</button>
      <button id="controlView" type="button">Manage</button>
      <button id="planView" type="button">Plan</button>
    </div>
    <select id="preset" class="preset" aria-label="Task status filter preset">
      <option value="default" selected>Default (Active + Unknown)</option>
      <option value="open">Open</option>
      <option value="wip">WIP</option>
      <option value="blocked">Blocked</option>
      <option value="closed">Closed</option>
      <option value="all">All</option>
    </select>
    <div id="chips" class="chips"></div>
    <div class="menu">
      <button id="addFilter" type="button" aria-expanded="false" aria-controls="filterMenu" aria-haspopup="menu">+ Filter</button>
      <div id="filterMenu" class="menuPopup" role="menu" aria-label="Add status filter"></div>
    </div>
    <button id="clearFilters" type="button">Clear</button>
  </div>
  <div class="toolbarActions">
    <button id="syncBeads" class="actionBtn" type="button" title="${escapeHtml(syncAvailable ? "Sync Beads" : syncUnavailableReason)}" aria-label="${escapeHtml(syncAvailable ? "Sync Beads" : `Sync unavailable: ${syncUnavailableReason}`)}"${syncAvailable ? "" : " disabled"}>
      <span class="toolbarActionLabel">Sync Beads</span>
    </button>
    <button id="openGitGraph" class="actionBtn" type="button" title="Git Graph" aria-label="Git Graph">
      <svg class="toolbarIcon switchIcon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M7 7.5v9M8 8h3.5l3.2 3.2M8 16h3.5l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="7" cy="7.5" r="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/>
        <circle cx="7" cy="16.5" r="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/>
        <circle cx="18" cy="12" r="2.1" fill="none" stroke="currentColor" stroke-width="1.8"/>
      </svg>
      <span class="toolbarActionLabel">Git</span>
    </button>
    <button id="refresh" class="actionBtn" type="button" title="Refresh" aria-label="Refresh">
      <svg class="toolbarIcon refreshIcon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M12 5a7 7 0 1 0 6.65 9.5a1 1 0 1 0-1.9-.63A5 5 0 1 1 12 7h1.59l-1.3 1.29a1 1 0 1 0 1.42 1.42l3-3a1 1 0 0 0 0-1.42l-3-3a1 1 0 1 0-1.42 1.42L13.59 5H12Z"/>
      </svg>
      <span class="toolbarActionLabel">Refresh</span>
    </button>
  </div>
</div>
<div class="toolbarStatsRow"><div id="filterEmptyState" class="filterEmptyState" role="status" hidden><span>No tasks match the current status filters.</span><button id="resetEmptyFilters" type="button">Reset filters</button></div><div class="stats" id="stats" role="status" aria-live="polite"></div></div>
<div id="rowContextMenu" class="contextMenu" role="menu"><button id="createBeadAction" type="button" role="menuitem">Create task</button><button id="editLocalTaskAction" type="button" role="menuitem" hidden>Edit task</button><button id="closeBeadAction" type="button" role="menuitem">Close</button></div>
<section id="parallelBatchResult" class="parallelBatchResult" aria-label="Latest AI task batch" aria-live="polite" hidden></section>
<div id="agentExecutionState" data-snapshot="${encodeJsonData(result.executionSnapshot ?? null)}" hidden></div>
<div id="beadsWorkspaceViews">${bodyHtml}</div>
${planDraftHtml}
<div id="beadsWarnings">${warningHtml}</div>
<div id="beadsErrors" hidden>${errorHtml}</div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
