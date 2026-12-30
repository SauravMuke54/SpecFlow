import path from 'node:path';
import { gitCommonDir } from '../git/gitCli';

export async function specflowDir(repoRoot: string): Promise<string> {
  return path.join(await gitCommonDir(repoRoot), 'specflow');
}

export async function registryPath(repoRoot: string): Promise<string> {
  return path.join(await specflowDir(repoRoot), 'registry.json');
}

export async function runDir(repoRoot: string, featureId: string, runId: string): Promise<string> {
  return path.join(await specflowDir(repoRoot), 'features', featureId, 'runs', runId);
}

export async function featureRunsDir(repoRoot: string, featureId: string): Promise<string> {
  return path.join(await specflowDir(repoRoot), 'features', featureId, 'runs');
}
