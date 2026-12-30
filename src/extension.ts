import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { registerCommands } from './commands';
import { SpecFlowService } from './orchestrator/service';
import { ProjectStore } from './state/projects';
import { isGitRepo, primaryWorktreeRoot } from './git/gitCli';
import { Logger } from './util/logger';
import { FeaturesTreeProvider } from './ui/tree';
import { StatusBar } from './ui/statusBar';
import { FeaturePanels } from './ui/featurePanel';
import { DashboardViewProvider } from './ui/dashboardView';

async function resolveRepoRoot(candidate: string): Promise<string | undefined> {
  try {
    if (!(await isGitRepo(candidate))) {
      return undefined;
    }
    return await primaryWorktreeRoot(candidate);
  } catch {
    return undefined;
  }
}

/**
 * Picks the project SpecFlow starts on: the last project selected by the user,
 * then the first git repository among the open workspace folders. If there is
 * no git repository yet, the folder is shown as-is so the dashboard can ask
 * the user to select a project.
 */
async function initialProjectRoot(projects: ProjectStore): Promise<string> {
  const stored = projects.getActive();
  if (stored) {
    const root = await resolveRepoRoot(stored);
    if (root) {
      return root;
    }
  }
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const folder of folders) {
    const root = await resolveRepoRoot(folder.uri.fsPath);
    if (root) {
      return root;
    }
  }
  return folders[0]?.uri.fsPath ?? process.cwd();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const logger = new Logger('SpecFlow');
  const projects = new ProjectStore(context.globalState);
  const repoRoot = await initialProjectRoot(projects);
  if (await resolveRepoRoot(repoRoot)) {
    await projects.setActive(repoRoot);
  }
  const service = new SpecFlowService(repoRoot, logger);
  const tree = new FeaturesTreeProvider(service);
  const panels = new FeaturePanels(service, context.extensionUri);
  const dashboard = new DashboardViewProvider(context.extensionUri, service, logger);
  const statusBar = new StatusBar(service);
  const treeView = vscode.window.createTreeView('specflow.features', {
    treeDataProvider: tree,
    showCollapseAll: false,
  });
  const updateTreeProject = (): void => {
    treeView.description = path.basename(service.repoRoot);
  };
  updateTreeProject();
  const treeProjectSubscription = service.onDidChange(updateTreeProject);

  context.subscriptions.push(
    logger,
    service,
    tree,
    treeView,
    treeProjectSubscription,
    panels,
    dashboard,
    statusBar,
    vscode.window.registerWebviewViewProvider(DashboardViewProvider.viewType, dashboard, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer('specflow.feature', panels.serializer()),
  );
  registerCommands(context, service, tree, panels, projects);

  // Development-only actions (building a VSIX) are hidden from packaged installs.
  const devMode = existsSync(path.join(context.extensionPath, 'scripts', 'build-vsix.mjs'));
  void vscode.commands.executeCommand('setContext', 'specflow.devMode', devMode);

  try {
    await service.refresh();
  } catch (error) {
    logger.warn(`Could not refresh features on activation: ${String(error)}`);
  }
  logger.info('SpecFlow activated');
}

export function deactivate(): void {
  // Disposables are registered with the extension context.
}
