# SpecFlow

Run the [spec-kit](https://github.com/github/spec-kit) workflow as review-gated stages inside VS Code — one git worktree per requirement, powered by the GitHub Copilot models already available in your editor.

SpecFlow turns a requirement into a reviewed specification, plan, task list, and implementation without leaving VS Code. You stay in control: every requirement gets its own worktree and branch, every stage produces artifacts you can preview inside the extension, and nothing moves to the next stage until you approve it.

> **Status:** 0.2.0 public preview. The Specify → Plan → Tasks flow is the most exercised path; see [Known limitations](#known-limitations) and the [roadmap](docs/ROADMAP.md).

Created by [Saurav Muke](https://github.com/SauravMuke54) · [LinkedIn](https://www.linkedin.com/in/saurav-muke-0613b1182/).

[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=mukesaurav.specflow) · [GitHub repository](https://github.com/SauravMuke54/SpecFlow) · [Issues](https://github.com/SauravMuke54/SpecFlow/issues) · [Releases](https://github.com/SauravMuke54/SpecFlow/releases)

## Screenshots

<p align="center">
  <img src="docs/screenshots/overview.png" width="300" alt="SpecFlow Overview sidebar with feature cards showing status, stage progress, and review actions" />
  <img src="docs/screenshots/init-spec-kit.png" width="300" alt="SpecFlow in a project without Spec Kit initialized, showing the Initialize Spec Kit button" />
</p>

*Overview sidebar with parallel requirements and review actions (dark theme) · a project that has not been initialized yet, with the built-in **Initialize Spec Kit** button (light theme).*

![SpecFlow feature workspace showing the workflow stages, review actions, and run activity log](docs/screenshots/feature-panel.png)

*Each requirement opens in its own panel: stage-by-stage workflow, artifact chips, review actions, live run activity, model selection, and change history.*

![In-extension Markdown preview of a spec.md artifact](docs/screenshots/markdown-preview.png)

**Preview artifact** renders `spec.md`, `plan.md`, `tasks.md`, and checklists inside the feature panel, with clickable links between artifacts.

## Why SpecFlow

- **Review gates between stages.** Specify, Plan, Tasks, Implement, and Converge each stop for review. Approve and continue, request changes, re-run, or cancel — the model never moves on silently.
- **Pick the project from the dashboard.** Click the project name in Overview (or run **SpecFlow: Select Project**) to switch repositories, pick a recent or workspace project, or browse to any git repository on disk — no need to reopen VS Code or change workspace folders. Overview and the Features tree show only the selected repository's requirements.
- **One git worktree per requirement.** Work on several requirements in parallel without switching branches in your main checkout. Worktrees live *outside* the repository (by default in a sibling `<repo>-worktrees/` folder), each with its own branch and fixed spec directory.
- **See what changed.** Every requirement has a change-history button on its Overview card, a **View changes** button in the feature panel, a **View Changes** tree action, and a command-palette entry. Inspect commits since the requirement's base branch, uncommitted files, and a colorized diff; click any commit to view its patch.
- **Delete a requirement and its worktree.** The Overview card trash button (also in the feature panel, Features tree, and command palette) removes the requirement after confirmation: worktree, feature branch when not checked out elsewhere, workspace folder entry, registry entry, and run logs.
- **Uses your existing Copilot models.** Stage runs go through VS Code's `vscode.lm` Language Model API, so they use the Copilot models already available in your editor. Pick a default model, a per-requirement model, and per-stage overrides.
- **Your installed spec-kit prompts are the source of truth.** SpecFlow loads the `speckit-*` prompts/skills that `specify init` installed in your project and runs them against the requirement's worktree.
- **Specs stay inside the extension.** Artifacts open in an in-panel Markdown preview with **Preview** and **Source** tabs, relative links between artifacts, and sanitized rendering — not as regular editor tabs.
- **Built-in project setup.** **Initialize Spec Kit** detects workspace trust, git, the `specify` CLI, `uv`, installed spec-kit files, and Copilot models; after confirmation it offers to install `uv` when missing, installs the CLI with `uv` when needed, runs `specify init`, and streams progress to the **SpecFlow Init** output channel.
- **Local-first and transparent.** No SpecFlow backend and no telemetry. State and run logs live under `<git-common-dir>/specflow/`.

## Requirements

- VS Code 1.100 or newer (desktop). SpecFlow requires a trusted workspace and is disabled in Restricted Mode and virtual workspaces.
- Git 2.30+ with at least one commit in the target repository.
- A GitHub Copilot subscription with a language model available to extensions.
- A project initialized with Spec Kit (`specify init --here --integration copilot`). Use **Initialize Spec Kit** in SpecFlow if it is not set up yet.
- Optional: [`uv`](https://docs.astral.sh/uv/) so SpecFlow can install the `specify` CLI for you when it is missing. If `uv` is also missing, **Initialize Spec Kit** offers to install it with the official installer.

## Install

Install **SpecFlow** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=mukesaurav.specflow), or run:

```bash
code --install-extension mukesaurav.specflow
```

Then click the SpecFlow icon in the activity bar.

### Install from a VSIX

1. Download or build `specflow-0.2.0.vsix`.
2. In VS Code, open **Extensions**, click the **…** menu, and choose **Install from VSIX…** (or run `code --install-extension specflow-0.2.0.vsix`).
3. Reload VS Code if prompted and click the SpecFlow icon in the activity bar.

### Build from source

```bash
npm ci
npm run build       # bundle extension + webview assets into dist/
npm test            # lint + strict type check + smoke tests
npm run vsix        # package dist/specflow-0.2.0.vsix
```

Press **F5** in VS Code to launch an Extension Development Host with the extension loaded. Open a git repository as a workspace folder (or use **SpecFlow: Select Project**) and click the SpecFlow icon in the activity bar.

## Quick start

1. **Select your project** — open a git repository in a trusted VS Code workspace, or click the project name in the Overview header (or run **SpecFlow: Select Project**) to choose any git repository on disk, even with no workspace folder open. SpecFlow remembers the active project and recent projects across sessions.
2. **Initialize Spec Kit** — if the project is not initialized, click **Initialize Spec Kit** in the Overview banner or run **SpecFlow: Initialize Spec Kit**.
3. **Create a requirement** — click **New Requirement** (or run **SpecFlow: New Requirement**), then choose **Write a requirement** to describe it manually or **Import from GitHub or GitLab issue** to paste an issue URL. Confirm the generated short name, choose a new or existing branch, and select the base branch.
4. **Confirm the worktree** — SpecFlow shows the full worktree path before creating anything. The default is `<project-parent>/<project>-worktrees/<NNN>-<slug>`.
5. **Run Specify** — choose **Start Specify** when prompted. The stage runs with Copilot, writes `specs/<NNN>-<slug>/spec.md`, and stops for review.
6. **Review and approve** — click an artifact chip (for example `spec.md`) to preview the rendered Markdown, then **Approve & continue** to run Plan, then Tasks, Implement, and Converge. Use **Request changes** to feed feedback back into the same stage.
7. **Inspect or clean up** — use **View changes** to review commits and diffs for the requirement, or the delete button to remove the requirement and its worktree when it is no longer needed.

Each stage records its start, model, prompt hash, tool calls, file changes, errors, and review events under `<git-common-dir>/specflow/features/<id>/runs/`. The feature panel's **Activity** section lets you switch between earlier runs, and **SpecFlow: Show Run Log** opens the latest raw run log in an editor.

### Create a requirement from an issue

**New Requirement** always offers both ways to start: choose **Write a requirement** to type a description manually, or **Import from GitHub or GitLab issue** to paste one of these URLs (pasting a supported issue URL into the manual description box also imports it):

- GitHub: `https://github.com/<owner>/<repo>/issues/<number>`
- GitLab: `https://gitlab.com/<group>/<project>/-/issues/<number>` (nested groups are supported)

SpecFlow retrieves the issue title and description, uses them as the requirement brief and suggested short name, and stores the source issue URL with the requirement. The link appears on the Overview card and in the feature panel so you can revisit the issue. Public issues work without credentials. For private issues or higher API rate limits, set `GITHUB_TOKEN` or `GH_TOKEN` (SpecFlow also reuses an existing VS Code GitHub sign-in) and `GITLAB_TOKEN` or `GL_TOKEN` in the extension host environment. Unsupported, malformed, or inaccessible URLs are rejected with a specific error before anything is created.

## Interface overview

- **Overview** (webview view in the SpecFlow activity-bar container) — shows the active project in a clickable header switcher, a count of requirements, grouped requirement cards (Running, In review, Attention, Draft, Done, Archived, Missing worktrees), and actions for new requirements, refresh, Spec Kit setup, model/settings, and (in source checkouts) VSIX packaging. Each card has a primary action plus buttons to open the feature panel, view change history, and delete the requirement and worktree.
- **Features** (native tree view) — lists only the selected project's requirements grouped by status, shows the active project name in the view title, and offers inline/context actions for open, run, approve, view changes, open worktree, delete requirement, and remove worktree (branch kept).
- **Feature panel** — opens beside the editor for a single requirement. It contains the stage workflow, artifact chips, preview, changes, archive/delete controls, model picker, run log, and **Activity** log with per-run selection.
- **Overlays** — the Markdown artifact preview and the change-history/diff viewer open as modal overlays inside the feature panel (press **Esc** or click the backdrop to close).

## How it works

### Stages and gates

| Stage | Required | Produces (typical) | Notes |
| --- | --- | --- | --- |
| Constitution | No | `.specify/memory/constitution.md` | Run once per project to set principles. |
| Specify | Yes | `spec.md`, `checklists/requirements.md` | Turns the requirement into a testable spec. |
| Clarify | No | `spec.md` | Resolves ambiguities and open questions. |
| Plan | Yes | `plan.md`, `research.md`, `data-model.md`, `quickstart.md` | Technical design. |
| Checklist | No | `checklists/*.md` | Quality checklists for the requirement. |
| Tasks | Yes | `tasks.md` | Ordered, executable task list. |
| Analyze | No | — | Cross-checks spec, plan, and tasks. |
| Implement | Yes | `tasks.md` and code | Executes tasks in the worktree. |
| Converge | Yes | `tasks.md` | Closes gaps in the implementation. |

Required stages form the default flow. Optional stages can be run from the feature panel at any time. Re-running an earlier approved stage marks later approved stages **stale** so you can review the impact. A stage is validated against its expected artifacts before it can be approved; failed gates report the missing artifact(s) in the panel.

### Worktrees, branches, and spec isolation

- SpecFlow owns branch and worktree creation; the model cannot create, switch, or remove worktrees.
- Worktrees live **outside** the repository so they never show up as untracked files in your project. Set `specflow.git.worktreeRoot` to choose a different parent directory (for example `~/.specflow/worktrees`). New worktrees can be added to the workspace, opened in a new window, or left unopened (`specflow.worktree.openMode`). When no workspace folder is open, `addToWorkspace` leaves the worktree unopened instead of failing.
- Each requirement gets one branch and one fixed spec directory, `specs/<NNN>-<slug>/`. Feature numbers are allocated centrally in the registry, so parallel worktrees never collide.
- Every stage runs with the requirement's worktree as its working directory. Model file tools and shell commands stay inside that worktree, and spec artifacts are locked to the requirement's own `specs/<NNN>-<slug>/` directory. Writes under any other `specs/` directory (for example a timestamp-numbered directory suggested by a model) are rejected with guidance, and misplaced untracked spec artifacts are moved into the canonical directory (with stray duplicates removed) before validation.
- If the project's Spec Kit files (`.specify/` and the agent integration files such as `.github/skills/speckit-*`) are not committed yet, SpecFlow copies the missing files into the worktree when it is created and before any stage run. Model shell commands receive `SPECIFY_FEATURE_DIRECTORY` and `SPECIFY_FEATURE`, so spec-kit scripts resolve the right feature directory and templates. Committing those files in the base branch is still recommended so worktrees and merges stay in sync.
- After a successful stage run, SpecFlow commits the worktree according to `specflow.git.autoCommit` (`stage` default; `off` disables auto-commit). Pushing and merging are always manual.

### Project selection and state

- The active project and recent projects are stored in VS Code's global state. A project can be any git repository on disk, whether or not it is open as a workspace folder.
- Choosing a folder inside a repository resolves to that repository's main checkout, so worktrees and project settings stay anchored to the project.
- Switching projects is blocked while a stage is running. Switching closes open feature panels and swaps the Overview and Features tree to the new repository's requirements only.
- Each project stores its own state under `<git-common-dir>/specflow/`: `registry.json` plus per-feature run logs under `features/<id>/runs/`. Nothing is shared between repositories.
- On activation and refresh, SpecFlow reconciles the registry against `git worktree list`. **SpecFlow: Reconcile Worktrees** removes stale registry entries or imports unregistered worktrees that contain a `specs/` directory. **SpecFlow: Refresh Features** re-reads the registry and reconciles it with git.
- Archived requirements are moved to the **Archived** group. Archiving does not remove files; use **Delete Requirement and Worktree** for permanent cleanup.

### Change history and requirement cleanup

**View changes** (Overview card history button, feature panel button, Features tree context menu, or **SpecFlow: View Changes**) opens an in-extension history view for one requirement worktree:

- **History** lists commits since the requirement's base commit (`baseSha`, or the merge-base with `baseRef` when no base commit was recorded), with short hash, subject, author, relative time, files changed, and `+/-` line counts. Up to 100 commits are shown.
- **Uncommitted** lists staged, unstaged, renamed, deleted, and untracked working-tree files from `git status`. Untracked files are listed there but are not part of the diff.
- The **diff** shows all changes since the base commit (including SpecFlow stage commits and uncommitted tracked changes). Click a commit in History to view that commit's patch; use **All changes** to return. **Refresh** reloads the latest state. Very large diffs are capped at about 120k characters and marked as truncated.

**Delete Requirement and Worktree** is available from each Overview card, the feature panel, the Features tree context menu, and the command palette:

- Deletion is blocked while a stage is running; cancel the run first.
- After a confirmation dialog that shows the worktree path and branch, SpecFlow removes the git worktree (forcing it when there are uncommitted changes, after warning that those changes will be lost), deletes the feature branch when it is not checked out in another worktree, removes the worktree from VS Code workspace folders, clears the registry entry, and deletes the requirement's run logs.
- **Remove Worktree** is the lighter option: it removes the worktree (after checking for uncommitted changes) and clears the registry entry, but keeps the branch.

### What the model can do

Stages run through a tool-calling loop with a small, auditable set of tools:

`read_file`, `list_files`, `search`, `write_file`, `apply_patch`, `update_tasks`, `run_command`, `git_status`, `git_diff`, `ask_user`, and `stage_complete`.

File tools are confined to the requirement worktree; symlinks that escape it and sensitive files (such as `.env*`, `.ssh`, `.aws`, key and certificate files) are blocked. `run_command` requires your approval by default — read [Security](#security-and-privacy) before changing that. Spec-kit `extensions.yml` hooks are intentionally skipped because SpecFlow owns branch creation and feature directory resolution.

### Markdown preview

Clicking an artifact chip or **Preview artifact** opens an overlay inside the feature panel:

- Markdown is rendered with `marked` and sanitized with `DOMPurify` before insertion.
- **Preview** and **Source** tabs switch between rendered and raw content.
- Relative links between artifacts (for example `plan.md` from `spec.md`) stay in the preview; external `http:`, `https:`, and `mailto:` links open in your browser.
- **Open in editor** opens the real file when you want to edit it.
- Previews are capped at 2 MB and go through the same worktree sandbox as model tools.

## Commands

All commands are in the **SpecFlow** category:

| Command | What it does |
| --- | --- |
| **SpecFlow: Select Project** | Switches the tracked project — choose the current project, a recent/workspace repository, or browse for a git repository on disk. |
| **SpecFlow: New Requirement** | Creates a worktree and branch for a new requirement from a description or a GitHub/GitLab issue URL, then optionally starts Specify. |
| **SpecFlow: Initialize Spec Kit** | Checks prerequisites and runs `specify init` in the project (offering to install `uv` and the CLI when needed). |
| **SpecFlow: Refresh Features** | Re-reads the registry and reconciles it with git. |
| **SpecFlow: Reconcile Worktrees** | Removes stale registry entries or imports unregistered worktrees that contain a `specs/` directory. |
| **SpecFlow: Open Feature** | Opens a requirement's feature panel. |
| **SpecFlow: View Changes** | Opens the change-history and diff view for a requirement. |
| **SpecFlow: Run Stage** | Runs a pending, failed, or stale stage (or lets you pick a stage). |
| **SpecFlow: Approve and Continue** | Approves the stage awaiting review and advances the flow. |
| **SpecFlow: Request Changes** | Re-runs a stage with your feedback. |
| **SpecFlow: Re-run Stage** | Runs a stage again from scratch. |
| **SpecFlow: Open Artifact** | Opens an artifact in the in-panel preview. |
| **SpecFlow: Open Worktree** | Opens the requirement's worktree folder in a new window. |
| **SpecFlow: Remove Worktree** | Removes a worktree after checking for uncommitted changes and clears the requirement from the registry (the branch is kept). |
| **SpecFlow: Delete Requirement and Worktree** | Deletes a requirement: removes its worktree, branch (when not checked out elsewhere), workspace folder entry, registry entry, and run logs. |
| **SpecFlow: Archive Feature** | Moves a finished requirement to the Archived group without deleting files. |
| **SpecFlow: Select Model** | Lists available Copilot models and sets the default (or the current requirement's model when opened from a feature panel). |
| **SpecFlow: Cancel Run** | Cancels the running stage for a requirement. |
| **SpecFlow: Show Run Log** | Opens the latest run log in an editor. |
| **SpecFlow: Build VSIX Package** | Development checkouts only: packages the extension into a `.vsix`. |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `specflow.git.worktreeRoot` | `""` | Parent directory for worktrees. Empty creates a sibling `<repo>-worktrees` folder. |
| `specflow.git.baseBranch` | `""` | Default base branch for new requirements. Empty uses the current branch. |
| `specflow.git.branchPrefix` | `""` | Optional prefix prepended to generated branch names. |
| `specflow.git.autoCommit` | `"stage"` | When SpecFlow commits artifacts and code: `off` disables auto-commit; `stage` commits after each successful stage; `task` currently also commits at stage end. |
| `specflow.feature.numbering` | `"sequential"` | Feature directory numbering strategy. The requirement's created spec directory is always fixed once the worktree exists. |
| `specflow.worktree.openMode` | `"addToWorkspace"` | How a new worktree is opened: `addToWorkspace`, `newWindow`, or `none`. |
| `specflow.model.default` | `""` | Preferred Copilot model id. Empty picks the first available model. |
| `specflow.model.perStage` | `{}` | Optional model id overrides keyed by stage. |
| `specflow.tools.commandApproval` | `"always"` | Approval policy for model-requested commands: `always`, `allowlist`, or `never`. |
| `specflow.tools.commandAllowlist` | `["npm test", "npm run lint", "pytest"]` | Commands that may run without confirmation in `allowlist` mode. |
| `specflow.context.maxFiles` | `40` | Maximum number of files included in prompt context. |
| `specflow.state.retainRuns` | `30` | Number of run logs kept per requirement. |
| `specflow.vsix.outputDir` | `""` | Output folder or file for **Build VSIX Package**. Empty uses the extension's `dist/` folder; relative paths resolve from the workspace folder. |

## Security and privacy

SpecFlow is local-first: it has no hosted backend and collects no telemetry. When a stage runs, the stage prompt and the files the agent reads are sent to the Copilot model you selected through VS Code, under GitHub's terms. Run logs may contain model output and file content the agent read; review them before sharing.

Key controls:

- **Workspace trust required.** SpecFlow is disabled in Restricted Mode and virtual workspaces, and mutating operations re-check `vscode.workspace.isTrusted`.
- **File sandbox.** Model file tools and artifact preview/open actions are confined to the requirement worktree, resolve symlinks before access, and refuse sensitive paths such as `.git`, `.ssh`, `.aws`, `.env*` (except `.env.example`, `.env.sample`, `.env.template`), private keys, certificates, and credential files.
- **Spec directory isolation.** Model writes under `specs/` are restricted to the requirement's fixed `specs/<NNN>-<slug>/` directory, preventing accidental changes to other requirements' specs.
- **Command approval.** Every model-requested shell command prompts by default. Approving a command is equivalent to running it in your own terminal — it is **not** sandboxed. Destructive git commands are blocked as defence in depth, and secret-bearing environment variables are stripped from child processes.
- **Hardened webviews.** A per-load script nonce, `default-src 'none'` CSP, escaped templates, validated webview messages, and sanitized Markdown previews.
- **No dev-only actions in packaged installs.** **Build VSIX Package** works only from a source checkout; its command and buttons are hidden otherwise.

The full threat model, reporting process, and known limitations are in [SECURITY.md](SECURITY.md). Please report vulnerabilities privately — do not open a public issue.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| No Copilot models listed | Make sure you are signed in to GitHub Copilot in VS Code and that your plan allows extensions to use language models. Run **SpecFlow: Select Model** to refresh. |
| "Spec Kit is not set up" | Run **Initialize Spec Kit** from the Overview banner. If you prefer to install manually, run `specify init --here --integration copilot` in the project root, then **Refresh Features**. |
| `specify` CLI not found | Retry **Initialize Spec Kit** — SpecFlow offers to install [`uv`](https://docs.astral.sh/uv/) when missing, then installs the CLI. If installation is blocked (network or permissions), install `uv` and the CLI yourself with `uv tool install specify-cli --from git+https://github.com/github/spec-kit.git` and ensure `specify` is on `PATH`. |
| "Not a git repository" / no workspace folder open | Click the project name in the Overview header or run **SpecFlow: Select Project**, then choose or browse for a git repository. You can use SpecFlow without opening a workspace folder. If you pick a folder inside a repository, SpecFlow resolves the repository root automatically. |
| "Missing expected artifact(s)" | Open the feature panel and check **Activity** / **SpecFlow: Show Run Log**. Make sure the project's `.specify/` and `.github/skills/speckit-*` files are present (SpecFlow copies missing files into worktrees automatically) and that the model wrote to the fixed `specs/<NNN>-<slug>/` directory. Re-run the stage. |
| Stage failed or stopped midway | Open the feature panel and check **Activity**, or run **SpecFlow: Show Run Log**. Fix the cause and use **Retry** / **Re-run stage**. |
| Worktree missing | Use **SpecFlow: Reconcile Worktrees** to clean up stale entries, or delete the requirement. The branch is preserved; you can create a requirement with **Attach an existing branch** or import an unregistered worktree with **Reconcile Worktrees**. |
| "This requirement has a stage running" when deleting | Cancel the run first (**Cancel run** in the feature panel, the Activity header, or **SpecFlow: Cancel Run**), then delete the requirement. |
| View changes shows no commits | Commits appear after successful SpecFlow stage runs when auto-commit is enabled (`specflow.git.autoCommit` is not `off`). Uncommitted tracked and untracked files still appear under **Uncommitted**. Use **Refresh** after a run or commit. |
| Preview shows "artifact not found" | The stage may not have produced that file yet, or it was moved. Run or re-run the stage, then refresh the feature panel. |
| Project switch is blocked | Wait for running stages to finish before switching projects. |

Output from setup and diagnostics is in the **SpecFlow** and **SpecFlow Init** output channels.

## Known limitations

- **Implement is sequential.** It runs the `speckit.implement` prompt with the same tools and no parallel task workers; `autoCommit: "task"` is accepted but currently commits at stage end like `"stage"`.
- **Spec-kit hooks are skipped.** SpecFlow owns branch creation and passes `SPECIFY_FEATURE_DIRECTORY` itself; `extensions.yml` hooks are not executed.
- **Prompt compatibility follows the installed layout.** Unknown spec-kit versions fall back to a generic prompt with a warning in the output channel.
- **Worktrees start from committed HEAD.** Missing Spec Kit scaffolding (`.specify/` and integration files) is copied from the project checkout into the worktree, but other uncommitted project changes are not copied.
- **One repository per workspace.** Multi-root workspaces are supported only for folders inside the same git repository; open a different repository in its own window (or switch projects with **SpecFlow: Select Project**).
- **No push, PR, or merge automation.** Those remain explicit manual steps.
- **Copilot only.** There are no other model providers yet.
- **Change history bounds.** History shows up to 100 commits and caps diffs at roughly 120k characters; binary files are reported by git without content, and untracked files are listed under Uncommitted but not included in the diff.
- **Archiving is not deletion.** Archived requirements remain in the registry and their worktrees stay on disk until you delete them.

## Website

The project website lives in [`site/`](site/) — a framework-free static site (no build step) with an interactive stage explorer, screenshot gallery with lightbox, dark/light theme toggle, and copy-ready install commands. Screenshots used by the site are copies of [`docs/screenshots/`](docs/screenshots/).

Preview it locally:

```bash
npm run site:serve
# http://127.0.0.1:4173
```

Deployment is automated by [`.github/workflows/pages.yml`](.github/workflows/pages.yml), which publishes `site/` to GitHub Pages on every push to `main` that changes the site (or manually via **workflow_dispatch**). To turn it on for a repository, open **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.

## Contributing

Contributions are welcome! Read [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, project layout, design rules, and the pull-request checklist. By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). For security issues, follow [SECURITY.md](SECURITY.md).

- [GitHub repository](https://github.com/SauravMuke54/SpecFlow) — source code and releases
- [Issue tracker](https://github.com/SauravMuke54/SpecFlow/issues) — bug reports and feature requests
- [Roadmap](docs/ROADMAP.md) — what is planned next
- [Changelog](CHANGELOG.md) — release notes
- [Security policy](SECURITY.md) — threat model and private reporting

## Author

SpecFlow is created and maintained by [Saurav Muke](https://github.com/SauravMuke54). Connect on [LinkedIn](https://www.linkedin.com/in/saurav-muke-0613b1182/).

## License and naming

SpecFlow is released under the [MIT License](LICENSE). © 2026 [Saurav Muke](https://github.com/SauravMuke54).

This project is an independent community extension. It is **not affiliated with or endorsed by** GitHub Spec Kit, GitHub Copilot, or the maintainers of the .NET SpecFlow BDD framework (now Reqnroll), which is an unrelated project that shares this name.
# SpecFlow
