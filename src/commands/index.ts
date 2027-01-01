import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { currentBranch, isGitRepo, primaryWorktreeRoot } from '../git/gitCli';
import {
  featureSourceFromIssue,
  fetchIssue,
  formatIssueBrief,
  looksLikeIssueUrl,
  parseIssueUrl,
} from '../issues/issueSource';
import type { SpecFlowService } from '../orchestrator/service';
import { INIT_HINT, UV_INSTALL_HINT, uvInstallCommand } from '../speckit/cli';
import { type DoctorReport, doctor } from '../speckit/doctor';
import { isSpecKitInstalled } from '../speckit/locator';
import { runSpecKitInit } from '../speckit/setup';
import type { ProjectStore } from '../state/projects';
import type { FeatureRecord, FeatureSourceIssue, IssueProvider } from '../types';
import type { FeaturePanels } from '../ui/featurePanel';
import type { FeaturesTreeProvider } from '../ui/tree';
import { toErrorMessage } from '../util/errors';

function pad(value: number): string {
  return String(value).padStart(3, '0');
}

function slugify(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2)
    .slice(0, 4);
  return words.join('-') || 'feature';
}

/**
 * Resolves an optional access token for private issues. Environment variables
 * win so users can point SpecFlow at a specific account; otherwise reuse an
 * existing VS Code GitHub session without prompting.
 */
async function issueAccessToken(provider: IssueProvider): Promise<string | undefined> {
  if (provider === 'github') {
    const envToken = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
    if (envToken) {
      return envToken;
    }
    try {
      const session = await vscode.authentication.getSession('github', ['repo'], {
        createIfNone: false,
        silent: true,
      });
      return session?.accessToken;
    } catch {
      return undefined;
    }
  }
  return process.env.GITLAB_TOKEN?.trim() || process.env.GL_TOKEN?.trim() || undefined;
}

async function repoRootOrUndefined(candidate: string): Promise<string | undefined> {
  try {
    if (!(await isGitRepo(candidate))) {
      return undefined;
    }
    return await primaryWorktreeRoot(candidate);
  } catch {
    return undefined;
  }
}

interface ProjectQuickPickItem extends vscode.QuickPickItem {
  action: 'open' | 'browse';
  projectPath?: string;
}

/**
 * Lets the user switch the project SpecFlow tracks: pick a recent or open
 * workspace repository, or browse for any git repository on disk.
 */
async function selectProject(
  service: SpecFlowService,
  projects: ProjectStore,
  panels: FeaturePanels,
): Promise<string | undefined> {
  const candidates: string[] = [];
  const add = (value: string | undefined): void => {
    if (value && !candidates.includes(value)) {
      candidates.push(value);
    }
  };

  const current = await repoRootOrUndefined(service.repoRoot);
  add(current);
  for (const recent of projects.getRecent()) {
    add(await repoRootOrUndefined(recent));
  }
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    add(await repoRootOrUndefined(folder.uri.fsPath));
  }

  const items: ProjectQuickPickItem[] = candidates.map((root) => ({
    label: `${root === current ? '$(check)' : '$(folder)'} ${path.basename(root)}`,
    description: root === current ? `${root} · Current` : root,
    action: 'open',
    projectPath: root,
  }));
  items.push({
    label: '$(folder-opened) Browse for folder…',
    description: 'Choose any git repository on disk',
    action: 'browse',
  });

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select the project for SpecFlow',
    matchOnDescription: true,
  });
  if (!picked) {
    return undefined;
  }

  let candidate = picked.projectPath;
  if (picked.action === 'browse') {
    const fallback = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const defaultUri = current
      ? vscode.Uri.file(path.dirname(current))
      : fallback
        ? vscode.Uri.file(fallback)
        : undefined;
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Select Project',
      title: 'Select a git repository for SpecFlow',
      defaultUri,
    });
    candidate = selected?.[0]?.fsPath;
  }
  if (!candidate) {
    return undefined;
  }

  const previous = current ?? path.resolve(service.repoRoot);
  const root = await service.switchProject(candidate);
  await projects.setActive(root);
  if (root !== previous) {
    panels.closeAll();
    void vscode.window.showInformationMessage(`SpecFlow is now tracking ${path.basename(root)}.`);
  }
  return root;
}

async function pickProjectRoot(
  service: SpecFlowService,
  projects: ProjectStore,
  panels: FeaturePanels,
): Promise<string> {
  const current = await repoRootOrUndefined(service.repoRoot);
  if (current) {
    return current;
  }
  const selected = await selectProject(service, projects, panels);
  if (!selected) {
    throw new Error('Select a git repository project first.');
  }
  return selected;
}

/**
 * Commands invoked from a webview receive a feature id string, while commands
 * invoked from a tree item context menu receive the tree item itself. Accept
 * both so actions never fall back to asking the user which feature to use.
 */
function featureIdFromArg(args: unknown[]): string | undefined {
  const first = args[0];
  if (typeof first === 'string') {
    return first;
  }
  if (first && typeof first === 'object') {
    const candidate = first as { id?: unknown; feature?: { id?: unknown } };
    if (typeof candidate.feature?.id === 'string') {
      return candidate.feature.id;
    }
    if (typeof candidate.id === 'string') {
      return candidate.id;
    }
  }
  return undefined;
}

async function pickFeature(service: SpecFlowService, featureId?: string): Promise<FeatureRecord | undefined> {
  if (featureId) {
    return service.registry.getFeature(featureId);
  }
  const features = (await service.registry.listFeatures()).filter((feature) => feature.status !== 'archived');
  const picked = await vscode.window.showQuickPick(
    features.map((feature) => ({
      label: `${pad(feature.number)}-${feature.slug}`,
      description: feature.branch,
      id: feature.id,
    })),
    { placeHolder: 'Select a feature' },
  );
  return picked ? service.registry.getFeature(picked.id) : undefined;
}

async function buildVsix(context: vscode.ExtensionContext): Promise<void> {
  const root = context.extensionPath;
  const script = path.join(root, 'scripts', 'build-vsix.mjs');
  try {
    await fs.access(script);
  } catch {
    throw new Error(
      'The VSIX build script was not found in this installation. Run the command from the SpecFlow development host.',
    );
  }

  const channel = vscode.window.createOutputChannel('SpecFlow VSIX');
  channel.show(true);
  const args = [script];
  const configured = vscode.workspace.getConfiguration('specflow').get<string>('vsix.outputDir', '').trim();
  if (configured) {
    const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? root;
    args.push('--out', path.isAbsolute(configured) ? configured : path.join(base, configured));
  }

  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'SpecFlow: building VSIX package…' },
    () =>
      new Promise<{ code: number; outPath?: string }>((resolve, reject) => {
        const child = spawn(process.execPath, args, { cwd: root });
        let pending = '';
        let outPath: string | undefined;
        const onData = (chunk: Buffer): void => {
          pending += chunk.toString('utf8');
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? '';
          for (const line of lines) {
            if (!line) {
              continue;
            }
            if (line.startsWith('VSIX_OUTPUT=')) {
              outPath = line.slice('VSIX_OUTPUT='.length).trim();
            } else {
              channel.appendLine(line);
            }
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('error', reject);
        child.on('close', (code) => {
          if (pending.trim()) {
            channel.appendLine(pending.trim());
          }
          resolve({ code: code ?? 1, outPath });
        });
      }),
  );

  if (result.code !== 0 || !result.outPath) {
    channel.show(true);
    throw new Error(
      `VSIX build failed (exit code ${result.code}). See the "SpecFlow VSIX" output channel for details.`,
    );
  }
  const action = await vscode.window.showInformationMessage(`VSIX built: ${result.outPath}`, 'Reveal in Folder');
  if (action === 'Reveal in Folder') {
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(result.outPath));
  }
}

interface SpecKitSetupPlan {
  needsCli: boolean;
  actionLabel: string;
  detail: string;
}

function setupPlan(report: Pick<DoctorReport, 'cliAvailable' | 'uvAvailable'>): SpecKitSetupPlan {
  const needsCli = !report.cliAvailable;
  const needsUv = needsCli && !report.uvAvailable;
  const actionLabel = needsUv ? 'Install uv & Initialize' : needsCli ? 'Install & Initialize' : 'Initialize';
  const lines: string[] = [];
  if (needsUv) {
    lines.push(
      'uv was not found. SpecFlow will install uv from https://docs.astral.sh/uv/ with:',
      `  ${uvInstallCommand().display}`,
      'Then it will run:',
      `  ${UV_INSTALL_HINT}`,
      `  ${INIT_HINT}`,
    );
  } else if (needsCli) {
    lines.push('The Spec Kit CLI is not installed yet. SpecFlow will run:', `  ${UV_INSTALL_HINT}`, `  ${INIT_HINT}`);
  } else {
    lines.push(`This runs: ${INIT_HINT}`);
  }
  return { needsCli, actionLabel, detail: lines.join('\n') };
}

async function confirmSpecKitSetup(
  projectRoot: string,
  report: Pick<DoctorReport, 'cliAvailable' | 'uvAvailable'>,
): Promise<boolean> {
  const plan = setupPlan(report);
  const confirm = await vscode.window.showWarningMessage(
    `Initialize Spec Kit in ${projectRoot}?`,
    { modal: true, detail: plan.detail },
    plan.actionLabel,
  );
  return confirm === plan.actionLabel;
}

async function initializeSpecKit(
  service: SpecFlowService,
  projectRoot: string,
  report: Pick<DoctorReport, 'cliAvailable'>,
): Promise<void> {
  const channel = vscode.window.createOutputChannel('SpecFlow Init');
  channel.show(true);
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'SpecFlow: setting up Spec Kit', cancellable: true },
      async (progress, token) => {
        await runSpecKitInit({ projectRoot, cliAvailable: report.cliAvailable, channel, token, progress });
      },
    );
    await service.refresh();
    if (!(await isSpecKitInstalled(projectRoot))) {
      channel.appendLine('[specflow] Initialization finished, but no spec-kit command files were detected.');
      void vscode.window.showWarningMessage(
        'Spec Kit init finished, but SpecFlow could not detect spec-kit command files. Check the "SpecFlow Init" output channel.',
      );
      return;
    }
    const action = await vscode.window.showInformationMessage(
      `Spec Kit is ready in ${path.basename(projectRoot)}. Commit the new .specify/ and .github/ files so new worktrees include them.`,
      'New Requirement',
      'Show Output',
    );
    if (action === 'New Requirement') {
      await vscode.commands.executeCommand('specflow.newRequirement');
    } else if (action === 'Show Output') {
      channel.show(true);
    }
  } catch (error) {
    channel.show(true);
    throw error;
  }
}

function wrap(task: (...args: unknown[]) => Promise<void>): (...args: unknown[]) => Promise<void> {
  return async (...args: unknown[]) => {
    try {
      await task(...args);
    } catch (error) {
      void vscode.window.showErrorMessage(`SpecFlow: ${toErrorMessage(error)}`);
    }
  };
}

export function registerCommands(
  context: vscode.ExtensionContext,
  service: SpecFlowService,
  tree: FeaturesTreeProvider,
  panels: FeaturePanels,
  projects: ProjectStore,
): void {
  const register = (id: string, task: (...args: unknown[]) => Promise<void>): void => {
    context.subscriptions.push(vscode.commands.registerCommand(id, wrap(task)));
  };

  register('specflow.refresh', async () => {
    await service.refresh();
    tree.refresh();
  });

  register('specflow.pruneWorktrees', async () => {
    await service.prune();
    tree.refresh();
  });

  register('specflow.selectProject', async () => {
    await selectProject(service, projects, panels);
  });

  register('specflow.newRequirement', async () => {
    const projectRoot = await pickProjectRoot(service, projects, panels);
    const sourceChoice = await vscode.window.showQuickPick(
      [
        {
          label: '$(edit) Write a requirement',
          description: 'Describe the requirement manually',
          value: 'manual' as const,
        },
        {
          label: '$(link-external) Import from GitHub or GitLab issue',
          description: 'Paste an issue URL and use its title and description',
          value: 'issue' as const,
        },
      ],
      { placeHolder: 'How do you want to start the requirement?', ignoreFocusOut: true },
    );
    if (!sourceChoice) {
      return;
    }

    let input: string | undefined;
    if (sourceChoice.value === 'issue') {
      input = await vscode.window.showInputBox({
        prompt: 'Paste a GitHub or GitLab issue URL',
        placeHolder: 'https://github.com/owner/repo/issues/123 or https://gitlab.com/group/project/-/issues/123',
        ignoreFocusOut: true,
        validateInput: (value) => {
          if (!value.trim()) {
            return 'Paste a GitHub or GitLab issue URL.';
          }
          try {
            parseIssueUrl(value);
            return undefined;
          } catch (error) {
            return toErrorMessage(error);
          }
        },
      });
    } else {
      input = await vscode.window.showInputBox({
        prompt: 'Describe the requirement',
        placeHolder: 'Add user authentication with email and password',
        ignoreFocusOut: true,
      });
    }
    if (!input?.trim()) {
      return;
    }

    const rawInput = input.trim();
    let description = rawInput;
    let suggestedSlug = slugify(description);
    let sourceIssue: FeatureSourceIssue | undefined;
    if (sourceChoice.value === 'issue' || looksLikeIssueUrl(rawInput)) {
      const parsed = parseIssueUrl(rawInput);
      const token = await issueAccessToken(parsed.provider);
      const issue = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `SpecFlow: loading ${parsed.label}…` },
        () => fetchIssue(parsed, { token }),
      );
      description = formatIssueBrief(issue);
      suggestedSlug = slugify(issue.title);
      sourceIssue = featureSourceFromIssue(issue);
    }

    const slug = await vscode.window.showInputBox({
      prompt: sourceIssue
        ? 'Short name for the spec directory (from the linked issue)'
        : 'Short name for the spec directory',
      value: suggestedSlug,
      ignoreFocusOut: true,
    });
    if (!slug) {
      return;
    }

    const mode = await vscode.window.showQuickPick(
      [
        { label: 'Create a new branch', value: false },
        { label: 'Attach an existing branch', value: true },
      ],
      { placeHolder: 'Branch setup' },
    );
    if (!mode) {
      return;
    }

    const number = await service.previewNumber(projectRoot);
    const prefix = vscode.workspace.getConfiguration('specflow').get<string>('git.branchPrefix', '');
    let branch = `${prefix}${pad(number)}-${slug}`;
    let baseRef = (await currentBranch(projectRoot)) ?? 'main';

    if (mode.value) {
      const branches = await service.availableBranches(projectRoot);
      const picked = await vscode.window.showQuickPick(branches, { placeHolder: 'Select the existing branch' });
      if (!picked) {
        return;
      }
      branch = picked;
      baseRef = picked;
    } else {
      const branchInput = await vscode.window.showInputBox({
        prompt: 'New branch name',
        value: branch,
        ignoreFocusOut: true,
      });
      if (!branchInput) {
        return;
      }
      branch = branchInput;
      const bases = await service.availableBranches(projectRoot);
      const defaultBase = await service.defaultBaseRef(projectRoot);
      const picked = await vscode.window.showQuickPick([defaultBase, ...bases.filter((item) => item !== defaultBase)], {
        placeHolder: `Create branch from (default: ${defaultBase})`,
      });
      if (picked) {
        baseRef = picked;
      }
    }

    const worktreePath = await service.worktreePathForSlug(projectRoot, pad(number), slug);
    const confirm = await vscode.window.showWarningMessage(
      `Create worktree for '${branch}' from '${baseRef}'?\n\n${worktreePath}`,
      { modal: true },
      'Create worktree',
    );
    if (confirm !== 'Create worktree') {
      return;
    }

    const feature = await service.createFeature({
      projectRoot,
      description,
      slug,
      branch,
      baseRef,
      attachExisting: mode.value,
      sourceIssue,
    });
    const start = await vscode.window.showInformationMessage(
      `Worktree ready for ${feature.branch}. Start the Specify stage?`,
      'Start Specify',
      'Later',
    );
    if (start === 'Start Specify') {
      await service.runStage(feature.id, 'specify');
    }
  });

  register('specflow.initProject', async () => {
    const projectRoot = await pickProjectRoot(service, projects, panels);
    const models = await service.modelClient.list();
    const report = await doctor({
      projectRoot,
      trusted: vscode.workspace.isTrusted,
      modelAvailable: models.length > 0,
    });
    if (report.initialized) {
      const action = await vscode.window.showInformationMessage(
        'Spec Kit is already initialized in this project.',
        'Re-run init',
        'Open Spec Kit files',
      );
      if (action === 'Re-run init') {
        const plan = setupPlan(report);
        if (plan.needsCli && !(await confirmSpecKitSetup(projectRoot, report))) {
          return;
        }
        await initializeSpecKit(service, projectRoot, report);
      } else if (action === 'Open Spec Kit files') {
        await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(path.join(projectRoot, '.specify')));
      }
      return;
    }

    const blocking = report.checks.filter((check) => !check.ok && (check.id === 'trust' || check.id === 'git'));
    if (!report.canInitialize || blocking.length > 0) {
      const detail = blocking.map((check) => `• ${check.label}: ${check.detail}`).join('\n');
      void vscode.window.showErrorMessage(`SpecFlow cannot initialize Spec Kit here.\n\n${detail}`);
      return;
    }

    const modelMissing = report.checks.some((check) => check.id === 'model' && !check.ok);
    if (modelMissing) {
      void vscode.window.showWarningMessage(
        'No Copilot model is available yet. You can initialize Spec Kit now, but stage execution will require a model.',
      );
    }

    if (!(await confirmSpecKitSetup(projectRoot, report))) {
      return;
    }
    await initializeSpecKit(service, projectRoot, report);
  });

  register('specflow.openFeature', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await panels.show(feature.id);
    }
  });

  register('specflow.showChanges', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await panels.showChanges(feature.id);
    }
  });

  register('specflow.runStage', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await service.runStage(feature.id);
    }
  });

  register('specflow.approveStage', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await service.approveAndContinue(feature.id);
    }
  });

  register('specflow.requestChanges', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (!feature) {
      return;
    }
    const feedback = await vscode.window.showInputBox({
      prompt: 'Describe the changes requested',
      ignoreFocusOut: true,
    });
    if (feedback) {
      await service.requestChanges(feature.id, feedback);
    }
  });

  register('specflow.rerunStage', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await service.rerunStage(feature.id);
    }
  });

  register('specflow.openArtifact', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await panels.openArtifact(feature.id);
    }
  });

  register('specflow.openWorktree', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(feature.worktreePath), true);
    }
  });

  register('specflow.removeWorktree', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await service.removeFeatureWorktree(feature.id);
    }
  });

  register('specflow.deleteRequirement', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (!feature) {
      return;
    }
    const deleted = await service.deleteFeature(feature.id);
    if (deleted) {
      panels.close(feature.id);
      tree.refresh();
    }
  });

  register('specflow.archiveFeature', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await service.archiveFeature(feature.id);
    }
  });

  register('specflow.selectModel', async (...args: unknown[]) => {
    const id = featureIdFromArg(args);
    await service.selectModel(id);
  });

  register('specflow.cancelRun', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await service.cancelRun(feature.id);
    }
  });

  register('specflow.showRunLog', async (...args: unknown[]) => {
    const feature = await pickFeature(service, featureIdFromArg(args));
    if (feature) {
      await service.showRunLog(feature.id);
    }
  });

  register('specflow.buildVsix', async () => {
    await buildVsix(context);
  });
}
