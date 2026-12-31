import { constants, type Dirent, promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../agent/sandbox';
import { locateSpecKit } from './locator';

/**
 * Copies Spec Kit scaffolding that exists in the project checkout into a
 * feature worktree when the base commit does not contain it yet.
 *
 * `specify init` writes `.specify/` and the agent integration files (for
 * example `.github/skills/speckit-*`) into the project checkout. Until those
 * files are committed, a freshly created worktree starts from a commit that
 * lacks them, so the spec-kit scripts and templates the prompts reference do
 * not exist in the worktree. Provisioning fills in missing files only; files
 * already present in the worktree are never overwritten.
 */

export interface ProvisionSpecKitResult {
  copied: string[];
}

async function lstatOrUndefined(target: string) {
  try {
    return await fs.lstat(target);
  } catch {
    return undefined;
  }
}

function shouldSkipSpecifyFile(relativePosix: string): boolean {
  if (relativePosix === 'feature.json') {
    // Per-checkout pointer to the current feature; SpecFlow sets the feature
    // directory through SPECIFY_FEATURE_DIRECTORY and lets scripts persist it.
    return true;
  }
  if (relativePosix === 'integrations/packages.json' || relativePosix === 'integrations/packages') {
    return true;
  }
  if (relativePosix.startsWith('integrations/packages/')) {
    return true;
  }
  return /^extensions\/[^/]+\/local-config\.yml$/.test(relativePosix);
}

function safeRelativePath(value: string): string | undefined {
  const normalized = path.posix.normalize(value.replace(/\\/g, '/'));
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized === '..' ||
    normalized.startsWith('../')
  ) {
    return undefined;
  }
  return normalized;
}

async function copyMissingFile(
  worktreeRoot: string,
  relativePosix: string,
  source: string,
  copied: string[],
): Promise<void> {
  const sourceStat = await lstatOrUndefined(source);
  if (!sourceStat?.isFile()) {
    return;
  }
  const destination = await resolveInside(worktreeRoot, relativePosix).catch(() => undefined);
  if (!destination) {
    return;
  }
  if (await lstatOrUndefined(destination)) {
    // Existing files (including symlinks) are left untouched.
    return;
  }
  await fs.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return;
    }
    throw error;
  }
  await fs.chmod(destination, sourceStat.mode & 0o777);
  copied.push(relativePosix);
}

async function copySpecifyDirectory(projectRoot: string, worktreeRoot: string, copied: string[]): Promise<void> {
  const sourceRoot = path.join(projectRoot, '.specify');
  const rootStat = await lstatOrUndefined(sourceRoot);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) {
    return;
  }

  async function visit(relativeDir: string): Promise<void> {
    const sourceDir = relativeDir ? path.join(sourceRoot, relativeDir) : sourceRoot;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(sourceDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relativePosix = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (shouldSkipSpecifyFile(relativePosix)) {
        continue;
      }
      if (entry.isDirectory()) {
        await visit(relativePosix);
      } else if (entry.isFile()) {
        await copyMissingFile(worktreeRoot, `.specify/${relativePosix}`, path.join(sourceRoot, relativePosix), copied);
      }
      // Symbolic links and special files are deliberately ignored.
    }
  }

  await visit('');
}

async function integrationFiles(projectRoot: string): Promise<string[]> {
  const files = new Set<string>();
  const add = (value: string): void => {
    const safe = safeRelativePath(value);
    if (safe) {
      files.add(safe);
    }
  };

  try {
    const raw = await fs.readFile(path.join(projectRoot, '.specify', 'integration.json'), 'utf8');
    const parsed = JSON.parse(raw) as {
      integration?: unknown;
      default_integration?: unknown;
      installed_integrations?: unknown;
    };
    const names = new Set<string>();
    for (const candidate of [parsed.integration, parsed.default_integration]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        names.add(candidate.trim());
      }
    }
    if (Array.isArray(parsed.installed_integrations)) {
      for (const candidate of parsed.installed_integrations) {
        if (typeof candidate === 'string' && candidate.trim()) {
          names.add(candidate.trim());
        }
      }
    }
    for (const name of names) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) {
        continue;
      }
      try {
        const manifestRaw = await fs.readFile(
          path.join(projectRoot, '.specify', 'integrations', `${name}.manifest.json`),
          'utf8',
        );
        const manifest = JSON.parse(manifestRaw) as { files?: Record<string, unknown> };
        if (manifest.files && typeof manifest.files === 'object') {
          for (const key of Object.keys(manifest.files)) {
            add(key);
          }
        }
      } catch {
        // Missing or unreadable manifest; fall back to locator files below.
      }
    }
  } catch {
    // Older spec-kit versions may not have integration.json.
  }

  const layout = await locateSpecKit(projectRoot).catch(() => undefined);
  if (layout) {
    for (const file of Object.values(layout.files)) {
      if (!file) {
        continue;
      }
      const relative = safeRelativePath(path.relative(projectRoot, file));
      if (relative) {
        files.add(relative);
      }
    }
  }
  return [...files];
}

export async function provisionSpecKit(projectRoot: string, worktreePath: string): Promise<ProvisionSpecKitResult> {
  const copied: string[] = [];
  const [projectRootReal, worktreeRootReal] = await Promise.all([
    fs.realpath(projectRoot).catch(() => projectRoot),
    fs.realpath(worktreePath).catch(() => worktreePath),
  ]);
  if (projectRootReal === worktreeRootReal) {
    return { copied };
  }

  await copySpecifyDirectory(projectRootReal, worktreeRootReal, copied);
  for (const relative of await integrationFiles(projectRootReal)) {
    await copyMissingFile(worktreeRootReal, relative, path.join(projectRootReal, ...relative.split('/')), copied);
  }
  return { copied };
}
