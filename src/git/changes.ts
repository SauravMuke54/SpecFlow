import { promises as fs } from 'node:fs';
import { resolveCommit, runGit } from './gitCli';
import type { ChangeFileView, CommitView, FeatureChangesPayload } from '../ui/messages';

const MAX_DIFF_CHARS = 120_000;
const MAX_COMMITS = 100;

export interface FeatureChangesInput {
  worktreePath: string;
  branch: string;
  baseRef: string;
  baseSha?: string;
  commit?: string;
}

function statusLabel(code: string): string {
  if (code === '??') {
    return '?';
  }
  if (code.includes('U')) {
    return 'U';
  }
  if (code[0] === 'R' || code[1] === 'R') {
    return 'R';
  }
  if (code[0] === 'C' || code[1] === 'C') {
    return 'C';
  }
  if (code[0] === 'A' || code[1] === 'A') {
    return 'A';
  }
  if (code[0] === 'D' || code[1] === 'D') {
    return 'D';
  }
  return 'M';
}

async function findBase(cwd: string, baseRef: string, baseSha?: string): Promise<string> {
  if (baseSha) {
    const resolved = await resolveCommit(cwd, baseSha);
    if (resolved) {
      return resolved;
    }
  }
  try {
    const result = await runGit(cwd, ['merge-base', baseRef, 'HEAD']);
    const value = result.stdout.trim();
    if (value) {
      return value;
    }
  } catch {
    // Fall through to resolving the ref directly.
  }
  const resolved = await resolveCommit(cwd, baseRef);
  if (resolved) {
    return resolved;
  }
  throw new Error(`Could not resolve base ref '${baseRef}'.`);
}

async function listCommits(cwd: string, base: string): Promise<CommitView[]> {
  const result = await runGit(cwd, [
    'log',
    '--format=%x1e%H%x1f%h%x1f%s%x1f%an%x1f%aI',
    '--numstat',
    '-n',
    String(MAX_COMMITS),
    `${base}..HEAD`,
    '--',
  ]);
  const commits: CommitView[] = [];
  for (const raw of result.stdout.split('\x1e')) {
    const trimmed = raw.replace(/^\r?\n+/, '');
    if (!trimmed.trim()) {
      continue;
    }
    const lines = trimmed.split(/\r?\n/);
    const [hash, shortHash, subject, author, date] = (lines.shift() ?? '').split('\x1f');
    if (!hash) {
      continue;
    }
    let filesChanged = 0;
    let additions = 0;
    let deletions = 0;
    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      const parts = line.split('\t');
      if (parts.length < 3) {
        continue;
      }
      filesChanged++;
      const added = Number.parseInt(parts[0], 10);
      const deleted = Number.parseInt(parts[1], 10);
      if (Number.isFinite(added)) {
        additions += added;
      }
      if (Number.isFinite(deleted)) {
        deletions += deleted;
      }
    }
    commits.push({
      hash,
      shortHash: shortHash || hash.slice(0, 7),
      subject: subject || '(no subject)',
      author: author || '',
      date: date || '',
      filesChanged,
      additions,
      deletions,
    });
  }
  return commits;
}

async function listWorkingChanges(cwd: string): Promise<ChangeFileView[]> {
  const result = await runGit(cwd, ['status', '--porcelain', '-z', '--untracked-files=all']);
  const tokens = result.stdout.split('\0');
  const files: ChangeFileView[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) {
      continue;
    }
    const code = token.slice(0, 2);
    const file = token.slice(3);
    if (code[0] === 'R' || code[1] === 'R' || code[0] === 'C' || code[1] === 'C') {
      // Rename/copy entries carry the original path in the next token.
      index++;
    }
    if (!file) {
      continue;
    }
    files.push({
      path: file.replace(/\\/g, '/'),
      status: statusLabel(code),
      additions: 0,
      deletions: 0,
    });
  }
  return files;
}

async function readDiff(cwd: string, args: string[]): Promise<{ diff: string; truncated: boolean }> {
  const result = await runGit(cwd, args);
  const patch = result.stdout;
  if (patch.length > MAX_DIFF_CHARS) {
    return { diff: patch.slice(0, MAX_DIFF_CHARS), truncated: true };
  }
  return { diff: patch, truncated: false };
}

/**
 * Collects the change history for a requirement worktree: commits since the
 * base commit, uncommitted working tree changes, and a diff (either everything
 * since the base or one selected commit).
 */
export async function collectFeatureChanges(input: FeatureChangesInput): Promise<FeatureChangesPayload> {
  const { worktreePath, branch, baseRef, baseSha, commit } = input;
  const stat = await fs.stat(worktreePath).catch(() => undefined);
  if (!stat?.isDirectory()) {
    throw new Error(`The worktree for this feature no longer exists at ${worktreePath}.`);
  }

  const base = await findBase(worktreePath, baseRef, baseSha);
  const counts = await runGit(worktreePath, ['rev-list', '--left-right', '--count', `${base}...HEAD`]);
  const [behindRaw, aheadRaw] = counts.stdout.trim().split(/\s+/);
  const behind = Number.parseInt(behindRaw ?? '0', 10) || 0;
  const ahead = Number.parseInt(aheadRaw ?? '0', 10) || 0;
  const commits = await listCommits(worktreePath, base);
  const working = await listWorkingChanges(worktreePath);

  let selectedCommit: string | undefined;
  let selectedCommitSubject: string | undefined;
  let diffArgs: string[];
  let diffLabel: string;

  if (commit) {
    if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
      throw new Error('Invalid commit id.');
    }
    const resolved = await resolveCommit(worktreePath, commit);
    if (!resolved) {
      throw new Error(`Commit ${commit} was not found.`);
    }
    selectedCommit = resolved;
    selectedCommitSubject =
      commits.find((item) => item.hash === resolved)?.subject ??
      (await runGit(worktreePath, ['show', '-s', '--format=%s', resolved])).stdout.trim();
    diffArgs = ['show', '--no-color', '--format=short', '--patch', '--find-renames', resolved, '--'];
    diffLabel = `Commit ${resolved.slice(0, 7)}${selectedCommitSubject ? ` · ${selectedCommitSubject}` : ''}`;
  } else {
    // Compares the base commit with the working tree, so this includes both
    // SpecFlow's stage commits and any uncommitted tracked changes.
    diffArgs = ['diff', '--no-color', '--find-renames', '--patch', base, '--'];
    diffLabel = `All changes since ${baseRef}`;
  }

  const { diff, truncated } = await readDiff(worktreePath, diffArgs);
  return {
    branch,
    baseRef,
    baseSha: base,
    ahead,
    behind,
    commits,
    working,
    diff,
    diffLabel,
    selectedCommit,
    selectedCommitSubject,
    truncated,
  };
}
