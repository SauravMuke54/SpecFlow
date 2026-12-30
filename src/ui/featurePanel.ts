import * as vscode from 'vscode';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { SpecFlowService } from '../orchestrator/service';
import { isSpecKitInstalled } from '../speckit/locator';
import { STAGE_DEFINITIONS } from '../stages/definitions';
import { STAGE_IDS, FeatureRecord } from '../types';
import { toErrorMessage } from '../util/errors';
import type {
  FeatureDetailPayload,
  FeatureToHostMessage,
  HostToWebviewMessage,
  StageArtifactView,
  StageView,
  ToastMessage,
} from './messages';
import { renderWebviewShell, webviewRoots } from './webviewShell';

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function checklistArtifacts(feature: FeatureRecord): Promise<StageArtifactView[]> {
  const directory = path.join(feature.worktreePath, feature.specDir, 'checklists');
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((entry) => ({
        path: path.join(feature.specDir, 'checklists', entry.name),
        label: entry.name,
        exists: true,
      }));
  } catch {
    return [];
  }
}

function panelTitle(feature: FeatureRecord): string {
  const limit = 40;
  const title = feature.title.length > limit ? `${feature.title.slice(0, limit - 1)}…` : feature.title;
  return `SpecFlow · ${title}`;
}

export class FeaturePanels implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();
  private readonly selectedRun = new Map<string, string>();
  private readonly readyPanels = new Set<string>();
  private readonly pendingChanges = new Map<string, string | undefined>();
  private renderTimer?: NodeJS.Timeout;
  private disposed = false;
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly service: SpecFlowService,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.subscription = service.onDidChange(() => {
      if (this.disposed) {
        return;
      }
      if (this.renderTimer) {
        clearTimeout(this.renderTimer);
      }
      this.renderTimer = setTimeout(() => {
        this.renderTimer = undefined;
        for (const featureId of [...this.panels.keys()]) {
          void this.render(featureId);
        }
      }, 200);
    });
  }

  async show(featureId: string): Promise<void> {
    const feature = await this.service.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    let panel = this.panels.get(featureId);
    if (!panel) {
      panel = vscode.window.createWebviewPanel(
        'specflow.feature',
        panelTitle(feature),
        vscode.ViewColumn.Beside,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: webviewRoots(this.extensionUri),
        },
      );
      this.attach(panel, featureId);
      this.panels.set(featureId, panel);
    }
    panel.reveal(vscode.ViewColumn.Beside);
    await this.render(featureId);
  }

  /** Opens the feature panel and previews one of its artifacts inside the extension. */
  async openArtifact(featureId: string): Promise<void> {
    await this.show(featureId);
    await this.previewArtifact(featureId);
  }

  /** Opens the feature panel and shows its git change history and diff. */
  async showChanges(featureId: string): Promise<void> {
    await this.show(featureId);
    if (this.readyPanels.has(featureId)) {
      await this.sendChanges(featureId);
    } else {
      this.pendingChanges.set(featureId, undefined);
    }
  }

  private async sendChanges(featureId: string, commit?: string): Promise<void> {
    const payload = await this.service.getFeatureChanges(featureId, commit);
    const message: HostToWebviewMessage = { type: 'changes', payload };
    await this.panels.get(featureId)?.webview.postMessage(message);
  }

  private async previewArtifact(featureId: string, relative?: string): Promise<void> {
    const feature = await this.service.registry.getFeature(featureId);
    if (!feature) {
      return;
    }
    const target = relative ?? (await this.service.pickArtifact(feature, 'Preview artifact'));
    if (!target) {
      return;
    }
    const preview = await this.service.readArtifact(featureId, target);
    if (!preview) {
      return;
    }
    const message: HostToWebviewMessage = { type: 'preview', payload: preview };
    await this.panels.get(featureId)?.webview.postMessage(message);
  }

  serializer(): vscode.WebviewPanelSerializer {
    return {
      deserializeWebviewPanel: async (panel: vscode.WebviewPanel, state: unknown) => {
        const featureId = (state as { featureId?: string } | undefined)?.featureId;
        const feature = featureId ? await this.service.registry.getFeature(featureId) : undefined;
        if (!featureId || !feature) {
          panel.dispose();
          return;
        }
        this.attach(panel, featureId);
        this.panels.set(featureId, panel);
        panel.title = panelTitle(feature);
        await this.render(featureId);
      },
    };
  }

  private attach(panel: vscode.WebviewPanel, featureId: string): void {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: webviewRoots(this.extensionUri),
    };
    panel.webview.html = renderWebviewShell(panel.webview, this.extensionUri, 'feature', { featureId });
    panel.webview.onDidReceiveMessage((message: FeatureToHostMessage) => {
      void this.handleMessage(featureId, message);
    });
    panel.onDidDispose(() => {
      if (this.panels.get(featureId) === panel) {
        this.panels.delete(featureId);
        this.selectedRun.delete(featureId);
        this.readyPanels.delete(featureId);
        this.pendingChanges.delete(featureId);
      }
    });
  }

  private async toast(featureId: string, kind: ToastMessage['kind'], message: string): Promise<void> {
    const toast: ToastMessage = { type: 'toast', kind, message };
    await this.panels.get(featureId)?.webview.postMessage(toast);
  }

  private async buildPayload(featureId: string): Promise<FeatureDetailPayload | undefined> {
    const feature = await this.service.registry.getFeature(featureId);
    if (!feature) {
      return undefined;
    }

    const stages: StageView[] = [];
    for (const id of STAGE_IDS) {
      const definition = STAGE_DEFINITIONS[id];
      const state = feature.stages[id];
      const artifacts: StageArtifactView[] = [];
      for (const produce of definition.produces) {
        if (produce === 'checklists') {
          artifacts.push(...(await checklistArtifacts(feature)));
          continue;
        }
        const relative = produce.startsWith('.specify/')
          ? produce
          : path.join(feature.specDir, produce);
        artifacts.push({
          path: relative,
          label: path.basename(produce),
          exists: await fileExists(path.join(feature.worktreePath, relative)),
        });
      }
      stages.push({
        id,
        label: definition.label,
        description: definition.description,
        optional: definition.optional,
        status: state.status,
        error: state.error,
        approvedAt: state.approvedAt,
        artifacts,
      });
    }

    const runs = [...new Set([...feature.runs].reverse())];
    if (runs.length === 0) {
      const legacy = [...STAGE_IDS]
        .reverse()
        .map((id) => feature.stages[id].lastRunId)
        .find((value): value is string => Boolean(value));
      if (legacy) {
        runs.push(legacy);
      }
    }
    const requested = this.selectedRun.get(featureId);
    const runId = requested && runs.includes(requested) ? requested : runs[0];
    const events = runId ? await this.service.runStore.read(featureId, runId) : [];
    const config = vscode.workspace.getConfiguration('specflow');
    const model = feature.model.default || config.get<string>('model.default', '') || '';

    return { feature, stages, events, runs, runId, model, hasSpecKit: await isSpecKitInstalled(this.service.repoRoot) };
  }

  private async render(featureId: string): Promise<void> {
    const panel = this.panels.get(featureId);
    if (!panel) {
      return;
    }
    try {
      const payload = await this.buildPayload(featureId);
      if (!payload) {
        panel.dispose();
        return;
      }
      const title = panelTitle(payload.feature);
      if (panel.title !== title) {
        panel.title = title;
      }
      const message: HostToWebviewMessage = { type: 'state', payload };
      await panel.webview.postMessage(message);
    } catch (error) {
      const detail = toErrorMessage(error);
      await this.toast(featureId, 'error', detail);
    }
  }

  private async handleMessage(featureId: string, message: FeatureToHostMessage): Promise<void> {
    if (!message || typeof message !== 'object') {
      return;
    }
    try {
      switch (message.type) {
        case 'ready':
          this.readyPanels.add(featureId);
          await this.render(featureId);
          if (this.pendingChanges.has(featureId)) {
            const commit = this.pendingChanges.get(featureId);
            this.pendingChanges.delete(featureId);
            await this.sendChanges(featureId, commit);
          }
          break;
        case 'runNext':
          await this.service.runStage(featureId);
          break;
        case 'runStage':
          if (typeof message.stage === 'string' && (STAGE_IDS as readonly string[]).includes(message.stage)) {
            await this.service.runStage(featureId, message.stage);
          }
          break;
        case 'approve':
          await this.service.approveAndContinue(featureId);
          break;
        case 'requestChanges': {
          const feedback = await vscode.window.showInputBox({
            prompt: 'What should be changed?',
            placeHolder: 'Be specific so the next run can address it',
            ignoreFocusOut: true,
          });
          if (feedback?.trim()) {
            await this.service.requestChanges(featureId, feedback.trim());
          } else {
            await this.render(featureId);
          }
          break;
        }
        case 'rerun':
          await vscode.commands.executeCommand('specflow.rerunStage', featureId);
          break;
        case 'previewArtifact':
          await this.previewArtifact(featureId, typeof message.path === 'string' ? message.path : undefined);
          break;
        case 'openInEditor':
          if (typeof message.path === 'string') {
            await this.service.openArtifact(featureId, message.path);
          }
          break;
        case 'openExternal': {
          const href = typeof message.href === 'string' ? message.href.trim() : '';
          if (href.length <= 2048 && /^(https?:|mailto:)/i.test(href)) {
            await vscode.env.openExternal(vscode.Uri.parse(href));
          }
          break;
        }
        case 'initProject':
          await vscode.commands.executeCommand('specflow.initProject');
          break;
        case 'openWorktree':
          await vscode.commands.executeCommand('specflow.openWorktree', featureId);
          break;
        case 'showRunLog':
          await this.service.showRunLog(featureId);
          break;
        case 'showChanges':
          await this.sendChanges(featureId, typeof message.commit === 'string' ? message.commit : undefined);
          break;
        case 'cancel':
          await this.service.cancelRun(featureId);
          break;
        case 'archive':
          await this.service.archiveFeature(featureId);
          break;
        case 'deleteRequirement':
          await vscode.commands.executeCommand('specflow.deleteRequirement', featureId);
          break;
        case 'selectRun':
          if (typeof message.runId === 'string') {
            this.selectedRun.set(featureId, message.runId);
            await this.render(featureId);
          }
          break;
        case 'selectModel':
          await vscode.commands.executeCommand('specflow.selectModel', featureId);
          break;
      }
    } catch (error) {
      const detail = toErrorMessage(error);
      void vscode.window.showErrorMessage(`SpecFlow: ${detail}`);
      await this.toast(featureId, 'error', detail);
      await this.render(featureId);
    }
  }

  /** Closes the panel for one feature, for example after deleting the requirement. */
  close(featureId: string): void {
    const panel = this.panels.get(featureId);
    if (!panel) {
      return;
    }
    this.panels.delete(featureId);
    this.selectedRun.delete(featureId);
    this.readyPanels.delete(featureId);
    this.pendingChanges.delete(featureId);
    panel.dispose();
  }

  /** Closes every open feature panel, for example after switching projects. */
  closeAll(): void {
    for (const panel of [...this.panels.values()]) {
      panel.dispose();
    }
    this.panels.clear();
    this.selectedRun.clear();
    this.readyPanels.clear();
    this.pendingChanges.clear();
  }

  dispose(): void {
    this.disposed = true;
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = undefined;
    }
    this.subscription.dispose();
    this.closeAll();
  }
}
