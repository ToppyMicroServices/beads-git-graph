# User guide

[Back to README](../README.md)

Detailed setup, execution behavior, and data boundaries for Beads Git Graph.

## Local tasks and existing Beads workspaces

Open a folder and select **Tasks** in the Beads Git Graph Activity Bar entry. Folders without
`.beads` use the built-in local task store. You can create and edit tasks, change their status, and
add or remove dependencies from the task details. **Graph**, **Table**, **Manage**, and **Plan**
use the same tasks. Basic task management needs no CLI installation, account, or Git repository.

The extension saves local tasks in `.taskgraph/tasks.json` on the first write. Opening a folder
or viewing an empty store creates no task file. This plain-text file can be versioned with the
project; review it before committing. An open non-epic task is ready when all its transitive blocking
dependencies are closed. Missing dependencies or cycles keep it blocked. AI actions still require
a configured provider, a trusted workspace, and explicit
approval. Copilot worktree sessions also require Git.

Local writes are serialized with a file lock, including writes from other extension windows.
If the lock remains busy, the write stops with an error; the extension does not remove another
writer's lock automatically.
Malformed existing task data is reported and preserved rather than replaced with an empty store.
Single and parallel AI starts also claim each task under a unique execution owner in the shared
store before generating a response or creating a worktree. In a Beads database this requires
a CLI supporting atomic `bd update --if-assignee … --if-status …` guards.

If `.beads` already exists, the extension continues to use Beads and its readiness rules. Beads
mutations require a compatible `bd` CLI. If `bd` is missing or its schema is unsupported, the
extension shows that problem and does not silently switch to a local task store. Configure
`beads-git-graph.bdPath` in machine settings if the executable is not on `PATH`. Existing Beads
tasks are not migrated or copied automatically.

### Recover an interrupted run

An interrupted start normally releases its own active claim. After a host crash or failed rollback,
verify that the run stopped, inspect the output file and saved response, and check the task owner.
For a built-in task, choose **Edit task → Recover abandoned execution claim**. An in-progress task
reopens. A deliberately blocked or closed task keeps that status. On a previously assigned open
task, **Clear existing assignment** releases the recorded owner.

For a Beads task, inspect the owner and status with `bd show <id>`. To reopen an abandoned
in-progress task, substitute that exact owner in
`bd update <id> --if-assignee <recorded-owner> --if-status in_progress --assignee "" --status open`.

Workspace edits require human review and check the target snapshot and unsaved buffers in windows
sharing VS Code extension storage. Cross-window checks store hashes of dirty paths. Loose files
are tracked by their lexical path, and buffer contents stay in the editor.

## Reading task readiness

Both the table and the graph explain whether an open task can start. A dashed parent line groups work. Only prerequisite links set execution order. **Blocked by** names unfinished prerequisites, while **Missing** names references absent from the loaded workspace. Closing a parent does not satisfy an unrelated prerequisite.

**Unknown** means the store could not confirm readiness. **Check readiness** flags a conflict between the store and the loaded dependencies. Refresh the workspace and review the links before starting work. A warning about an unlinked sibling is advisory. Use the `independent` label when it really has no prerequisites.

## Git history

Run **Beads Git Graph: View Git Graph (git log)** from the Command Palette to inspect branches,
tags, merges, uncommitted changes, commit details, and file diffs.

A manual Git Graph refresh fetches all configured remotes by default. The toolbar shows the last
successful fetch time. Labels such as `origin/main` are local remote-tracking refs, not a live view
of the remote server.

## Manage Agent Work

Open **Manage** in the Tasks view to see the Agent Work Queue. It derives each lane from task status and recorded worktree, PR, check, and sync-risk metadata:

- **Needs attention**: explicitly blocked work, known failing checks, dangerous sync risk, or an unrecognized status
- **Review**: a pull request is recorded and no supported failure signal is present
- **Recorded in progress**: the task is recorded as in progress
- **Queue**: open work, with readiness confirmed by the active task store distinguished from readiness not yet confirmed
- **Done**: the task is recorded as closed

**Execution plan** shows loaded parent-to-leaf tasks, their recorded dependencies, and requested
owner/provider/model. A parent link does not imply a dependency. Unassigned work stays unassigned;
this view does not allocate workers or start a plan automatically.

**Recent execution** shows stages observed by this Extension Host: queued, preparing, generating,
model checking, human review, applying, and the final observed result. Updates change the relevant
rows without reloading the view. The list keeps up to 100 recent runs across workspaces for the
current host session and clears on restart. It does not poll providers or add model requests.
Copilot handoff is marked **Session opened · not monitored**; copied prompts are not started work.
An applied edit still needs external acceptance. Failures show a short phase label; inspect the
VS Code notification for details.

“Recorded in progress” in the lanes remains task status, not a live worker heartbeat. External
agents, including the separate Agent Plugin, are not monitored by this panel. The plugin reports
host-observed events in chat; supported Beads metadata appears here as recorded state on refresh.
In Manage, **Start AI** is enabled only when
the active task store confirms readiness and can be updated safely. A disabled action shows the exact
reason beside it. Provider and model selection happens after **Start AI** is selected; a recorded
provider label does not by itself enable or disable the action.

## Plan Agent Work

Open **Plan** in the Tasks view and follow the explicit four-step flow:

1. Describe the project goal and select **Generate task plan with AI**.
2. Choose an Ollama, Hugging Face, OpenAI, or Anthropic direct-response provider and model, review
   the one-request confirmation, and approve it.
3. Review and edit the returned Plan Draft. The local preview shows tasks, dependencies, acceptance
   criteria, SSOT/provider/model hints, Critical Path, parallel groups, requested provider/model
   transitions, validation errors, and the exact ordered task mutations.
4. Select **Import Plan** only after the draft is correct, then move to **Manage** to run work that
   the active task store currently reports as ready.

AI generation creates an editable draft only. It does not import tasks, update the task store, execute the
response, or start an agent. The planning request contains the goal, workspace display name,
available relative SSOT references, and configured provider/model choices; it does not include file
contents, an absolute workspace path, or credentials. The raw provider response is retained as a
local, plain-text, untrusted artifact for review. Do not put credentials or other secrets in the
goal or draft. GitHub Copilot is not used for draft generation because its integration opens a
coding session rather than returning a synchronous text response.

You can also open **Advanced: view or edit Plan Draft JSON** to paste a version 1 draft, load the
example, or edit the generated JSON directly. Preview remains local and read-only. When
dependency-linked tasks declare different providers or models, it shows the planned requested
provider/model transitions between them.

**Import Plan** uses the active task store. Built-in local tasks need no CLI. For an existing Beads
workspace, the installed `bd` executable must demonstrate the required create, update, and dependency
commands. The Extension Host parses and validates the draft again, repeats the capability check,
shows the mutation list, and asks for explicit approval before executing it. Discarding the draft
performs no task write.

A Beads executable error, unsupported command, or schema mismatch keeps import disabled and shows
the observed reason. The extension does not initialize, bootstrap, or migrate a Beads database. If an
approved import fails partway through, it stops, reports created IDs plus failed and unexecuted
operations, and does not claim rollback.

## Multi-Agent Hints

The Tasks view surfaces optional execution hints from task fields, metadata, or labels:

- `parallelizable: true` or label `parallel-ok`
- `dispatch_policy: "automatic" | "preferred" | "pinned"` or label `dispatch:<policy>`
- `provider: "ollama"` or label `provider:ollama`
- `model: "gpt-5-codex"` or label `model:gpt-5-codex`
- `ssot: "AGENTS.md, docs/decision.md"` or label `ssot:AGENTS.md`
- `worktree: "../repo-agent-a"` or label `worktree:../repo-agent-a`
- `branch: "agent/task-a"` or label `branch:agent/task-a`
- `pr: 123`, `check_status: "success"`, or labels such as `pr:#123`, `checks:success`
- `sync_risk: "stale"` or label `sync-risk:stale`
- `output_path: "outputs/task-a.md"` (a relative `artifact` value is also accepted before the first run)

Dispatch is **automatic** by default, so tasks do not require an agent assignment. An explicit agent,
provider, or model is treated as a preferred target unless `dispatch_policy` says otherwise.
`preferred` records a target that may be selected when available; `pinned` records a required target.
The Manage view keeps these requested targets separate from provider/model execution observed by the
current Extension Host session. These hints describe and visualize dispatch intent; they do not
silently select a provider or bypass the explicit **Start AI** provider/model prompt.

When you use **Start AI**, the extension asks for a provider and a provider-scoped model before
changing anything. Direct-provider editing requires observable acceptance criteria and exactly one
safe relative `output_path` (or a relative `artifact` value) on the task.

| Provider               | Result                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| GitHub Copilot         | Creates or reuses an isolated worktree and opens a coding-agent session                        |
| Ollama                 | Locally reads/edits one declared artifact and can consume completed upstream artifact contents |
| Hugging Face Inference | Creates one declared new artifact from task metadata; existing workspace files are never sent  |
| OpenAI API             | Creates one declared new artifact with `store: false`; existing workspace files are never sent |
| Anthropic API (Claude) | Creates one declared new artifact from task metadata; existing workspace files are never sent  |

A direct-provider run uses a bounded generate-and-verify loop. Empty output and common refusal or
access-disclaimer responses are rejected before verification. A separate verifier request to the
selected provider/model checks the candidate against the task acceptance criteria and must return
structured evidence; one corrected generation is allowed. The exact normalized candidate is then
opened for human review. It is written only after **Apply Reviewed Edit** is selected. The task
remains `in_progress`, with `provider_status=edit_applied`, `content_check_status=model_passed`,
`acceptance_status=pending_external_validation`, and `review_status=human_approved`; applying the
edit is not the same as closing the task or completing external validation.

The edit host never executes model-generated shell commands. It can replace only the declared
relative target. Workspace escape, symlinks, `.git`, `.beads`, `.taskgraph`, `.vscode`, `.codex`, `.agents`,
`.github`, environment files, any `AGENTS.md`, output above 256 KiB, and copied or near-copied
upstream artifacts are rejected. A local audit artifact shows the exact proposed file content while
keeping raw provider output and verification provenance separate.

Ollama requests stay on the configured loopback endpoint. They may include the current target file
and completed upstream artifacts so a dependent local agent can perform a real handoff. Cloud
providers receive task fields and their own generated candidate during verification, but no existing
workspace file content. They cannot replace an existing file or run a dependency-linked task. Use
local Ollama or a Copilot worktree for those cases.

Canceling a picker or the initial run confirmation performs no provider call, task write, or
workspace mutation. Rejecting the later per-task review preserves the audit artifact but applies no
file and performs no task write. The initial confirmation shows declared edit targets, maximum
request count, concurrency, and the local versus cloud data boundary. One task can make at most two
generation and two verification calls, so cloud providers may charge for up to four calls per task.

Before contacting a provider, the extension checks task-store capabilities without writing and
reloads the current task, dependencies, acceptance criteria, and declared target. For Beads, this
uses `bd show`; local tasks are read from `.taskgraph/tasks.json`. Readiness and dependencies are
rechecked after generation and before the serialized workspace/task-store mutation. Existing
targets are compared with the content read before generation, again immediately
before applying the candidate. New targets use exclusive creation. A detected file change or unsaved
target document in the current VS Code window stops the edit and opens the saved candidate for
review. Generate a new candidate after resolving the conflict.

If the task update fails, rollback checks that the applied content is still unchanged and that the
current window has no unsaved target changes. If that check fails, the newer work is left in place
and the audit artifact is opened for manual recovery. These checks do not provide an atomic
cross-process claim: another window can start the same task, unsaved changes in another window are
not visible, and an external writer can race the final check and replacement. Avoid concurrent runs
that share a target; use separate worktrees for independent sessions.

Use **Beads Git Graph: Manage AI Provider Credentials** to store or delete Hugging Face, OpenAI, and
Anthropic credentials in VS Code SecretStorage. `HF_TOKEN`, `OPENAI_API_KEY`, and
`ANTHROPIC_API_KEY` are supported as environment fallbacks. API keys are not accepted in workspace
settings. Cloud endpoints are fixed, Ollama is restricted to loopback URLs, and all AI execution and
credential management require a trusted workspace.

Configure provider/model choices and the direct-provider concurrency and audit retention with:

- `beads-git-graph.agentModelOptions` for Copilot
- `beads-git-graph.agentOllamaModelOptions`
- `beads-git-graph.agentHuggingFaceModelOptions`
- `beads-git-graph.agentOpenAIModelOptions`
- `beads-git-graph.agentAnthropicModelOptions`
- `beads-git-graph.agentParallelConcurrency` for concurrent direct-provider tasks (default `4`,
  range `1`–`8`)
- `beads-git-graph.agentArtifactRetentionCount` for the maximum number of plain-text generation and
  verification audit artifacts kept in this workspace's VS Code extension storage (default `50`,
  range `1`–`500`)

Exact model availability remains provider/account-specific, so every picker also accepts a custom
model ID. On an 8 GB Apple Silicon machine, a practical starting point is the nominal 0.5B
`qwen2.5-coder:0.5b` model rather than an 8B model:

```sh
ollama pull qwen2.5-coder:0.5b
```

Then add `qwen2.5-coder:0.5b` to `beads-git-graph.agentOllamaModelOptions`. Small models need narrowly
decomposed tasks with literal, observable acceptance criteria. A refusal, generic answer, malformed
verdict, or failed acceptance check leaves the workspace unchanged and preserves the audit artifact.
The opt-in live smoke test uses the production generation, verification, upstream-handoff, and
file-application core for two dependency-linked artifacts. It does not drive the VS Code review
notification:

```sh
BEADS_AGENT_LIVE_OLLAMA_MODEL=qwen2.5-coder:0.5b pnpm exec vitest run tests/agentWorkspaceEdit.live.test.ts
```

A Hugging Face repository model run by Ollama should be represented as `provider=ollama` plus its
exact `hf.co/...` model name. Hugging Face Inference Providers may route through another inference
provider, so the extension does not infer an unconfirmed backend.

Use task dependencies to plan work across different requested AI models. Task readiness controls
when dependent work becomes eligible. For local Ollama tasks, completed upstream `output_path`
contents become bounded read-only handoff context. The downstream agent still writes only its own
declared target. Copilot keeps the isolated worktree/session path. For local tasks, its prompt points
to the original workspace's `.taskgraph/tasks.json` for read-only current-task and upstream-task
context. It tells the agent not to copy or change that store. Text-response prompts omit that store
path and local workspace/worktree paths. Cloud direct providers do not receive upstream workspace
artifacts.

When multiple ready tasks can run in parallel, **Start Parallel** asks whether to preserve each
task's provider/model handoff or override every selected task. It validates every task before
contacting providers and keeps one batch to at most 20 direct-provider tasks. Generation and
verification waits may overlap. Human review prompts, final readiness checks, file writes, task
updates, and Git/worktree mutations remain serialized per workspace.

The batch result distinguishes **Edit applied**, session started, prompt prepared, failed, skipped,
and cancelled. A failed verifier leaves the workspace unchanged and preserves its candidate audit
artifact. Successful direct tasks are not rerun when another task fails.

These hints are visual metadata. Ready/blocking behavior still comes from task status and dependencies.

## Security and Privacy Boundaries

In VS Code Restricted Mode, the extension keeps Git history, local task viewing, and tracked Beads
JSON/JSONL viewing
available, but it does not start `bd`, contact an AI provider, manage provider credentials, create a
worktree, fetch a remote, or change Git or task state. Trust the workspace before using those actions. The
Extension Host enforces this boundary even if a webview sends a forged action message.

Every `bd` process started by this extension, including executable and capability checks, receives
`DOLT_DISABLE_EVENT_FLUSH=true`. This suppresses Dolt event flushing for those child processes. It
does not change the behavior of `bd` run manually outside the extension, and selected cloud AI
providers have their own network and privacy policies.

AI audit artifacts are unencrypted plain-text files in VS Code's workspace extension storage.
They are never executed as commands; verifier-approved content may be copied only to its declared
workspace target under the restrictions above. The oldest files are removed after the configured retention
count is exceeded, and **Beads Git Graph: Clear Stored AI Response Artifacts** deletes the retained
set after confirmation. Avoid sending or storing credentials, private keys, personal data, or other
secrets in prompts, generated responses, task titles, descriptions, notes, or labels.

Local `.taskgraph/tasks.json` data and Beads data are plain text and can be tracked by Git.
This repository's default Beads setup
tracks selected JSONL/configuration records, so data committed to a public repository becomes
public. Review task data changes before committing. The extension does not initialize, bootstrap, or
migrate a Beads database, and it preserves schema-mismatch failures instead of bypassing them.

## SSOT Usage

The extension reads SSOT/context from `ssot-usage.json`, `.beads/ssot-usage.json`, or `.codex/ssot-usage.json` before falling back to built-in workspace defaults. The manifest can list default refs and richer context records:

```json
{
  "version": 1,
  "default": ["AGENTS.md", "README.md"],
  "contexts": [
    {
      "id": "agent-rules",
      "path": "AGENTS.md",
      "use": "Repository-local instructions and workflow rules."
    }
  ]
}
```

Only existing local paths are added. Existing Beads workspaces can also include `bd:${issueId}`
and `.beads/issues.jsonl`; reference URIs and URLs are kept as-is.

For derived parallel merge tasks, **Merge PRs** checks the registered agent worktrees and branch PR checks before asking GitHub CLI to auto-merge their branch PRs. It blocks if a worktree is not registered, does not contain `origin/main`, has uncommitted changes, has no open PR, or has missing, pending, or failing checks.

You can run the same guard manually:

```bash
pnpm run worktree-sync:guard -- --base origin/main
```

The PR CI also runs the guard against the PR head so stale branches fail before merge.
