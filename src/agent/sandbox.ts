import { promises as fs } from 'node:fs';
import path from 'node:path';

const SENSITIVE_NAMES = new Set([
  '.aws',
  '.env',
  '.env.local',
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'credentials',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
]);

const SENSITIVE_DIRECTORIES = new Set(['.git', '.ssh', '.aws', '.gnupg', 'node_modules']);
const NON_SECRET_ENV_SUFFIXES = ['.example', '.sample', '.template'];

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

async function realRoot(cwd: string): Promise<string> {
  const root = path.resolve(cwd);
  try {
    return await fs.realpath(root);
  } catch {
    return root;
  }
}

/**
 * Resolves a path whose leaf may not exist yet. Every existing ancestor is
 * resolved with realpath so a symlinked directory cannot escape the worktree.
 * A dangling symlink at the leaf is rejected instead of followed.
 */
async function resolveRealTarget(candidate: string, requested: string): Promise<string> {
  let current = candidate;
  const pending: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return pending.length > 0 ? path.join(real, ...pending.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error;
      }
      const link = await fs.lstat(current).catch(() => undefined);
      if (link?.isSymbolicLink()) {
        throw new Error(`Path uses a symbolic link that cannot be resolved: ${requested}`);
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return candidate;
      }
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Resolves a requested path inside `cwd` and verifies that both the lexical
 * path and the real path (after following symlinks) stay inside the worktree.
 * Returns the canonical absolute path that callers should use for file I/O.
 */
export async function resolveInside(cwd: string, requested: string): Promise<string> {
  if (typeof requested !== 'string' || requested.trim() === '') {
    throw new Error('A non-empty path is required');
  }
  if (requested.includes('\0')) {
    throw new Error('Path contains a null byte');
  }
  const root = await realRoot(cwd);
  const candidate = path.resolve(root, requested);
  if (!isInside(root, candidate)) {
    throw new Error(`Path outside the worktree is not allowed: ${requested}`);
  }
  const real = await resolveRealTarget(candidate, requested);
  if (!isInside(root, real)) {
    throw new Error(`Path escapes the worktree through a symbolic link: ${requested}`);
  }
  return real;
}

export function isSensitivePath(absolutePath: string, cwd: string): boolean {
  const relative = path.relative(path.resolve(cwd), path.resolve(absolutePath));
  const segments = relative.split(/[\\/]/).filter(Boolean);
  if (segments.length === 0) {
    return true;
  }
  if (segments.some((segment) => SENSITIVE_DIRECTORIES.has(segment))) {
    return true;
  }
  const base = (segments[segments.length - 1] ?? '').toLowerCase();
  if (SENSITIVE_NAMES.has(base) || base.includes('credentials')) {
    return true;
  }
  if (
    (base === '.env' || base.startsWith('.env.')) &&
    !NON_SECRET_ENV_SUFFIXES.some((suffix) => base.endsWith(suffix))
  ) {
    return true;
  }
  return ['.pem', '.key', '.p12', '.pfx', '.keystore', '.kdbx'].some((suffix) => base.endsWith(suffix));
}

export async function relativeTo(cwd: string, absolutePath: string): Promise<string> {
  const root = await realRoot(cwd);
  return path.relative(root, path.resolve(absolutePath)) || '.';
}
