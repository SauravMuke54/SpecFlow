import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { WorktreeInfo } from '../git/gitCli';
import type { FeatureRecord } from '../types';

export interface ReconcileReport {
  missing: FeatureRecord[];
  orphans: WorktreeInfo[];
}

async function canonical(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch {
    return path.resolve(target);
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Compare the registry against `git worktree list`. The registry is a cache;
 * git worktrees and their `specs/` directories are the source of truth.
 */
export async function findDiscrepancies(
  features: FeatureRecord[],
  worktrees: WorktreeInfo[],
): Promise<ReconcileReport> {
  const canonicalWorktrees = new Set<string>();
  for (const worktree of worktrees) {
    canonicalWorktrees.add(await canonical(worktree.path));
  }
  const canonicalFeatures = new Map<string, string>();
  for (const feature of features) {
    canonicalFeatures.set(feature.id, await canonical(feature.worktreePath));
  }
  const missing: FeatureRecord[] = [];
  const orphans: WorktreeInfo[] = [];

  for (const feature of features) {
    if (feature.status === 'archived') {
      continue;
    }
    if (
      !canonicalWorktrees.has(canonicalFeatures.get(feature.id) ?? feature.worktreePath) ||
      !(await exists(feature.worktreePath))
    ) {
      missing.push(feature);
    }
  }

  for (const worktree of worktrees) {
    if (!worktree.branch || worktree.detached) {
      continue;
    }
    if (worktree.path === worktrees[0]?.path) {
      continue;
    }
    const worktreePath = await canonical(worktree.path);
    const registered = [...canonicalFeatures.values()].some((featurePath) => featurePath === worktreePath);
    if (!registered) {
      orphans.push(worktree);
    }
  }

  return { missing, orphans };
}
