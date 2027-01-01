import * as vscode from 'vscode';
import type { SpecFlowService } from '../orchestrator/service';
import { STAGE_DEFINITIONS } from '../stages/definitions';
import { failedStage, nextRequiredStage, reviewStage, runningStage } from '../stages/flow';
import type { FeatureRecord } from '../types';
import { FEATURE_GROUP_LABELS, FEATURE_GROUP_ORDER, type FeatureGroup, featureGroup } from './featureView';

const GROUP_ICONS: Record<FeatureGroup, string> = {
  Running: 'sync~spin',
  'In review': 'eye',
  Attention: 'warning',
  'Missing worktrees': 'git-branch',
  Draft: 'circle-outline',
  Done: 'pass-filled',
  Archived: 'archive',
};

export class FeatureTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    readonly feature?: FeatureRecord,
    readonly group?: string,
  ) {
    super(label, feature ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Expanded);
    if (feature) {
      const group = featureGroup(feature);
      const activeStage = runningStage(feature) ?? reviewStage(feature) ?? failedStage(feature);
      const next = nextRequiredStage(feature);
      const stageHint = activeStage
        ? STAGE_DEFINITIONS[activeStage].label
        : next
          ? `Next: ${STAGE_DEFINITIONS[next].label}`
          : 'Complete';
      this.description = `${stageHint} · ${feature.branch}`;
      const tooltip = [feature.title];
      if (feature.sourceIssue) {
        tooltip.push(`Source issue: ${feature.sourceIssue.url}`);
      }
      tooltip.push(feature.worktreePath);
      this.tooltip = tooltip.join('\n');
      this.contextValue = 'feature';
      this.iconPath = new vscode.ThemeIcon(feature.worktreeMissing ? 'warning' : GROUP_ICONS[group]);
      this.command = { command: 'specflow.openFeature', title: 'Open Feature', arguments: [feature.id] };
    } else {
      this.contextValue = 'group';
      this.iconPath = new vscode.ThemeIcon(group ? GROUP_ICONS[group as FeatureGroup] : 'folder');
    }
  }
}

export class FeaturesTreeProvider implements vscode.TreeDataProvider<FeatureTreeItem> {
  private readonly emitter = new vscode.EventEmitter<FeatureTreeItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly service: SpecFlowService) {
    service.onDidChange(() => this.emitter.fire(undefined));
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(element: FeatureTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: FeatureTreeItem): Promise<FeatureTreeItem[]> {
    const features = await this.service.registry.listFeatures();
    if (element?.feature || element?.group) {
      return features
        .filter((feature) => featureGroup(feature) === element.group)
        .sort((a, b) => a.number - b.number)
        .map((feature) => new FeatureTreeItem(`${String(feature.number).padStart(3, '0')}-${feature.slug}`, feature));
    }

    const groups = new Map<FeatureGroup, number>();
    for (const feature of features) {
      const group = featureGroup(feature);
      groups.set(group, (groups.get(group) ?? 0) + 1);
    }
    return FEATURE_GROUP_ORDER.filter((group) => (groups.get(group) ?? 0) > 0).map(
      (group) => new FeatureTreeItem(`${FEATURE_GROUP_LABELS[group]} (${groups.get(group)})`, undefined, group),
    );
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
