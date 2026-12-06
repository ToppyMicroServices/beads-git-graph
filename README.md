# Beads Git Graph

[![MIT License](https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square)](./LICENSE)
[![Version 0.9.4](https://img.shields.io/badge/version-0.9.4-0366d6?style=flat-square)](./CHANGELOG.md)

See which task you can start next and what is waiting on it. Create tasks in a VS Code folder,
connect their dependencies, and follow the work from its first step to review. You can manage
the whole project locally. Git history, existing Beads databases, and AI providers are optional.

## Try a two-task project

Install **Beads Git Graph** in VS Code 1.120 or later.
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=ToppyMicroServices.beads-git-graph) ·
[Open VSX](https://open-vsx.org/extension/ToppyMicroServices/beads-git-graph)

1. Open an empty folder you trust. Select **Beads Git Graph** in the Activity Bar and open
   **Tasks**, or run **Beads Git Graph: Focus Tasks View** from the Command Palette.
2. Choose **+ Create task**, enter **Draft the release notes**, and press Enter. Create a second
   task named **Review the release notes**.
3. In **Graph**, open **Details** on the review task. Choose **Edit task → Dependencies**, select
   **Draft the release notes** under **Tasks that must finish first**, and confirm.
4. The arrow runs from the draft task to the review task. **Draft the release notes** shows
   **Next · Ready**. In the review task's **Details**, choose **Draft the release notes** under
   **Prerequisites** to open the draft task.
5. Choose **Edit task → Status → Closed**. **Review the release notes** now shows **Next · Ready**.
   To see the completed draft again, include **Closed** in the status filters.

The first write saves these tasks in `.taskgraph/tasks.json` in your folder. This walkthrough
needs no account, Git repository, task CLI, or AI provider.

![Dependency graph with sample tasks marked Now and Next](./docs/assets/graph-overview.png)

## Follow the work

- **Graph** shows blocking relationships. In **Details**, choose a task under
  **Prerequisites** to go upstream or **Dependents** to go downstream. Tab and Enter work on these buttons. Wheel to zoom, drag
  to pan, or Option/Alt-drag around a group to zoom into it. A refresh keeps the selected task,
  viewport, and keyboard focus when that route still exists.
- **Table** lets you filter and sort tasks, then inspect or edit an individual local task.
- **Manage** groups work by recorded state, including work in progress, items in review, and
  completed tasks. **Recent execution** shows the stages observed by the current window.
- **Plan** lets you turn a goal into an editable task plan and inspect its dependencies before
  importing it.

![Manage view with tasks grouped by recorded status](./docs/assets/manage-overview.png)

## Use Git, Beads, or AI when you need them

**Git history.** In a Git repository, run **Beads Git Graph: View Git Graph (git log)** to explore
branches, commits, and file diffs.

**Existing Beads projects.** A folder containing `.beads` uses that database. Install the
compatible `bd` CLI for task actions. If VS Code cannot find it, set `beads-git-graph.bdPath` in
machine settings. The database stays in place. [Task storage and setup](./docs/user-guide.md#local-tasks-and-existing-beads-workspaces)

**Start AI.** Choose **Start AI** on a ready, unassigned task in a trusted workspace and select a
provider and model. For a direct provider, set an **Output file** and **Acceptance criteria** in
the local task first. Ollama can work with the declared local file and completed upstream
artifacts. OpenAI, Anthropic, and Hugging Face can generate a new file from task information.
After the model checks its candidate, you review the edit before it is written. You decide when
the task is complete. GitHub Copilot uses an isolated Git worktree and hands the task to Copilot.
[Provider setup and review](./docs/user-guide.md#multi-agent-hints) ·
[Optional Beads Agent Project Manager plugin](./docs/agent-plugin.md)

## Get help

If a task cannot start, check its prerequisites and current owner in **Details**. When a run stops
mid-edit, inspect the target file and the saved response before releasing its claim.
[Recover an interrupted run](./docs/user-guide.md#recover-an-interrupted-run)

For a bug or a question, include your extension version, VS Code version, OS, storage mode
(built-in or Beads), and steps using sample task names. Report suspected vulnerabilities through
the security policy. [GitHub Issues](https://github.com/ToppyMicroServices/beads-git-graph/issues) ·
[Security policy](./SECURITY.md)

The extension's privacy-first, security-first design includes no telemetry. Task files and saved
AI responses can contain plain text. Review them before sharing or committing them. Cloud
providers apply their own data policies. [Privacy and storage](./docs/user-guide.md#security-and-privacy-boundaries)

The Git history viewer builds on the MIT-licensed history of
[mhutchie/vscode-git-graph](https://github.com/mhutchie/vscode-git-graph) through its last MIT
commit and continues the [neo-git-graph](https://github.com/asispts/neo-git-graph) fork.
ToppyMicroServices maintains Beads Git Graph independently.
[User guide](./docs/user-guide.md) · [Testing](./docs/user-testing-agent-project-manager.md) ·
[Contributing](./CONTRIBUTING.md) · [Changelog](./CHANGELOG.md)
