import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../agent/sandbox';
import { runGit } from '../git/gitCli';
import type { FeatureRecord } from '../types';
import type { StageDefinition } from './definitions';

export interface RecoveredArtifacts {
  /** Untracked files moved into the feature's canonical spec directory. */
  moved: Array<{ from: string; to: string }>;
  /** Duplicate untracked files removed because the canonical artifact already existed. */
  removed: string[];
}

async function lstatOrUndefined(target: string) {
  try {
    return await fs.lstat(target);
  } catch {
    return undefined;
  }
}

async function untrackedFiles(cwd: string): Promise<string[]> {
  try {
    const result = await runGit(cwd, ['status', '--porcelain', '-z', '--untracked-files=all']);
    const entries = result.stdout.split('\0');
    const files: string[] = [];
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      if (!entry) {
        continue;
      }
      const code = entry.slice(0, 2);
      const file = entry.slice(3);
      if (code[0] === 'R' || code[0] === 'C') {
        index++;
      }
      if (code === '??' && file) {
        files.push(file.split(path.sep).join('/'));
      }
    }
    return files;
  } catch {
    return [];
  }
}

function matchesExpectedSuffix(stage: StageDefinition, suffix: string): boolean {
  for (const artifact of stage.produces) {
    if (artifact === 'checklists') {
      if (/^checklists\/[^/]+\.md$/.test(suffix)) {
        return true;
      }
      continue;
    }
    if (artifact.startsWith('.specify/') || path.isAbsolute(artifact)) {
      continue;
    }
    if (suffix === artifact.replace(/\\/g, '/')) {
      return true;
    }
  }
  return false;
}

async function removeEmptyDirectories(worktreePath: string, relativeDir: string): Promise<void> {
  const specsRoot = path.resolve(worktreePath, 'specs');
  let current = path.resolve(worktreePath, relativeDir);
  while (current !== specsRoot && current.startsWith(`${specsRoot}${path.sep}`)) {
    try {
      await fs.rmdir(current);
    } catch {
      return;
    }
    current = path.dirname(current);
  }
}

/**
 * Models occasionally ignore SPECIFY_FEATURE_DIRECTORY (for example because
 * the spec-kit skill mentions timestamp numbering) and write spec artifacts
 * into a sibling directory under `specs/`. Move those untracked, misplaced
 * artifacts into the feature's canonical spec directory so the stage gate and
 * later stages always work against the feature's own directory.
 */
export async function recoverMisplacedSpecArtifacts(
  feature: FeatureRecord,
  stage: StageDefinition,
  worktreePath: string,
): Promise<RecoveredArtifacts> {
  const result: RecoveredArtifacts = { moved: [], removed: [] };
  const canonicalDir = path.posix.normalize(feature.specDir.replace(/\\/g, '/')).replace(/\/+$/, '');
  const files = await untrackedFiles(worktreePath);
  const strayDirectories = new Set<string>();

  for (const file of files) {
    const posix = path.posix.normalize(file);
    if (!posix.startsWith('specs/')) {
      continue;
    }
    const rest = posix.slice('specs/'.length);
    const separator = rest.indexOf('/');
    if (separator <= 0) {
      continue;
    }
    const directory = `specs/${rest.slice(0, separator)}`;
    const suffix = rest.slice(separator + 1);
    if (directory === canonicalDir || suffix.includes('..') || !matchesExpectedSuffix(stage, suffix)) {
      continue;
    }

    const sourceRelative = posix;
    const destinationRelative = path.posix.join(canonicalDir, suffix);
    const sourceReal = await resolveInside(worktreePath, sourceRelative).catch(() => undefined);
    const destinationReal = await resolveInside(worktreePath, destinationRelative).catch(() => undefined);
    if (!sourceReal || !destinationReal) {
      continue;
    }
    const sourceStat = await lstatOrUndefined(sourceReal);
    if (!sourceStat?.isFile()) {
      continue;
    }

    await fs.mkdir(path.dirname(destinationReal), { recursive: true });
    const destinationStat = await lstatOrUndefined(destinationReal);
    if (!destinationStat) {
      await fs.rename(sourceReal, destinationReal);
      result.moved.push({ from: sourceRelative, to: destinationRelative });
    } else if (destinationStat.isFile()) {
      // The canonical artifact exists (for example from a re-run); drop the stray duplicate.
      await fs.unlink(sourceReal).catch(() => undefined);
      result.removed.push(sourceRelative);
    }
    strayDirectories.add(path.posix.dirname(sourceRelative));
    strayDirectories.add(directory);
  }

  for (const directory of strayDirectories) {
    await removeEmptyDirectories(worktreePath, directory);
  }
  return result;
}
