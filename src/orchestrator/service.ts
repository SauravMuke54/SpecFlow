import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ModelClient } from '../agent/modelClient';
import { isSensitivePath, relativeTo, resolveInside } from '../agent/sandbox';
import { collectFeatureChanges } from '../git/changes';
import {
  attachWorktree,
  branchExists,
  createWorktree,
  currentBranch,
  deleteBranch,
  isBranchCheckedOut,
  listBranches,
  listWorktrees,
  primaryWorktreeRoot,
  pruneWorktrees,
  removeWorktree,
  repoTopLevel,
  resolveCommit,
  statusPorcelain,
} from '../git/gitCli';
import { preflightCreate } from '../git/preflight';
import { provisionSpecKit } from '../speckit/provision';
import { STAGE_DEFINITIONS } from '../stages/definitions';
import { StageEngine } from '../stages/engine';
import { nextRequiredStage } from '../stages/flow';
import { validateArtifacts } from '../stages/gates';
import { Registry } from '../state/registry';
import { RunStore } from '../state/runStore';
import type { FeatureCreateInput, FeatureRecord, FeatureSourceIssue, RunEvent, StageId } from '../types';
import type { ArtifactPreview, FeatureChangesPayload } from '../ui/messages';
import { KeyedMutex } from '../util/lock';
import type { Logger } from '../util/logger';
import { findDiscrepancies, type ReconcileReport } from './reconcile';

export interface CreateFeatureInput {
  projectRoot: string;
  description: string;
  slug: string;
  branch: string;
  baseRef: string;
  attachExisting?: boolean;
  sourceIssue?: FeatureSourceIssue;
}

function config() {
  return vscode.workspace.getConfiguration('specflow');
}

function padNumber(value: number): string {
  return String(value).padStart(3, '0');
}

export class SpecFlowService {
  readonly logger: Logger;
  readonly modelClient: ModelClient;

  private activeRepoRoot: string;
  private activeRegistry: Registry;
  private activeRunStore: RunStore;
  private stageEngine: StageEngine;
  private readonly locks = new KeyedMutex();
  private readonly activeRuns = new Map<string, vscode.CancellationTokenSource>();
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private readonly registryCache = new Map<string, FeatureRecord>();

  readonly onDidChange = this.changeEmitter.event;

  constructor(repoRoot: string, logger: Logger) {
    this.logger = logger;
    this.activeRepoRoot = repoRoot;
    this.activeRegistry = new Registry(repoRoot, logger);
    this.activeRunStore = new RunStore(repoRoot);
    this.modelClient = new ModelClient(logger);
    this.stageEngine = this.createStageEngine();
  }

  get repoRoot(): string {
    return this.activeRepoRoot;
  }

  get registry(): Registry {
    return this.activeRegistry;
  }

  get runStore(): RunStore {
    return this.activeRunStore;
  }

  private createStageEngine(): StageEngine {
    const registry = this.activeRegistry;
    const runStore = this.activeRunStore;
    return new StageEngine({
      registry,
      runStore,
      modelClient: this.modelClient,
      logger: this.logger,
      get config() {
        const cfg = config();
        return {
          autoCommit: cfg.get<'off' | 'stage' | 'task'>('git.autoCommit', 'stage'),
          commandApproval: cfg.get<'always' | 'allowlist' | 'never'>('tools.commandApproval', 'always'),
          commandAllowlist: cfg.get<string[]>('tools.commandAllowlist', []),
          retainRuns: cfg.get<number>('state.retainRuns', 30),
          contextMaxFiles: cfg.get<number>('context.maxFiles', 40),
        };
      },
      worktreePath: (featureId) => {
        const feature = this.registryCache.get(featureId);
        return feature?.worktreePath ?? path.join(this.activeRepoRoot, '.specflow-missing-worktree');
      },
      onEvent: (featureId, event) => this.handleEvent(featureId, event),
    });
  }

  /**
   * Switches SpecFlow to another git repository (a project root or any folder
   * inside it). State and run logs for the newly selected repository are read
   * from its own `<git-common-dir>/specflow/` directory.
   */
  async switchProject(projectRoot: string): Promise<string> {
    if (this.activeRuns.size > 0) {
      throw new Error('Wait for running stages to finish before switching projects.');
    }
    const resolved = await primaryWorktreeRoot(projectRoot).catch(() => {
      throw new Error(
        `Not a git repository: ${projectRoot}. Choose a git project (or a folder inside one) to track with SpecFlow.`,
      );
    });
    if (path.resolve(resolved) !== path.resolve(this.activeRepoRoot)) {
      this.activeRepoRoot = resolved;
      this.activeRegistry = new Registry(resolved, this.logger);
      this.activeRunStore = new RunStore(resolved);
      this.registryCache.clear();
      this.stageEngine = this.createStageEngine();
      this.logger.info(`Switched SpecFlow project to ${resolved}`);
    }
    await this.refresh();
    return resolved;
  }

  private async refreshCache(): Promise<void> {
    const features = await this.registry.listFeatures();
    this.registryCache.clear();
    for (const feature of features) {
      this.registryCache.set(feature.id, feature);
    }
  }

  private handleEvent(featureId: string, event: RunEvent): void {
    if (event.type === 'stage_started' || event.type === 'error') {
      this.logger.info(`${featureId}: ${event.type}`);
    }
    this.changeEmitter.fire();
  }

  private notify(): void {
    this.changeEmitter.fire();
  }

  async refresh(): Promise<FeatureRecord[]> {
    await this.reconcile();
    await this.refreshCache();
    this.notify();
    return this.registry.listFeatures();
  }

  /** Reconcile the registry cache with git worktrees. Safe to call on activation. */
  async reconcile(): Promise<ReconcileReport> {
    const features = await this.registry.listFeatures();
    const roots = new Set([this.repoRoot, ...features.map((feature) => feature.projectRoot)]);
    const worktrees: Awaited<ReturnType<typeof listWorktrees>> = [];
    const seen = new Set<string>();
    for (const root of roots) {
      try {
        for (const worktree of await listWorktrees(root)) {
          const key = path.resolve(worktree.path);
          if (!seen.has(key)) {
            seen.add(key);
            worktrees.push(worktree);
          }
        }
      } catch (error) {
        this.logger.warn(`Could not list worktrees for ${root}: ${String(error)}`);
      }
    }

    const report = await findDiscrepancies(features, worktrees);
    for (const feature of report.missing) {
      if (!feature.worktreeMissing) {
        await this.registry.mutate(feature.id, (item) => {
          item.worktreeMissing = true;
        });
      }
      this.logger.warn(`Registered worktree is missing: ${feature.worktreePath}`);
    }
    for (const feature of features) {
      if (feature.worktreeMissing && !report.missing.some((item) => item.id === feature.id)) {
        await this.registry.mutate(feature.id, (item) => {
          item.worktreeMissing = false;
        });
      }
    }
    return report;
  }

  async prune(): Promise<void> {
    const report = await this.reconcile();
    const options: Array<{ label: string; detail: string; action: 'stale' | 'orphans' }> = [];
    if (report.missing.length > 0) {
      options.push({
        label: `Remove ${report.missing.length} stale registry entr${report.missing.length === 1 ? 'y' : 'ies'}`,
        detail: 'The registered worktree no longer exists. Branch and run logs are left untouched.',
        action: 'stale',
      });
    }
    const importable = await this.findImportableOrphans(report);
    if (importable.length > 0) {
      options.push({
        label: `Import ${importable.length} unregistered worktree${importable.length === 1 ? '' : 's'}`,
        detail: 'Register worktrees that have a specs/ directory but no registry entry.',
        action: 'orphans',
      });
    }
    if (options.length === 0) {
      void vscode.window.showInformationMessage('SpecFlow: registry and worktrees are in sync.');
      this.notify();
      return;
    }
    options.push({ label: 'Do nothing', detail: '', action: 'stale' });
    const picked = await vscode.window.showQuickPick(options, { placeHolder: 'Reconcile worktrees' });
    if (!picked || picked.label === 'Do nothing') {
      return;
    }
    if (picked.action === 'stale') {
      const confirm = await vscode.window.showWarningMessage(
        `Remove ${report.missing.length} registry entr${report.missing.length === 1 ? 'y' : 'ies'} for missing worktrees?`,
        { modal: true },
        'Remove entries',
      );
      if (confirm !== 'Remove entries') {
        return;
      }
      for (const feature of report.missing) {
        await this.registry.remove(feature.id);
        this.registryCache.delete(feature.id);
      }
      this.logger.info(`Removed ${report.missing.length} stale registry entries`);
    } else {
      let imported = 0;
      for (const candidate of importable) {
        try {
          await this.registry.addFeature(candidate.input, candidate.modelId);
          imported++;
        } catch (error) {
          this.logger.warn(`Could not import worktree ${candidate.input.worktreePath}: ${String(error)}`);
        }
      }
      void vscode.window.showInformationMessage(`Imported ${imported} worktree${imported === 1 ? '' : 's'}.`);
    }
    this.notify();
  }

  private async findImportableOrphans(
    report: ReconcileReport,
  ): Promise<Array<{ input: FeatureCreateInput; modelId: string }>> {
    let modelId = '';
    if (report.orphans.length > 0) {
      try {
        modelId = (await this.modelClient.select()).id;
      } catch (error) {
        this.logger.warn(`Cannot import orphans without a language model: ${String(error)}`);
      }
    }
    const results: Array<{ input: FeatureCreateInput; modelId: string }> = [];
    for (const worktree of report.orphans) {
      let entries: string[];
      try {
        entries = await fs
          .readdir(path.join(worktree.path, 'specs'), { withFileTypes: true })
          .then((items) => items.filter((item) => item.isDirectory()).map((item) => item.name));
      } catch {
        continue;
      }
      for (const entry of entries) {
        const match = /^(\d{3,})-(.+)$/.exec(entry);
        if (!match) {
          continue;
        }
        const specFile = path.join(worktree.path, 'specs', entry, 'spec.md');
        let description = `Imported from worktree ${worktree.path}`;
        try {
          const text = await fs.readFile(specFile, 'utf8');
          const heading = /^#\s+(.+)$/m.exec(text);
          description = heading?.[1]?.trim() ?? description;
        } catch {
          // A spec.md is not mandatory for an orphan to be importable.
        }
        results.push({
          input: {
            projectRoot: this.repoRoot,
            title: description.slice(0, 120),
            description,
            slug: match[2],
            branch: worktree.branch ?? '',
            baseRef: worktree.branch ?? this.repoRoot,
            baseSha: worktree.head,
            worktreePath: worktree.path,
            specDir: `specs/${entry}`,
            number: Number(match[1]),
          },
          modelId,
        });
        break;
      }
    }
    return results;
  }

  async defaultBaseRef(projectRoot: string): Promise<string> {
    const configured = config().get<string>('git.baseBranch', '');
    if (configured) {
      return configured;
    }
    return (await currentBranch(projectRoot)) ?? 'main';
  }

  async availableBranches(projectRoot: string): Promise<string[]> {
    return listBranches(projectRoot);
  }

  private async specDirectories(repoRoot: string): Promise<string[]> {
    const worktrees = await listWorktrees(repoRoot);
    return [path.join(repoRoot, 'specs'), ...worktrees.map((worktree) => path.join(worktree.path, 'specs'))];
  }

  async previewNumber(projectRoot: string): Promise<number> {
    const repoRoot = await repoTopLevel(projectRoot);
    return this.registry.peekNumber(await this.specDirectories(repoRoot));
  }

  async worktreePathForSlug(projectRoot: string, prefix: string, slug: string): Promise<string> {
    const repoRoot = await repoTopLevel(projectRoot);
    const configured = config().get<string>('git.worktreeRoot', '');
    const base = configured
      ? path.resolve(configured)
      : path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}-worktrees`);
    return path.join(base, `${prefix}-${slug}`);
  }

  /** Defence in depth: the extension is disabled in restricted mode, but never act on untrusted folders. */
  private assertTrusted(): void {
    if (!vscode.workspace.isTrusted) {
      throw new Error('SpecFlow requires a trusted workspace. Trust this folder and try again.');
    }
  }

  async createFeature(input: CreateFeatureInput): Promise<FeatureRecord> {
    this.assertTrusted();
    const repoRoot = await repoTopLevel(input.projectRoot);
    const prefix = padNumber(await this.registry.allocateNumber(await this.specDirectories(repoRoot)));
    const specDir = `specs/${prefix}-${input.slug}`;
    const worktreePath = await this.worktreePathForSlug(input.projectRoot, prefix, input.slug);

    const check = await preflightCreate({
      projectRoot: repoRoot,
      branch: input.branch,
      baseRef: input.baseRef,
      worktreePath,
      allowExistingBranch: input.attachExisting,
    });
    if (!check.ok) {
      throw new Error(check.errors.join('\n'));
    }
    if (check.warnings.length > 0) {
      this.logger.warn(check.warnings.join('\n'));
      void vscode.window.showWarningMessage(check.warnings.join(' '));
    }

    if (input.attachExisting) {
      await attachWorktree(repoRoot, worktreePath, input.branch);
    } else {
      await createWorktree(repoRoot, worktreePath, input.branch, input.baseRef);
    }

    try {
      const provisioned = await provisionSpecKit(repoRoot, worktreePath);
      if (provisioned.copied.length > 0) {
        this.logger.info(`Copied ${provisioned.copied.length} Spec Kit file(s) into new worktree ${worktreePath}`);
      }
    } catch (error) {
      this.logger.warn(`Could not copy Spec Kit files into ${worktreePath}: ${String(error)}`);
    }

    const createInput: FeatureCreateInput = {
      projectRoot: repoRoot,
      title: input.description.split(/\r?\n/)[0].slice(0, 120),
      description: input.description,
      slug: input.slug,
      branch: input.branch,
      baseRef: input.baseRef,
      baseSha: check.baseSha ?? '',
      worktreePath,
      specDir,
      number: Number(prefix),
      sourceIssue: input.sourceIssue,
    };
    const model = await this.modelClient.select();
    const feature = await this.registry.addFeature(createInput, model.id);
    this.registryCache.set(feature.id, feature);

    const openMode = config().get<'addToWorkspace' | 'newWindow' | 'none'>('worktree.openMode', 'addToWorkspace');
    if (openMode === 'addToWorkspace') {
      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length > 0 && !folders.some((folder) => folder.uri.fsPath === worktreePath)) {
        vscode.workspace.updateWorkspaceFolders(folders.length, 0, { uri: vscode.Uri.file(worktreePath) });
      }
    } else if (openMode === 'newWindow') {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(worktreePath), true);
    }

    this.notify();
    void vscode.window.showInformationMessage(`Created worktree for ${input.branch}`);
    return feature;
  }

  recommendedNext(feature: FeatureRecord): StageId | undefined {
    return nextRequiredStage(feature);
  }

  async runStage(featureId: string, requested?: StageId, feedback?: string): Promise<void> {
    this.assertTrusted();
    return this.locks.run(featureId, async () => {
      await this.refreshCache();
      const feature = await this.registry.getFeature(featureId);
      if (!feature) {
        throw new Error(`Unknown feature: ${featureId}`);
      }
      const stage = requested ?? this.recommendedNext(feature);
      if (!stage) {
        void vscode.window.showInformationMessage('All required stages are approved.');
        return;
      }
      if (!Object.hasOwn(STAGE_DEFINITIONS, stage)) {
        throw new Error(`Unknown stage: ${String(stage)}`);
      }
      const source = new vscode.CancellationTokenSource();
      this.activeRuns.set(featureId, source);
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `SpecFlow: ${STAGE_DEFINITIONS[stage].label}`,
            cancellable: true,
          },
          async (_progress, token) => {
            const link = new vscode.CancellationTokenSource();
            const subscriptions = [
              token.onCancellationRequested(() => link.cancel()),
              source.token.onCancellationRequested(() => link.cancel()),
            ];
            const result = await this.stageEngine.run({
              featureId,
              stage,
              args: feature.description,
              feedback,
              token: link.token,
            });
            if (result.gate.ok) {
              this.logger.info(`Stage ${stage} ready for review: ${result.loop.summary ?? ''}`);
            } else {
              void vscode.window.showErrorMessage(`SpecFlow ${stage} needs attention: ${result.gate.reason}`);
            }
            for (const subscription of subscriptions) {
              subscription.dispose();
            }
            link.dispose();
          },
        );
      } finally {
        source.dispose();
        this.activeRuns.delete(featureId);
        await this.refreshCache();
        this.notify();
      }
    });
  }

  async cancelRun(featureId: string): Promise<void> {
    this.activeRuns.get(featureId)?.cancel();
  }

  async approveAndContinue(featureId: string): Promise<void> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    const stage = (Object.keys(STAGE_DEFINITIONS) as StageId[]).find(
      (id) => feature.stages[id].status === 'awaiting_review',
    );
    if (!stage) {
      void vscode.window.showWarningMessage('This feature has no stage awaiting review.');
      return;
    }
    const gate = await validateArtifacts(STAGE_DEFINITIONS[stage], feature, feature.worktreePath);
    if (!gate.ok) {
      void vscode.window.showErrorMessage(`Cannot approve: ${gate.reason}`);
      return;
    }
    const lastRunId = feature.stages[stage].lastRunId;
    await this.registry.mutate(featureId, (item) => {
      item.stages[stage].status = 'approved';
      item.stages[stage].approvedAt = new Date().toISOString();
      item.stages[stage].error = undefined;
      for (const later of Object.keys(STAGE_DEFINITIONS) as StageId[]) {
        if (later === stage) {
          continue;
        }
        const index = Object.keys(STAGE_DEFINITIONS).indexOf(later);
        const currentIndex = Object.keys(STAGE_DEFINITIONS).indexOf(stage);
        if (index > currentIndex && item.stages[later].status === 'approved') {
          item.stages[later].status = 'stale';
        }
      }
    });
    if (lastRunId) {
      await this.runStore.append(featureId, lastRunId, {
        ts: new Date().toISOString(),
        type: 'stage_approved',
        stage,
      });
    }
    this.notify();

    const updated = await this.registry.getFeature(featureId);
    const next = updated ? this.recommendedNext(updated) : undefined;
    if (next) {
      const answer = await vscode.window.showInformationMessage(
        `${STAGE_DEFINITIONS[stage].label} approved. Continue with ${STAGE_DEFINITIONS[next].label}?`,
        'Continue',
        'Later',
      );
      if (answer === 'Continue') {
        await this.runStage(featureId, next);
      }
    }
  }

  async requestChanges(featureId: string, feedback: string): Promise<void> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    const stage = (Object.keys(STAGE_DEFINITIONS) as StageId[]).find(
      (id) => feature.stages[id].status === 'awaiting_review' || feature.stages[id].status === 'changes_requested',
    );
    if (!stage) {
      void vscode.window.showWarningMessage('No reviewed stage to revise.');
      return;
    }
    await this.registry.setStageStatus(featureId, stage, 'changes_requested');
    await this.runStage(featureId, stage, feedback);
  }

  async rerunStage(featureId: string, stage?: StageId): Promise<void> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    const target = stage ?? (await this.pickStage(feature));
    if (target) {
      await this.runStage(featureId, target);
    }
  }

  private async pickStage(feature: FeatureRecord): Promise<StageId | undefined> {
    const items = (Object.keys(STAGE_DEFINITIONS) as StageId[]).map((id) => ({
      label: STAGE_DEFINITIONS[id].label,
      description: feature.stages[id].status,
      id,
    }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Select a stage to run' });
    return picked?.id;
  }

  /** Lists the artifacts the feature produces across all stages, in stage order. */
  async listArtifacts(feature: FeatureRecord): Promise<Array<{ path: string; label: string; exists: boolean }>> {
    const seen = new Set<string>();
    const items: Array<{ path: string; label: string; exists: boolean }> = [];
    const add = async (relative: string, label: string): Promise<void> => {
      const key = relative.split(path.sep).join('/');
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      let exists = false;
      try {
        exists = (await fs.stat(await resolveInside(feature.worktreePath, relative))).isFile();
      } catch {
        exists = false;
      }
      items.push({ path: key, label, exists });
    };
    for (const id of Object.keys(STAGE_DEFINITIONS) as StageId[]) {
      for (const produce of STAGE_DEFINITIONS[id].produces) {
        if (produce === 'checklists') {
          const directory = path.join(feature.worktreePath, feature.specDir, 'checklists');
          try {
            const entries = (await fs.readdir(directory, { withFileTypes: true }))
              .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
              .sort((a, b) => a.name.localeCompare(b.name));
            for (const entry of entries) {
              await add(path.join(feature.specDir, 'checklists', entry.name), entry.name);
            }
          } catch {
            // Checklists are optional and may not exist yet.
          }
          continue;
        }
        const relative = produce.startsWith('.specify/') ? produce : path.join(feature.specDir, produce);
        await add(relative, path.basename(produce));
      }
    }
    return items;
  }

  /**
   * Resolves a feature artifact to a canonical file path inside the worktree.
   * Rejects paths that escape the worktree (including through symlinks),
   * sensitive files, and anything that is not a regular file.
   */
  private async resolveArtifact(feature: FeatureRecord, artifact: string, action: string): Promise<string> {
    const absolute = await resolveInside(feature.worktreePath, artifact);
    if (isSensitivePath(absolute, feature.worktreePath)) {
      throw new Error(`Refusing to ${action} a sensitive file: ${artifact}`);
    }
    const stat = await fs.stat(absolute);
    if (!stat.isFile()) {
      throw new Error(`Not a file: ${artifact}`);
    }
    return absolute;
  }

  /** Reads a spec-kit artifact from the feature worktree for the in-extension preview. */
  async readArtifact(featureId: string, artifact: string): Promise<ArtifactPreview | undefined> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      return undefined;
    }
    const absolute = await this.resolveArtifact(feature, artifact, 'preview');
    const stat = await fs.stat(absolute);
    const maxBytes = 2 * 1024 * 1024;
    if (stat.size > maxBytes) {
      throw new Error(`${artifact} is too large to preview (${Math.round(stat.size / 1024)} KB).`);
    }
    const content = await fs.readFile(absolute, 'utf8');
    const relative = (await relativeTo(feature.worktreePath, absolute)).split(path.sep).join('/');
    return {
      path: relative,
      title: path.basename(absolute),
      content,
      markdown: /\.(md|markdown)$/i.test(absolute),
    };
  }

  /**
   * Returns the git change history for a requirement: commits since its base,
   * uncommitted changes, and a diff of everything (or of one selected commit).
   */
  async getFeatureChanges(featureId: string, commit?: string): Promise<FeatureChangesPayload> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      throw new Error(`Unknown feature: ${featureId}`);
    }
    return collectFeatureChanges({
      worktreePath: feature.worktreePath,
      branch: feature.branch,
      baseRef: feature.baseRef,
      baseSha: feature.baseSha,
      commit,
    });
  }

  /** Lets the user pick an existing artifact of the feature to open in the editor. */
  async pickArtifact(feature: FeatureRecord, placeHolder = 'Open artifact'): Promise<string | undefined> {
    const artifacts = (await this.listArtifacts(feature)).filter((item) => item.exists);
    if (artifacts.length === 0) {
      void vscode.window.showWarningMessage('No artifacts have been produced yet. Run a stage first.');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      artifacts.map((item) => ({ label: item.label, description: item.path, value: item.path })),
      { placeHolder },
    );
    return picked?.value;
  }

  async openArtifact(featureId: string, artifact?: string): Promise<void> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    const relative = artifact ?? (await this.pickArtifact(feature, 'Open artifact in editor'));
    if (!relative) {
      return;
    }
    const target = await this.resolveArtifact(feature, relative, 'open');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
    await vscode.window.showTextDocument(document);
  }

  async showRunLog(featureId: string): Promise<void> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    const stage = (Object.keys(STAGE_DEFINITIONS) as StageId[]).find((id) => feature.stages[id].lastRunId);
    const runId = stage ? feature.stages[stage].lastRunId : undefined;
    const events = runId ? await this.runStore.read(featureId, runId) : [];
    const document = await vscode.workspace.openTextDocument({
      language: 'jsonl',
      content: events.map((event) => JSON.stringify(event)).join('\n') || 'No run log yet.',
    });
    await vscode.window.showTextDocument(document);
  }

  async removeFeatureWorktree(featureId: string): Promise<void> {
    const feature = await this.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    const dirty = await statusPorcelain(feature.worktreePath);
    const answer = await vscode.window.showWarningMessage(
      `Remove worktree ${feature.worktreePath}? Branch '${feature.branch}' is kept unless you delete it separately.`,
      { modal: true },
      dirty.length > 0 ? 'Discard changes and remove' : 'Remove',
    );
    if (!answer) {
      return;
    }
    const repoRoot = await repoTopLevel(feature.projectRoot);
    await removeWorktree(repoRoot, feature.worktreePath, dirty.length > 0);
    const folders = vscode.workspace.workspaceFolders ?? [];
    const index = folders.findIndex((folder) => folder.uri.fsPath === feature.worktreePath);
    if (index >= 0) {
      vscode.workspace.updateWorkspaceFolders(index, 1);
    }
    await this.registry.remove(featureId);
    this.registryCache.delete(featureId);
    this.notify();
  }

  /**
   * Deletes a requirement: removes its git worktree, deletes its feature branch
   * when it is not checked out anywhere else, and removes the registry entry,
   * run logs, and workspace folder. Returns true when the requirement existed
   * and was deleted.
   */
  async deleteFeature(featureId: string): Promise<boolean> {
    return this.locks.run(featureId, async () => {
      const feature = await this.registry.getFeature(featureId);
      if (!feature) {
        return false;
      }
      if (this.activeRuns.has(featureId)) {
        void vscode.window.showWarningMessage(
          'This requirement has a stage running. Cancel the run before deleting it.',
        );
        return false;
      }

      const canonical = async (target: string): Promise<string> => {
        try {
          return await fs.realpath(target);
        } catch {
          return path.resolve(target);
        }
      };
      const resolvedWorktree = await canonical(feature.worktreePath);
      let worktreeExists = false;
      let dirty = false;
      try {
        const stat = await fs.stat(resolvedWorktree);
        worktreeExists = stat.isDirectory();
        if (worktreeExists) {
          dirty = (await statusPorcelain(resolvedWorktree)).length > 0;
        }
      } catch {
        worktreeExists = false;
      }

      let repoRoot: string;
      try {
        repoRoot = await primaryWorktreeRoot(feature.projectRoot);
      } catch {
        repoRoot = await primaryWorktreeRoot(this.repoRoot);
      }

      const label = dirty ? 'Discard changes and delete' : 'Delete requirement';
      const detail = [
        `Requirement: ${String(feature.number).padStart(3, '0')}-${feature.slug}`,
        `Worktree: ${feature.worktreePath}${worktreeExists ? '' : ' (already missing)'}`,
        `Branch '${feature.branch}' will be deleted unless it is checked out in another worktree.`,
        dirty ? 'The worktree has uncommitted changes that will be lost.' : '',
        'This cannot be undone.',
      ]
        .filter(Boolean)
        .join('\n');
      const answer = await vscode.window.showWarningMessage(
        `Delete requirement "${feature.title}" and remove its worktree?`,
        { modal: true, detail },
        label,
      );
      if (answer !== label) {
        return false;
      }

      const worktrees = await listWorktrees(repoRoot).catch(() => []);
      let registeredPath: string | undefined;
      for (const worktree of worktrees) {
        if ((await canonical(worktree.path)) === resolvedWorktree) {
          registeredPath = worktree.path;
          break;
        }
      }
      if (worktreeExists) {
        if (!registeredPath) {
          throw new Error(
            `The worktree at ${feature.worktreePath} is not registered with git. Remove it manually or run "git worktree prune" first.`,
          );
        }
        await removeWorktree(repoRoot, registeredPath, dirty);
      } else if (registeredPath) {
        await pruneWorktrees(repoRoot);
      }

      const folders = vscode.workspace.workspaceFolders ?? [];
      for (let index = folders.length - 1; index >= 0; index--) {
        if ((await canonical(folders[index].uri.fsPath)) === resolvedWorktree) {
          vscode.workspace.updateWorkspaceFolders(index, 1);
        }
      }

      const remaining = await listWorktrees(repoRoot).catch(() => []);
      if (
        feature.branch &&
        (await branchExists(repoRoot, feature.branch)) &&
        !isBranchCheckedOut(remaining, feature.branch)
      ) {
        try {
          await deleteBranch(repoRoot, feature.branch, true);
        } catch (error) {
          this.logger.warn(`Could not delete branch ${feature.branch}: ${String(error)}`);
        }
      }

      await this.registry.remove(featureId);
      this.registryCache.delete(featureId);
      try {
        await this.runStore.removeFeature(featureId);
      } catch (error) {
        this.logger.warn(`Could not remove run logs for ${featureId}: ${String(error)}`);
      }
      this.logger.info(`Deleted requirement ${String(feature.number).padStart(3, '0')}-${feature.slug}`);
      this.notify();
      void vscode.window.showInformationMessage(
        `Deleted requirement ${String(feature.number).padStart(3, '0')}-${feature.slug} and removed its worktree.`,
      );
      return true;
    });
  }

  async archiveFeature(featureId: string): Promise<void> {
    await this.registry.mutate(featureId, (feature) => {
      feature.status = 'archived';
    });
    this.notify();
  }

  async selectModel(featureId?: string): Promise<void> {
    const models = await this.modelClient.list();
    if (models.length === 0) {
      void vscode.window.showErrorMessage('No Copilot language models are available.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      models.map((model) => ({ label: model.name, description: `${model.vendor} · ${model.id}`, id: model.id })),
      { placeHolder: 'Select Copilot model' },
    );
    if (!picked) {
      return;
    }
    if (featureId) {
      await this.registry.mutate(featureId, (feature) => {
        feature.model.default = picked.id;
      });
    } else {
      await config().update('model.default', picked.id, vscode.ConfigurationTarget.Global);
    }
    this.notify();
  }

  async verifyBase(projectRoot: string, baseRef: string): Promise<string | undefined> {
    return resolveCommit(projectRoot, baseRef);
  }

  dispose(): void {
    for (const source of this.activeRuns.values()) {
      source.cancel();
      source.dispose();
    }
    this.activeRuns.clear();
    this.changeEmitter.dispose();
  }
}
