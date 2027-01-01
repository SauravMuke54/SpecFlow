import { existsSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isGitRepo } from '../git/gitCli';
import type { SpecFlowService } from '../orchestrator/service';
import { isSpecKitInstalled } from '../speckit/locator';
import { toErrorMessage } from '../util/errors';
import type { Logger } from '../util/logger';
import type { DashboardPayload, DashboardToHostMessage, HostToWebviewMessage, ToastMessage } from './messages';
import { renderWebviewShell, webviewRoots } from './webviewShell';

export class DashboardViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = 'specflow.dashboard';

  private view?: vscode.WebviewView;
  private timer?: NodeJS.Timeout;
  private lastSerialized = '';
  private disposed = false;
  private readonly subscription: vscode.Disposable;
  private readonly devMode: boolean;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly service: SpecFlowService,
    private readonly logger: Logger,
  ) {
    this.subscription = service.onDidChange(() => this.scheduleUpdate());
    this.devMode = existsSync(path.join(extensionUri.fsPath, 'scripts', 'build-vsix.mjs'));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: webviewRoots(this.extensionUri),
    };
    view.webview.html = renderWebviewShell(view.webview, this.extensionUri, 'dashboard');
    view.webview.onDidReceiveMessage((message: DashboardToHostMessage) => {
      void this.handleMessage(message);
    });
    view.onDidChangeVisibility(() => {
      if (view.visible) {
        void this.pushState(true);
      }
    });
    view.onDidDispose(() => {
      if (this.view === view) {
        this.view = undefined;
      }
    });
    this.lastSerialized = '';
    void this.pushState(true);
  }

  private scheduleUpdate(): void {
    if (this.disposed) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.pushState();
    }, 180);
  }

  private async buildPayload(): Promise<DashboardPayload> {
    const repoRoot = this.service.repoRoot;
    const config = vscode.workspace.getConfiguration('specflow');
    const defaultModel = config.get<string>('model.default', '') || '';
    const base = {
      repoName: path.basename(repoRoot),
      repoPath: repoRoot,
      defaultModel,
      devMode: this.devMode,
    };
    try {
      if (!(await isGitRepo(repoRoot))) {
        void vscode.commands.executeCommand('setContext', 'specflow.specKitReady', false);
        return {
          ...base,
          features: [],
          hasSpecKit: false,
          error: 'Choose a git repository for SpecFlow to track.',
          needsProject: true,
        };
      }
      const features = await this.service.registry.listFeatures();
      const specKitReady = await isSpecKitInstalled(repoRoot);
      void vscode.commands.executeCommand('setContext', 'specflow.specKitReady', specKitReady);
      return { ...base, features, hasSpecKit: specKitReady };
    } catch (error) {
      void vscode.commands.executeCommand('setContext', 'specflow.specKitReady', false);
      return { ...base, features: [], hasSpecKit: false, error: toErrorMessage(error) };
    }
  }

  private async pushState(force = false): Promise<void> {
    const view = this.view;
    if (!view || this.disposed) {
      return;
    }
    if (!view.visible && !force) {
      return;
    }
    try {
      const payload = await this.buildPayload();
      const serialized = JSON.stringify(payload);
      if (!force && serialized === this.lastSerialized) {
        return;
      }
      this.lastSerialized = serialized;
      const message: HostToWebviewMessage = { type: 'state', payload };
      await view.webview.postMessage(message);
    } catch (error) {
      this.logger.warn(`Dashboard state update failed: ${String(error)}`);
    }
  }

  private async toast(kind: ToastMessage['kind'], message: string): Promise<void> {
    const toast: ToastMessage = { type: 'toast', kind, message };
    await this.view?.webview.postMessage(toast);
  }

  private async handleMessage(raw: DashboardToHostMessage): Promise<void> {
    if (!raw || typeof raw !== 'object') {
      return;
    }
    try {
      switch (raw.type) {
        case 'ready':
          await this.pushState(true);
          break;
        case 'newRequirement':
          await vscode.commands.executeCommand('specflow.newRequirement');
          break;
        case 'initProject':
          await vscode.commands.executeCommand('specflow.initProject');
          break;
        case 'selectProject':
          await vscode.commands.executeCommand('specflow.selectProject');
          break;
        case 'deleteRequirement':
          await vscode.commands.executeCommand('specflow.deleteRequirement', raw.featureId);
          break;
        case 'viewChanges':
          await vscode.commands.executeCommand('specflow.showChanges', raw.featureId);
          break;
        case 'openFeature':
          await vscode.commands.executeCommand('specflow.openFeature', raw.featureId);
          break;
        case 'runStage':
          await vscode.commands.executeCommand('specflow.runStage', raw.featureId);
          break;
        case 'approve':
          await vscode.commands.executeCommand('specflow.approveStage', raw.featureId);
          break;
        case 'cancel':
          await vscode.commands.executeCommand('specflow.cancelRun', raw.featureId);
          break;
        case 'refresh':
          await vscode.commands.executeCommand('specflow.refresh');
          break;
        case 'reconcile':
          await vscode.commands.executeCommand('specflow.pruneWorktrees');
          break;
        case 'selectModel':
          await vscode.commands.executeCommand('specflow.selectModel');
          break;
        case 'openSettings':
          await vscode.commands.executeCommand('workbench.action.openSettings', 'specflow');
          break;
        case 'buildVsix':
          await vscode.commands.executeCommand('specflow.buildVsix');
          break;
        case 'openExternal': {
          const href = typeof raw.href === 'string' ? raw.href.trim() : '';
          if (href.length <= 2048 && /^https?:\/\//i.test(href)) {
            await vscode.env.openExternal(vscode.Uri.parse(href));
          }
          break;
        }
      }
    } catch (error) {
      const message = toErrorMessage(error);
      this.logger.error('Dashboard action failed', error);
      await this.toast('error', message);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.subscription.dispose();
  }
}
