import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  branchExists,
  checkRefFormat,
  isBranchCheckedOut,
  isGitRepo,
  listWorktrees,
  resolveCommit,
  statusPorcelain,
} from './gitCli';

export interface PreflightOptions {
  projectRoot: string;
  branch: string;
  baseRef: string;
  worktreePath: string;
  allowExistingBranch?: boolean;
}

export interface PreflightResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  baseSha?: string;
}

export async function preflightCreate(options: PreflightOptions): Promise<PreflightResult> {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!(await isGitRepo(options.projectRoot))) {
    errors.push(`Not a git repository: ${options.projectRoot}`);
    return { ok: false, errors, warnings };
  }

  const baseSha = await resolveCommit(options.projectRoot, options.baseRef);
  if (!baseSha) {
    errors.push(`Base branch or commit does not resolve: ${options.baseRef}`);
  }

  if (!(await checkRefFormat(options.branch))) {
    errors.push(`Invalid branch name: ${options.branch}`);
  }

  if (!options.allowExistingBranch && (await branchExists(options.projectRoot, options.branch))) {
    errors.push(`Branch already exists: ${options.branch}. Use "Attach existing branch" instead.`);
  }

  const worktrees = await listWorktrees(options.projectRoot);
  if (!options.allowExistingBranch && isBranchCheckedOut(worktrees, options.branch)) {
    errors.push(`Branch is already checked out in a worktree: ${options.branch}`);
  }

  try {
    await fs.access(options.worktreePath);
    errors.push(`Worktree path already exists: ${options.worktreePath}`);
  } catch {
    // Expected: the path must not exist yet.
  }

  const parent = path.dirname(options.worktreePath);
  try {
    await fs.mkdir(parent, { recursive: true });
  } catch (error) {
    errors.push(`Cannot create worktree parent ${parent}: ${String(error)}`);
  }

  const dirty = await statusPorcelain(options.projectRoot);
  if (dirty.length > 0) {
    warnings.push(
      `Base checkout has ${dirty.length} uncommitted change(s). The new worktree starts from committed HEAD and will not contain them.`,
    );
  }

  for (const directory of ['.specify', path.join('.github', 'skills'), path.join('.github', 'prompts')]) {
    try {
      const entries = await fs.readdir(path.join(options.projectRoot, directory));
      if (entries.length > 0) {
        const gitStatus = await statusPorcelain(options.projectRoot);
        if (gitStatus.some((line) => line.includes(directory))) {
          warnings.push(
            `Spec-kit files under ${directory} have uncommitted changes. SpecFlow will copy them into the new worktree; commit them in the base branch when you can so future worktrees and merges stay in sync.`,
          );
          break;
        }
      }
    } catch {
      // Directory may not exist; handled by spec-kit detection.
    }
  }

  return { ok: errors.length === 0, errors, warnings, baseSha };
}
