import { FeatureRecord } from '../types';
import { failedStage, reviewStage, runningStage } from '../stages/flow';

export type FeatureGroup =
  | 'Running'
  | 'In review'
  | 'Attention'
  | 'Draft'
  | 'Done'
  | 'Archived'
  | 'Missing worktrees';

export const FEATURE_GROUP_ORDER: FeatureGroup[] = [
  'Running',
  'In review',
  'Attention',
  'Missing worktrees',
  'Draft',
  'Done',
  'Archived',
];

export const FEATURE_GROUP_LABELS: Record<FeatureGroup, string> = {
  Running: 'Running',
  'In review': 'Needs review',
  Attention: 'Failed',
  'Missing worktrees': 'Worktree missing',
  Draft: 'Draft',
  Done: 'Done',
  Archived: 'Archived',
};

export function featureGroup(feature: FeatureRecord): FeatureGroup {
  if (feature.worktreeMissing) {
    return 'Missing worktrees';
  }
  if (feature.status === 'archived') {
    return 'Archived';
  }
  if (feature.status === 'done') {
    return 'Done';
  }
  if (runningStage(feature)) {
    return 'Running';
  }
  if (reviewStage(feature)) {
    return 'In review';
  }
  if (failedStage(feature)) {
    return 'Attention';
  }
  return 'Draft';
}
