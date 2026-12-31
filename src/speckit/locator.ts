import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StageId } from '../types';

const execFileAsync = promisify(execFile);

export const COMMAND_BY_STAGE: Record<StageId, string> = {
  constitution: 'constitution',
  specify: 'specify',
  clarify: 'clarify',
  plan: 'plan',
  checklist: 'checklist',
  tasks: 'tasks',
  analyze: 'analyze',
  implement: 'implement',
  converge: 'converge',
};

export type LayoutKind = 'skills' | 'commands' | 'prompts' | 'bundled';

export interface SpecKitLayout {
  kind: LayoutKind;
  root: string;
  version: string;
  files: Partial<Record<StageId, string>>;
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

function candidates(root: string, command: string): Array<{ kind: LayoutKind; file: string }> {
  return [
    { kind: 'skills', file: path.join(root, '.github', 'skills', `speckit-${command}`, 'SKILL.md') },
    { kind: 'commands', file: path.join(root, '.github', 'agents', `speckit.${command}.agent.md`) },
    { kind: 'prompts', file: path.join(root, '.github', 'prompts', `speckit.${command}.prompt.md`) },
    { kind: 'prompts', file: path.join(root, '.github', 'prompts', `speckit.${command}.md`) },
    { kind: 'bundled', file: path.join(root, '.specify', 'templates', 'commands', `speckit.${command}.md`) },
    { kind: 'bundled', file: path.join(root, '.specify', 'commands', `speckit.${command}.md`) },
  ];
}

async function detectVersion(root: string): Promise<string> {
  const candidates = [path.join(root, '.specify', 'VERSION'), path.join(root, '.specify', 'speckit-version')];
  for (const file of candidates) {
    try {
      const value = (await fs.readFile(file, 'utf8')).trim();
      if (value) {
        return value;
      }
    } catch {
      // Try the next file.
    }
  }
  try {
    const { stdout } = await execFileAsync('specify', ['--version'], { cwd: root, encoding: 'utf8', timeout: 5000 });
    return stdout.trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function locateSpecKit(root: string): Promise<SpecKitLayout | undefined> {
  const specify = await (async () => {
    for (const candidate of candidates(root, 'specify')) {
      if (await exists(candidate.file)) {
        return candidate;
      }
    }
    return undefined;
  })();

  if (!specify) {
    return undefined;
  }

  const files: Partial<Record<StageId, string>> = {};
  for (const stage of Object.keys(COMMAND_BY_STAGE) as StageId[]) {
    const command = COMMAND_BY_STAGE[stage];
    for (const candidate of candidates(root, command)) {
      if (candidate.kind !== specify.kind) {
        continue;
      }
      if (await exists(candidate.file)) {
        files[stage] = candidate.file;
        break;
      }
    }
  }

  return {
    kind: specify.kind,
    root,
    version: await detectVersion(root),
    files,
  };
}

export async function hasSpecKit(root: string): Promise<boolean> {
  return (await locateSpecKit(root)) !== undefined;
}

/**
 * Cheap check for UI badges: only inspects spec-kit command files and never
 * spawns the `specify` CLI to detect a version.
 */
export async function isSpecKitInstalled(root: string): Promise<boolean> {
  for (const candidate of candidates(root, 'specify')) {
    if (await exists(candidate.file)) {
      return true;
    }
  }
  return false;
}
