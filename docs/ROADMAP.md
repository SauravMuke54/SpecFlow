# Roadmap

SpecFlow is at **0.1.0 — public preview**. The core loop works end to end for one requirement: create a worktree, run Specify → Plan → Tasks, preview artifacts in the extension, approve or request changes, and continue. The items below are the direction for upcoming releases, in rough priority order. Nothing here is a commitment; discuss and propose changes in an issue before starting large work.

## Near term

- **Reliable Implement checkpoints.** Per-task progress, checkpoint refs, a revert action, and a clear pause when tests or commands fail. Implement currently runs sequentially with the same tools and no parallel task workers.
- **Hardening against real projects.** Exercise Specify/Plan/Tasks on a variety of repositories and spec-kit versions, improve prompt-contract handling, and add compatibility fixtures for skills and command layouts.
- **Reconciliation UX.** Richer review before importing orphan worktrees, and clearer recovery when spec-kit files are uncommitted in the base checkout.
- **Run history.** Surface earlier runs (not only the latest) with artifact hashes and a "clear history" action.

## Later

- **Global concurrency limit.** Queue model runs (default of two at a time) so several features can progress without hitting rate limits.
- **Clarify and checklist forms.** Turn `[NEEDS CLARIFICATION]` markers into structured question/option prompts and show checklist stats in the workflow panel.
- **Artifact diffs.** Compare a stage's artifacts against the previous run or the base branch.
- **Copilot Chat handoff.** Optional hand-off to Copilot agent mode for Implement, while keeping review gates in SpecFlow.
- **PR and merge helpers.** Create a pull request link from the detected remote; pushing remains an explicit, confirmed action.
- **Non-Copilot model providers.** The model client is abstracted today; add providers only if VS Code's Language Model API exposes them cleanly.

## Non-goals

- Replacing the `specify` CLI or reimplementing spec-kit.
- A general-purpose chat UI.
- Cloud sync, team dashboards, or a hosted SpecFlow backend.
- Automatic merges, deployments, or pushing without explicit confirmation.
- Executing spec-kit `extensions.yml` hooks (SpecFlow owns branch creation and passes `SPECIFY_FEATURE_DIRECTORY` itself).

See [README](../README.md#known-limitations) for current limitations and [CHANGELOG](../CHANGELOG.md) for what has shipped.
