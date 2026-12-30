import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

export async function fileHash(file: string): Promise<string | undefined> {
  const content = await readIfExists(file);
  return content === undefined ? undefined : createHash('sha256').update(content).digest('hex');
}

export function extractClarifications(markdown: string): string[] {
  return [...markdown.matchAll(/\[NEEDS CLARIFICATION[^\]]*\]/g)].map((match) => match[0]);
}

export function checklistStats(markdown: string): { total: number; done: number } {
  const total = [...markdown.matchAll(/^\s*- \[[ xX]\]/gm)].length;
  const done = [...markdown.matchAll(/^\s*- \[[xX]\]/gm)].length;
  return { total, done };
}

export interface ParsedTask {
  id: string;
  title: string;
  done: boolean;
  parallel: boolean;
  phase: string;
}

export function parseTasks(markdown: string): { phases: string[]; tasks: ParsedTask[] } {
  const phases: string[] = [];
  const tasks: ParsedTask[] = [];
  let phase = 'General';
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      phase = heading[1];
      phases.push(phase);
      continue;
    }
    const task = /^\s*- \[([ xX])\]\s+(T\d+)\s+(.*)$/.exec(line);
    if (task) {
      tasks.push({
        id: task[2],
        title: task[3],
        done: task[1].toLowerCase() === 'x',
        parallel: /\[P\]/.test(task[3]),
        phase,
      });
    }
  }
  return { phases, tasks };
}

export async function listFiles(directory: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => path.join(directory, entry.name));
  } catch {
    return [];
  }
}
