import type { FeatureRecord, StageId } from '../types';

/** Stages SpecFlow advances through automatically. Optional stages are run explicitly. */
export const REQUIRED_STAGES: StageId[] = ['specify', 'plan', 'tasks', 'implement', 'converge'];

export function stageIds(feature: FeatureRecord): StageId[] {
  return Object.keys(feature.stages) as StageId[];
}

export function runningStage(feature: FeatureRecord): StageId | undefined {
  return stageIds(feature).find((id) => feature.stages[id].status === 'running');
}

export function reviewStage(feature: FeatureRecord): StageId | undefined {
  return stageIds(feature).find((id) => feature.stages[id].status === 'awaiting_review');
}

export function failedStage(feature: FeatureRecord): StageId | undefined {
  return stageIds(feature).find((id) => feature.stages[id].status === 'failed');
}

export function nextRequiredStage(feature: FeatureRecord): StageId | undefined {
  if (feature.status === 'done' || feature.status === 'archived') {
    return undefined;
  }
  return REQUIRED_STAGES.find((id) => feature.stages[id].status !== 'approved');
}

export function hasStarted(feature: FeatureRecord): boolean {
  return stageIds(feature).some((id) => feature.stages[id].status !== 'pending');
}
