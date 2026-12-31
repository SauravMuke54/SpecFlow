import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RunEvent } from '../types';
import { featureRunsDir, runDir } from './paths';

export class RunStore {
  constructor(private readonly repoRoot: string) {}

  async append(featureId: string, runId: string, event: RunEvent): Promise<void> {
    const directory = await runDir(this.repoRoot, featureId, runId);
    await fs.mkdir(directory, { recursive: true });
    await fs.appendFile(path.join(directory, 'events.jsonl'), `${JSON.stringify(event)}\n`, 'utf8');
  }

  async read(featureId: string, runId: string): Promise<RunEvent[]> {
    try {
      const directory = await runDir(this.repoRoot, featureId, runId);
      const raw = await fs.readFile(path.join(directory, 'events.jsonl'), 'utf8');
      return raw
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as RunEvent);
    } catch {
      return [];
    }
  }

  async listRuns(featureId: string): Promise<string[]> {
    try {
      const directory = await featureRunsDir(this.repoRoot, featureId);
      return (await fs.readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch {
      return [];
    }
  }

  /** Deletes all run logs and state for a feature that has been removed. */
  async removeFeature(featureId: string): Promise<void> {
    const directory = path.dirname(await featureRunsDir(this.repoRoot, featureId));
    await fs.rm(directory, { recursive: true, force: true });
  }

  async prune(featureId: string, retain: number): Promise<void> {
    const runs = await this.listRuns(featureId);
    if (runs.length <= retain) {
      return;
    }
    for (const runId of runs.slice(0, runs.length - retain)) {
      const directory = await runDir(this.repoRoot, featureId, runId);
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}

export function newRunId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
