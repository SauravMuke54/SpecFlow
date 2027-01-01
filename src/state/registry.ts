import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { highestFeatureNumber, repoIdentity } from '../git/gitCli';
import { emptyStages, type FeatureCreateInput, type FeatureRecord, type StageId } from '../types';
import { Mutex } from '../util/lock';
import type { Logger } from '../util/logger';
import { registryPath, specflowDir } from './paths';

interface RegistryFile {
  version: 1;
  repoId: string;
  counters: { featureNumber: number };
  features: FeatureRecord[];
}

function emptyRegistry(repoId: string): RegistryFile {
  return { version: 1, repoId, counters: { featureNumber: 0 }, features: [] };
}

export class Registry {
  private readonly mutex = new Mutex();
  private readonly repoRoot: string;
  private readonly logger: Logger;
  private cache?: RegistryFile;

  constructor(repoRoot: string, logger: Logger) {
    this.repoRoot = repoRoot;
    this.logger = logger;
  }

  private async load(): Promise<RegistryFile> {
    if (this.cache) {
      return this.cache;
    }
    const file = await registryPath(this.repoRoot);
    const repoId = repoIdentity(path.dirname(path.dirname(file)));
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as RegistryFile;
      if (parsed.version !== 1 || !Array.isArray(parsed.features)) {
        throw new Error('Unsupported registry version');
      }
      parsed.counters ??= { featureNumber: 0 };
      this.cache = parsed;
    } catch {
      this.cache = emptyRegistry(repoId);
      await this.save(this.cache);
    }
    return this.cache;
  }

  private async save(registry: RegistryFile): Promise<void> {
    const file = await registryPath(this.repoRoot);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(registry, null, 2), 'utf8');
    await fs.rename(temp, file);
    this.cache = registry;
  }

  async listFeatures(): Promise<FeatureRecord[]> {
    const registry = await this.load();
    return [...registry.features].sort((a, b) => a.number - b.number);
  }

  async getFeature(id: string): Promise<FeatureRecord | undefined> {
    const registry = await this.load();
    return registry.features.find((feature) => feature.id === id);
  }

  async findByWorktree(worktreePath: string): Promise<FeatureRecord | undefined> {
    const registry = await this.load();
    return registry.features.find((feature) => path.resolve(feature.worktreePath) === path.resolve(worktreePath));
  }

  async peekNumber(specDirectories: string[]): Promise<number> {
    const registry = await this.load();
    const highest = await highestFeatureNumber(specDirectories);
    return Math.max(registry.counters.featureNumber, highest) + 1;
  }

  async allocateNumber(specDirectories: string[]): Promise<number> {
    return this.mutex.run(async () => {
      const registry = await this.load();
      const highest = await highestFeatureNumber(specDirectories);
      const next = Math.max(registry.counters.featureNumber, highest) + 1;
      registry.counters.featureNumber = next;
      await this.save(registry);
      return next;
    });
  }

  async addFeature(input: FeatureCreateInput, modelId: string): Promise<FeatureRecord> {
    return this.mutex.run(async () => {
      const registry = await this.load();
      if (registry.features.some((feature) => feature.branch === input.branch)) {
        throw new Error(`A feature already uses branch '${input.branch}'`);
      }
      const now = new Date().toISOString();
      const feature: FeatureRecord = {
        id: randomUUID(),
        repoId: registry.repoId,
        projectRoot: input.projectRoot,
        title: input.title,
        description: input.description,
        slug: input.slug,
        number: input.number,
        branch: input.branch,
        baseRef: input.baseRef,
        baseSha: input.baseSha,
        worktreePath: input.worktreePath,
        specDir: input.specDir,
        ...(input.sourceIssue ? { sourceIssue: input.sourceIssue } : {}),
        status: 'active',
        createdAt: now,
        updatedAt: now,
        model: { default: modelId, perStage: {} },
        git: { autoCommit: 'stage', push: false },
        stages: emptyStages(),
        runs: [],
      };
      registry.features.push(feature);
      await this.save(registry);
      this.logger.info(`Registered feature ${feature.number}-${feature.slug} (${feature.id})`);
      return feature;
    });
  }

  async mutate(id: string, change: (feature: FeatureRecord) => void): Promise<FeatureRecord> {
    return this.mutex.run(async () => {
      const registry = await this.load();
      const feature = registry.features.find((item) => item.id === id);
      if (!feature) {
        throw new Error(`Unknown feature: ${id}`);
      }
      change(feature);
      feature.updatedAt = new Date().toISOString();
      await this.save(registry);
      return feature;
    });
  }

  async setStageStatus(
    id: string,
    stage: StageId,
    status: FeatureRecord['stages'][StageId]['status'],
    error?: string,
  ): Promise<void> {
    await this.mutate(id, (feature) => {
      feature.stages[stage].status = status;
      feature.stages[stage].error = error;
    });
  }

  async remove(id: string): Promise<void> {
    await this.mutex.run(async () => {
      const registry = await this.load();
      registry.features = registry.features.filter((feature) => feature.id !== id);
      await this.save(registry);
    });
  }

  async clearCache(): Promise<void> {
    this.cache = undefined;
    await fs.mkdir(await specflowDir(this.repoRoot), { recursive: true });
  }
}
