# Contributing to SpecFlow

Thanks for taking the time to help! Bug reports, documentation fixes, design feedback, and pull requests are all welcome. SpecFlow is created and maintained by [Saurav Muke](https://github.com/SauravMuke54) ([LinkedIn](https://www.linkedin.com/in/saurav-muke-0613b1182/)).

By participating you agree to follow the [Code of Conduct](./CODE_OF_CONDUCT.md). For security issues, do **not** open a public issue — follow [SECURITY.md](./SECURITY.md).

## Prerequisites

- Node.js 20 or newer (CI uses Node 22) and npm.
- VS Code 1.100 or newer for running the extension.
- Git 2.30+ for the smoke tests.
- Optional: `uv` and the `specify` CLI if you want to exercise the **Initialize Spec Kit** flow against a real project.
- A GitHub Copilot subscription with a language model available to extensions is required only for live stage runs.

## Getting started

```bash
npm ci             # install dependencies
npm run lint       # Biome lint, formatting, and import-order checks
npm run build      # bundle extension + webview assets into dist/
npm run check      # strict TypeScript check for extension and webview code
npm run test:smoke # compile with tsc and run node:test smoke tests
npm test           # lint + type check + smoke tests
```

Open the repository in VS Code and press **F5** (**Run Extension**) to launch an Extension Development Host with the extension loaded. In that window, open a git repository (ideally one initialized with Spec Kit) and click the SpecFlow icon in the activity bar.

Useful scripts:

| Script | Purpose |
| --- | --- |
| `npm run lint` | Biome lint, formatting, and import-order checks |
| `npm run lint:fix` | Auto-fix lint issues, formatting, and import order |
| `npm run format` | Format supported files with Biome |
| `npm run format:check` | Check formatting without writing files |
| `npm run watch` | Rebuild extension and webviews on change |
| `npm run vsix` | Package `dist/specflow-<version>.vsix` with `@vscode/vsce` |
| `npm run compile` | Emit plain `tsc` output into `out/` (used by smoke tests) |

## Code style

- [Biome](https://biomejs.dev/) handles linting, formatting, and import sorting. Its configuration is in [`biome.json`](./biome.json).
- Run `npm run lint:fix` before opening a pull request; `npm run lint` verifies the same checks without writing files.
- VS Code recommends the Biome extension through [`.vscode/extensions.json`](./.vscode/extensions.json) for inline diagnostics and formatting.
- Keep TypeScript strict — `npm run check` covers types, while Biome covers style and lint.

## Project layout

```text
src/
├─ extension.ts       activation, providers, context keys
├─ commands/          command palette / quick-pick wizard, VSIX build, init flow
├─ orchestrator/      feature lifecycle, scheduler, approvals, reconciliation
├─ stages/            stage definitions, engine, gates, artifact parsers
├─ speckit/           CLI detection, prompt/skill locator, prompt builder, setup + doctor
├─ agent/             Copilot model client, tool loop, approvals, sandbox, built-in tools
├─ git/               git CLI wrapper, worktree helpers, preflight checks
├─ state/             registry, run store, state paths
├─ ui/                webview hosts, webview shell/CSP, tree view, status bar, messages
├─ webview/           browser-side dashboard + feature UI (bundled to dist/webview/)
└─ util/              logging, errors, locking
test/                 node:test smoke tests against compiled `out/`
scripts/              VSIX packaging script
```

Design rules worth knowing before changing code:

- Copilot access goes through `vscode.lm` with stable APIs only; do not add proposed APIs or the deprecated Chat Participant API without prior discussion.
- SpecFlow owns git branches and worktrees; the model never gets to create or switch them.
- The installed spec-kit prompt/skill files in the project are the source of truth for stage prompts.
- The extension host validates every message coming from a webview. Artifact reads and writes go through `src/agent/sandbox.ts`; do not add file access that bypasses it.
- Webviews are framework-free TypeScript rendered with HTML strings. Escape every dynamic value with `escapeHtml`, and keep inline styles out of templates (the CSP forbids them). Markdown is rendered with `marked` and must stay sanitized with `DOMPurify` before insertion.
- Never call a real language model in tests. Pass fakes or use the CLI wrappers directly.

## Tests and checks

Before opening a pull request, run:

```bash
npm test
npm run vsix   # optional, but confirms packaging still works
```

Smoke tests use temporary git repositories and never touch your real projects. If you change path handling, command approvals, setup commands, or packaging, add or update a test in `test/` that covers the change.

For UI changes, also run the extension in the Extension Development Host (or render the built webviews) in both a dark and a light theme and check keyboard access and focus behavior.

## Pull requests

- Keep changes focused and describe the user-visible effect in the PR description.
- Update `README.md`, `docs/`, or `CHANGELOG.md` when behavior, settings, or commands change.
- Note any security-relevant impact (new tool capability, new spawning code, CSP changes, new dependency).
- Make sure CI (lint and format, type check, smoke tests, VSIX build) is green.

## Releasing (maintainers)

1. Confirm `publisher` in `package.json` (`mukesaurav`) matches the verified Marketplace publisher ID, and that `repository`, `homepage`, and `bugs` still point to `https://github.com/SauravMuke54/SpecFlow`. Because `repository` is present, vsce rewrites relative links and images in the packaged README to the repository URL; if it is ever removed, the VSIX build falls back to `--allow-missing-repository --no-rewrite-relative-links`.
2. Update the version in `package.json` and add a matching `CHANGELOG.md` entry.
3. Run `npm ci && npm test && npm run vsix`.
4. Install the resulting `.vsix` in a clean VS Code profile and walk through the quick start steps, including **Initialize Spec Kit** and stage approval.
5. Publish the VSIX (for example with `npx vsce publish --packagePath dist/specflow-<version>.vsix`) or attach it to a GitHub release.
