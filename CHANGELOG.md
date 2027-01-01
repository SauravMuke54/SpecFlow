# Changelog

All notable changes to SpecFlow are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## Unreleased

### Changed

- **Marketplace install links:** the README install section and project website now link to the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=mukesaurav.specflow) as the primary install path, with local VSIX builds as the alternative.
- **Renamed the extension to SpecFlow:** the display name and README title are now **SpecFlow** instead of **SpecFlow for Spec Kit**; the description and docs still make clear it runs the spec-kit workflow.

### Added

- **Install `uv` during Spec Kit setup:** when both the `specify` CLI and `uv` are missing, **Initialize Spec Kit** now offers to install `uv` with the official installer after confirmation, then installs the Spec Kit CLI and initializes the project. uv/CLI installation failures and cancellation show clear messages, and an already-installed `specify` CLI does not require `uv`.

## 0.2.0 — 2027-01-01

### Added

- **Create requirements from issue URLs:** **New Requirement** now offers **Write a requirement** (type a description manually) and **Import from GitHub or GitLab issue** (paste a GitHub `https://github.com/<owner>/<repo>/issues/<number>` or GitLab `https://gitlab.com/<group>/<project>/-/issues/<number>` URL to import its title and description as the requirement brief). The source issue URL is stored on the requirement and linked from the Overview card and feature panel. Unsupported, malformed, or inaccessible URLs fail with a clear error before anything is created; optional tokens (`GITHUB_TOKEN`/`GH_TOKEN`, VS Code GitHub sign-in, `GITLAB_TOKEN`/`GL_TOKEN`) unlock private issues and higher rate limits.
- **Project metadata:** `package.json` now declares the GitHub `repository`, `homepage`, and `bugs` URLs, so the VSIX manifest exposes source, issue tracker, and support links in VS Code. README and the project website also link to the repository, issues, and releases, and the packaged README rewrites relative links/screenshots to the GitHub URL.
- **New Review gate brand mark:** a spec sheet crossing a review gate with an approval check. Applied to the monochrome activity-bar icon, the Overview dashboard header, the website favicon/header/footer, a 256px Marketplace/extension icon, and a 1200×630 social preview image with Open Graph/Twitter metadata.

## 0.1.0 — 2026-12-29

First public preview.

### Added

- SpecFlow activity-bar container with an **Overview** dashboard, a native **Features** tree, and feature detail panels.
- **Project selector:** click the project name in the Overview header or run **SpecFlow: Select Project** to switch repositories, choose a recent or workspace project, or browse for any git repository on disk. The active project and recent projects are remembered across sessions, and projects do not need to be open as workspace folders.
- New-requirement wizard that creates one git worktree and branch per requirement, with centralized numbering and a shared registry in `<git-common-dir>/specflow/`.
- Stage engine that loads the project's installed spec-kit prompts/skills and runs them through GitHub Copilot models via `vscode.lm` with a sandboxed tool loop.
- Review gates for Specify → Plan → Tasks (and the optional Clarify, Checklist, Analyze, and Converge stages, plus Constitution and Implement), with approve-and-continue, request changes, re-run, stale propagation, cancel, and auto-commit.
- Agent tools: `read_file`, `list_files`, `search`, `write_file`, `apply_patch`, `update_tasks`, `run_command` (approval required by default), `git_status`, `git_diff`, `ask_user`, and `stage_complete`.
- In-extension Markdown artifact preview (Preview / Source tabs, headings, tables, task lists, relative artifact links, external links) rendered with `marked` and sanitized with `DOMPurify`.
- In-extension **Initialize Spec Kit** flow: detects `specify`/`uv`, offers to install the CLI with `uv`, runs `specify init --here --force --non-interactive --integration copilot`, and streams output to the **SpecFlow Init** channel.
- Registry reconciliation against `git worktree list`, safe worktree removal with dirty checks, archive, and per-feature model selection.
- VSIX packaging from the command palette, dashboard footer, or `npm run vsix`.
- Open-source project files: README with screenshots, contributing guide, security policy, code of conduct, changelog, roadmap, CI workflow, issue templates, and Dependabot.
- Biome lint, formatting, and import-order tooling: `biome.json`, `npm run lint`, `lint:fix`, `format`, `format:check`, CI enforcement, and a recommended VS Code extension.
- Project website in `site/` — a framework-free static landing page with an interactive spec-kit stage explorer, screenshot lightbox, dark/light theme toggle, copy-ready install commands, FAQ, and a GitHub Pages deployment workflow (`pages.yml`). Preview locally with `npm run site:serve`.

### Fixed

- Stages no longer fail with "Missing expected artifact(s)" when `.specify/` or the agent integration files (for example `.github/skills/speckit-*`) were not committed to the base branch before creating a feature. SpecFlow copies missing Spec Kit files from the project checkout into the worktree, including for existing worktrees when a stage is re-run.
- Model-requested shell commands now receive `SPECIFY_FEATURE_DIRECTORY` and `SPECIFY_FEATURE`, so spec-kit scripts such as `setup-plan.sh` and `resolve-template.sh` resolve the correct feature directory and template.
- Stage prompts list the required artifacts for the stage and the feature environment variables, and instruct the model not to complete a stage while required artifacts are missing.
- The worktree preflight warning now explains that uncommitted Spec Kit files are copied into the new worktree and recommends committing them in the base branch.
- With `specflow.worktree.openMode` set to `addToWorkspace`, creating a requirement in a window with no workspace folder open no longer fails after the worktree is created.
- Spec artifacts are now locked to the feature's own `specs/<NNN>-<slug>/` directory. Stage prompts explicitly forbid timestamp or alternate numbering, model writes under other `specs/` directories are rejected with guidance, and any misplaced untracked artifacts are moved into the feature directory (stray duplicates removed) before validation.
- Stage prompts now state that every file operation and command must stay inside the feature worktree and never modify the main project checkout.
- The Features tree shows the active project name next to its title, reinforcing that only the selected repository's features are listed.
- Added **View changes / Change history** for each requirement (Overview card button, feature panel **View changes** button, Features tree context menu, and **SpecFlow: View Changes** command). The view lists commits since the feature's base commit with author, time, files changed and line counts, shows uncommitted files, and renders a colorized diff of all changes since the base. Clicking a commit shows that commit's patch; Refresh reloads the view.
- Added a delete button for each requirement on the Overview page (and in the feature panel, Features tree context menu, and **SpecFlow: Delete Requirement and Worktree** command). After a confirmation dialog, it removes the requirement's worktree (discarding uncommitted changes when confirmed), deletes its branch when not checked out elsewhere, removes any workspace folder entry, and clears its registry entry and run logs. Deletion is blocked while a stage is running.
- Fixed command argument forwarding so actions launched from webviews and tree menus (such as open, run, delete, and cancel) receive their feature id instead of prompting "Select a feature". Commands also accept a tree item directly, so clicking a requirement always opens that requirement's panel.

### Security

- Path sandbox now resolves real paths and rejects symlink escapes, including dangling symlinks, for all model file tools and artifact preview/editor actions.
- Webview CSP adds a per-load script nonce, `base-uri 'none'`, and `form-action 'none'`; template attributes are fully escaped and webview messages are validated in the extension host.
- SpecFlow is disabled in untrusted workspaces and virtual workspaces and re-checks workspace trust before creating features or running stages.
- Sensitive-file filtering expanded (`.env.*`, `.gnupg`, `.git-credentials`, certificate and keystore formats, SSH keys).
- Shell-command guard covers git global options and additional destructive subcommands; more secret-bearing environment variables are stripped for model-requested commands.
- Updated `esbuild`, added a patched `minimatch` override for the packaging toolchain; `npm audit` reports zero vulnerabilities.
- Development-only VSIX build controls are hidden in packaged installs.
