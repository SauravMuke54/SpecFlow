import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface GitResult {
  stdout: string;
  stderr: string;
}

export interface GitRunOptions {
  env?: NodeJS.ProcessEnv;
  timeout?: number;
}

export async function runGit(cwd: string, args: string[], options: GitRunOptions = {}): Promise<GitResult> {
  return execFileAsync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: options.timeout ?? 60_000,
    env: options.env ?? process.env,
  });
}

async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const result = await runGit(cwd, args);
    return result.stdout.trim();
  } catch {
    return undefined;
  }
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  return (await tryGit(cwd, ['rev-parse', '--is-inside-work-tree'])) === 'true';
}

export async function gitCommonDir(repoRoot: string): Promise<string> {
  try {
    const result = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const value = result.stdout.trim();
    if (value) {
      return path.resolve(value);
    }
  } catch {
    // Older git versions: fall through to the relative form.
  }
  const relative = await tryGit(repoRoot, ['rev-parse', '--git-common-dir']);
  if (!relative) {
    throw new Error(`Not a git repository: ${repoRoot}`);
  }
  return path.isAbsolute(relative) ? path.resolve(relative) : path.resolve(repoRoot, relative);
}

export async function repoTopLevel(cwd: string): Promise<string> {
  const result = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  return path.resolve(result.stdout.trim());
}

/**
 * Returns the main checkout root for a repository. If `cwd` is inside a linked
 * worktree, this resolves to the main worktree rather than the worktree path,
 * so worktree placement and project settings stay anchored to the project.
 */
export async function primaryWorktreeRoot(cwd: string): Promise<string> {
  const worktrees = await listWorktrees(cwd);
  if (worktrees.length > 0) {
    return path.resolve(worktrees[0].path);
  }
  return repoTopLevel(cwd);
}

export async function listBranches(cwd: string): Promise<string[]> {
  try {
    const result = await runGit(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']);
    return result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

export async function resolveCommit(cwd: string, ref: string): Promise<string | undefined> {
  const value = await tryGit(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]);
  return value || undefined;
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  const value = await tryGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return value && value !== 'HEAD' ? value : undefined;
}

export async function branchExists(cwd: string, name: string): Promise<boolean> {
  return (await tryGit(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`])) !== undefined;
}

export async function checkRefFormat(name: string): Promise<boolean> {
  try {
    await runGit(process.cwd(), ['check-ref-format', '--branch', name]);
    return true;
  } catch {
    return false;
  }
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch?: string;
  detached: boolean;
}

export async function listWorktrees(repoRoot: string): Promise<WorktreeInfo[]> {
  const result = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
  const worktrees: WorktreeInfo[] = [];
  let current: WorktreeInfo | undefined;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line.trim()) {
      current = undefined;
      continue;
    }
    if (line.startsWith('worktree ')) {
      current = { path: line.slice('worktree '.length), head: '', detached: false };
      worktrees.push(current);
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length);
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch refs/heads/'.length);
    } else if (current && line === 'detached') {
      current.detached = true;
    }
  }
  return worktrees;
}

export function isBranchCheckedOut(worktrees: WorktreeInfo[], branch: string): boolean {
  return worktrees.some((worktree) => worktree.branch === branch);
}

export async function statusPorcelain(cwd: string): Promise<string[]> {
  const result = await runGit(cwd, ['status', '--porcelain']);
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

export async function createWorktree(
  repoRoot: string,
  worktreePath: string,
  branch: string,
  baseRef: string,
  track = false,
): Promise<void> {
  await fs.mkdir(path.dirname(worktreePath), { recursive: true });
  const args = ['worktree', 'add', ...(track ? ['--track'] : []), '-b', branch, worktreePath, baseRef];
  await runGit(repoRoot, args);
}

export async function attachWorktree(repoRoot: string, worktreePath: string, branch: string): Promise<void> {
  await fs.mkdir(path.dirname(worktreePath), { recursive: true });
  await runGit(repoRoot, ['worktree', 'add', worktreePath, branch]);
}

export async function removeWorktree(repoRoot: string, worktreePath: string, force = false): Promise<void> {
  await runGit(repoRoot, ['worktree', 'remove', ...(force ? ['--force'] : []), worktreePath]);
}

export async function pruneWorktrees(repoRoot: string): Promise<void> {
  await runGit(repoRoot, ['worktree', 'prune']);
}

export async function deleteBranch(repoRoot: string, branch: string, force = false): Promise<void> {
  await runGit(repoRoot, ['branch', force ? '-D' : '-d', branch]);
}

export async function stageAndCommit(cwd: string, message: string): Promise<boolean> {
  const status = await statusPorcelain(cwd);
  if (status.length === 0) {
    return false;
  }
  await runGit(cwd, ['add', '-A']);
  await runGit(cwd, ['commit', '-m', message]);
  return true;
}

export async function createCheckpoint(cwd: string, ref: string): Promise<void> {
  await runGit(cwd, ['update-ref', ref, 'HEAD']);
}

export async function diffSummary(cwd: string): Promise<string> {
  const result = await runGit(cwd, ['diff', '--stat']);
  return result.stdout.trim() || 'No unstaged changes';
}

export async function remoteUrl(cwd: string): Promise<string | undefined> {
  return tryGit(cwd, ['remote', 'get-url', 'origin']);
}

export async function highestFeatureNumber(directories: string[]): Promise<number> {
  let highest = 0;
  for (const directory of directories) {
    let entries: string[];
    try {
      entries = await fs.readdir(directory);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = /^(\d{3,})-[^/\\]+$/.exec(entry);
      if (!match) {
        continue;
      }
      const value = Number(match[1]);
      if (Number.isSafeInteger(value) && value > highest) {
        highest = value;
      }
    }
  }
  return highest;
}

export function repoIdentity(commonDir: string): string {
  // A short, stable id derived from the absolute git common directory.
  let hash = 2166136261;
  for (let i = 0; i < commonDir.length; i++) {
    hash ^= commonDir.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
