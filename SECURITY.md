# Security Policy

SpecFlow is a local-first VS Code extension. It runs AI-driven spec-kit stages against your repository, creates git worktrees, and can run shell commands that you approve. This document explains how to report problems and what guarantees the extension does — and does not — make.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x (latest release) | Yes |
| Older pre-releases | No |

Only the latest released version receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use the repository's **GitHub private vulnerability reporting** (the **Security** tab → **Report a vulnerability**) so the report stays private until a fix is released. If private reporting is not enabled on the repository, contact the project author, [Saurav Muke](https://github.com/SauravMuke54), directly.

Helpful reports include:

- the SpecFlow and VS Code versions, and your OS;
- a minimal reproduction (a small repository or settings snippet is ideal);
- what an attacker could do and which trust boundary is crossed;
- any suggested fix.

You can expect an acknowledgement within a few days and a coordinated disclosure once a fix is available.

## Security model

### Trust boundaries

1. **VS Code workspace trust.** SpecFlow declares `untrustedWorkspaces.supported: false`. In Restricted Mode the extension is disabled, and as defence in depth mutating operations also check `vscode.workspace.isTrusted`. Virtual workspaces are not supported.
2. **Your VS Code account and Copilot entitlement.** Stages run through the `vscode.lm` Language Model API using the Copilot models already available in VS Code. SpecFlow has no hosted backend and no analytics or telemetry of its own — run logs and state are written locally under `<git-common-dir>/specflow/`.
3. **The AI model is not trusted.** Repository files, specs, plans, task lists, and tool results are data. The model can be influenced by prompt injection in repository content, so all mutating actions are constrained by the sandbox and approval prompts described below.

### What leaves your machine

When a stage runs, SpecFlow sends the stage prompt (built from the installed spec-kit prompt/skill and your requirement text) and the content of files the agent reads through its tools to the GitHub Copilot model you selected in VS Code, under GitHub's terms. SpecFlow itself sends nothing anywhere. Model calls and telemetry are subject to VS Code and GitHub Copilot settings.

Run logs (`events.jsonl`) may contain model output, tool arguments, and tool results (including file content the agent read) and are stored locally in the repository's git common directory. Review them before sharing for debugging.

### File sandbox

The model's file tools (`read_file`, `write_file`, `apply_patch`, `update_tasks`, `search`, `list_files`) and the artifact preview / "open in editor" actions are confined to the feature's git worktree:

- Paths are resolved against the worktree root; anything outside it is rejected.
- Symlinks are resolved before access. A path that escapes the worktree through a symlinked directory or file is rejected, and dangling symlinks are never followed.
- Sensitive paths are refused for reading, writing, previewing, and opening: `.git`, `.ssh`, `.aws`, `.gnupg`, `node_modules`, `.env` and `.env.*` files (except `.env.example`, `.env.sample`, `.env.template`), `.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, SSH private keys, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.kdbx`, and files with `credentials` in the name.
- Previews are capped at 2 MB and must be regular files.

The sandbox limits what the model can ask the built-in tools to do. It is not an operating-system sandbox: see the command runner below.

### Shell commands requested by the model

`run_command` runs model-requested commands in the feature worktree with your user account's privileges.

- With the default `specflow.tools.commandApproval: "always"` setting, every command is shown in a modal dialog with the command text and working directory. Nothing runs until you approve it.
- `"allowlist"` runs only commands that exactly match an entry in `specflow.tools.commandAllowlist` without asking; everything else still prompts.
- `"never"` runs commands without asking. This is intended only for disposable environments and is not recommended.
- Destructive git commands (`checkout`, `switch`, `branch`, `worktree`, `reset`, `clean`, `push`, `rebase`, `merge`, `cherry-pick`) are blocked as defence in depth, but this filter is **not** a sandbox boundary. An approved command is a shell command with the privileges you granted it.
- Environment variables whose names contain `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `API_KEY`, `APIKEY`, `CREDENTIAL`, `PRIVATE_KEY`, or `ACCESS_KEY` are removed from the child process environment. Other environment variables are inherited.

Treat approving a command exactly like running it in your own terminal. Prefer the default policy and keep allowlisted entries specific.

### Webviews and Markdown preview

- Webviews are loaded from `dist/webview` only (`localResourceRoots`). The Content Security Policy is `default-src 'none'` with a per-load script nonce, scripts and styles restricted to the extension's own resources, no inline styles, and no remote content.
- Raw HTML in Markdown is rendered with `marked` and sanitized with `DOMPurify` **before** it is inserted into the DOM.
- External links in previews are opened with `vscode.env.openExternal` only for `http:`, `https:`, and `mailto:` URLs (maximum 2,048 characters). Relative links stay inside the worktree and are resolved by the extension host; other schemes are rejected.
- Messages from a webview are treated as untrusted input: stage ids and payload fields are validated by the extension host, and artifact paths go through the same sandbox as model tools.

### Initialize Spec Kit

Setup runs only in a trusted git workspace, after a modal confirmation that shows what will happen.

- If both the `specify` CLI and `uv` are missing, after confirmation SpecFlow installs `uv` with the official installer shown in the dialog: `curl -LsSf https://astral.sh/uv/install.sh | sh` on macOS/Linux or `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"` on Windows. The installer runs through the platform shell because it is a script from astral.sh; install `uv` yourself if you prefer not to run it.
- If the `specify` CLI is missing, SpecFlow runs `uv tool install specify-cli --from git+https://github.com/github/spec-kit.git` with the resolved `uv` executable.
- It then runs `specify init --here --force --non-interactive --integration copilot` in the project root. Apart from the uv installer script above, commands are spawned directly without a shell. `--force` overwrites spec-kit command files in the project — the same effect as running `specify init` yourself.
- If the `specify` CLI is already installed, `uv` is not required and is not installed.

### Development-only actions

**SpecFlow: Build VSIX Package** only works from a source checkout: the build script is excluded from the packaged extension, and the command, view-title icon, and dashboard button are hidden unless `scripts/build-vsix.mjs` is present. The VSIX build runs the project's own `scripts/build-vsix.mjs`, which invokes `@vscode/vsce`.

### Dependencies

Runtime dependencies (`marked`, `dompurify`) are bundled into the webview assets by esbuild and are not loaded from `node_modules` at runtime. `npm audit` reports no known vulnerabilities for production or development dependencies. The repository uses a `minimatch` override to pick a patched release for the packaging toolchain. Dependabot is configured for npm and GitHub Actions.

## Known limitations

- **Approved commands are not sandboxed.** A command you approve (or that `commandApproval: "never"` auto-approves) runs with your full user privileges, can read anything you can read, and can access the network. A model tricked by prompt injection could ask for a harmful command; review approval dialogs.
- **Git protection is a filter, not a boundary.** The blocked-git-command regex covers common cases but shell syntax can express anything. Approvals are the real control.
- **Time-of-check/time-of-use.** Sandbox paths are checked immediately before access. A concurrent local process that swaps a path for a symlink in that window is out of scope for a VS Code extension.
- **Model output is not verified as safe.** Review generated specs, plans, tasks, and code before approving a stage or merging a branch.
- **Run logs are plain local files.** They may contain repository content the agent read, including secrets from files that were not blocked. Do not commit `<git-common-dir>/specflow/` (it lives outside the worktree) and review logs before sharing.
- **Setup downloads tools.** Installing `uv` downloads and runs the official installer script from astral.sh, which places `uv` under your user directory (`~/.local/bin` by default). The `uv tool install` path then pulls `spec-kit` from its upstream git repository, trusting that repository and `uv`. If you prefer to control installation, install `uv` and the CLI yourself; SpecFlow will use the `specify` already on `PATH`.

## Hardening checklist

- Keep `specflow.tools.commandApproval` at `always` (default) and review every command.
- Only add allowlist entries you would run unattended in your repository.
- Keep VS Code workspace trust enabled and do not open untrusted repositories in a trusted window.
- Keep dependencies up to date (`npm audit`, Dependabot pull requests).
- Report suspected vulnerabilities privately as described above.
