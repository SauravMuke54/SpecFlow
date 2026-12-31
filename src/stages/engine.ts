import * as path from 'node:path';
import * as vscode from 'vscode';
import { type ApprovalPolicy, ApprovalService } from '../agent/approvals';
import { type LoopResult, runAgentLoop } from '../agent/loop';
import type { ModelClient } from '../agent/modelClient';
import { askUserViaQuickPick, BUILTIN_TOOLS } from '../agent/tools/builtin';
import type { ToolContext } from '../agent/tools/types';
import { stageAndCommit } from '../git/gitCli';
import { locateSpecKit } from '../speckit/locator';
import { buildStagePrompt } from '../speckit/promptBuilder';
import { provisionSpecKit } from '../speckit/provision';
import type { Registry } from '../state/registry';
import { newRunId, type RunStore } from '../state/runStore';
import type { GateResult, RunEvent, StageId } from '../types';
import { toErrorMessage } from '../util/errors';
import type { Logger } from '../util/logger';
import { recoverMisplacedSpecArtifacts } from './artifacts';
import { STAGE_DEFINITIONS } from './definitions';
import { validateArtifacts } from './gates';
import { fileHash } from './parsers';

export interface StageEngineConfig {
  autoCommit: 'off' | 'stage' | 'task';
  commandApproval: ApprovalPolicy;
  commandAllowlist: string[];
  retainRuns: number;
  contextMaxFiles: number;
}

export interface StageEngineDeps {
  registry: Registry;
  runStore: RunStore;
  modelClient: ModelClient;
  logger: Logger;
  config: StageEngineConfig;
  worktreePath: (featureId: string) => string;
  onEvent?: (featureId: string, event: RunEvent) => void;
}

export interface RunStageParams {
  featureId: string;
  stage: StageId;
  args: string;
  feedback?: string;
  token: vscode.CancellationToken;
}

export interface StageRunResult {
  runId: string;
  loop: LoopResult;
  gate: GateResult;
}

export class StageEngine {
  constructor(private readonly deps: StageEngineDeps) {}

  async run(params: RunStageParams): Promise<StageRunResult> {
    const { featureId, stage, token } = params;
    const feature = await this.deps.registry.getFeature(featureId);
    if (!feature) {
      throw new Error(`Unknown feature: ${featureId}`);
    }
    const definition = STAGE_DEFINITIONS[stage];
    const worktreePath = this.deps.worktreePath(featureId);
    const runId = newRunId();
    const emit = async (event: RunEvent): Promise<void> => {
      await this.deps.runStore.append(featureId, runId, event);
      this.deps.onEvent?.(featureId, event);
    };

    await this.deps.registry.mutate(featureId, (item) => {
      item.stages[stage].status = 'running';
      item.stages[stage].error = undefined;
      item.stages[stage].lastRunId = runId;
      item.runs.push(runId);
    });

    try {
      // Existing worktrees may predate this checkout's Spec Kit install (or
      // `.specify`/integration files may still be uncommitted in the project),
      // so make sure the worktree has the scripts and templates prompts expect.
      const provisioned = await provisionSpecKit(feature.projectRoot, worktreePath);
      if (provisioned.copied.length > 0) {
        this.deps.logger.info(
          `Copied ${provisioned.copied.length} Spec Kit file(s) into ${worktreePath}: ${provisioned.copied.slice(0, 8).join(', ')}${provisioned.copied.length > 8 ? ', …' : ''}`,
        );
      }
      const layout = (await locateSpecKit(worktreePath)) ?? (await locateSpecKit(feature.projectRoot));
      if (!layout) {
        throw new Error('Spec Kit is not initialized. Run "SpecFlow: Initialize Spec Kit" first.');
      }
      const { prompt, hash } = await buildStagePrompt({
        stage: definition,
        layout,
        feature,
        args: params.args,
        worktreePath,
        feedback: params.feedback,
      });
      const model = await this.deps.modelClient.select(stage, feature);
      await emit({
        ts: new Date().toISOString(),
        type: 'stage_started',
        stage,
        model: `${model.vendor}/${model.name}`,
        promptHash: hash,
      });

      const changedFiles = new Map<string, { beforeHash?: string; afterHash?: string }>();
      const context: ToolContext = {
        cwd: worktreePath,
        feature,
        token,
        approvals: new ApprovalService(
          this.deps.config.commandApproval,
          this.deps.config.commandAllowlist,
          this.deps.logger,
        ),
        logger: this.deps.logger,
        askUser: (question, options) => askUserViaQuickPick(question, options ?? []),
        completion: {},
        onFileChanged: async (relativePath, beforeHash, afterHash) => {
          changedFiles.set(relativePath, { beforeHash, afterHash });
          await emit({ ts: new Date().toISOString(), type: 'file_changed', path: relativePath, beforeHash, afterHash });
        },
      };

      const loop = await runAgentLoop({
        model,
        messages: [vscode.LanguageModelChatMessage.User(prompt)],
        tools: BUILTIN_TOOLS,
        context,
        token,
        budget: definition.budget,
        onEvent: emit,
        logger: this.deps.logger,
      });

      if (loop.cancelled) {
        await this.deps.registry.setStageStatus(featureId, stage, 'cancelled');
        await emit({ ts: new Date().toISOString(), type: 'stage_cancelled', stage });
        return { runId, loop, gate: { ok: false, reason: 'Run cancelled' } };
      }

      // If the model nevertheless wrote into a sibling specs directory, move
      // the untracked artifacts back to the feature's canonical directory.
      const recovered = await recoverMisplacedSpecArtifacts(feature, definition, worktreePath);
      if (recovered.moved.length > 0 || recovered.removed.length > 0) {
        this.deps.logger.warn(
          `Normalized misplaced spec artifacts in ${worktreePath}: moved ${recovered.moved
            .map((item) => `${item.from} -> ${item.to}`)
            .join(', ')}${recovered.removed.length ? `; removed duplicates ${recovered.removed.join(', ')}` : ''}`,
        );
      }
      for (const item of recovered.moved) {
        const afterHash = await fileHash(path.join(worktreePath, item.to));
        changedFiles.set(item.to, { afterHash });
        await emit({
          ts: new Date().toISOString(),
          type: 'file_changed',
          path: item.to,
          beforeHash: undefined,
          afterHash,
        });
      }

      const artifactHashes: Record<string, string> = {};
      for (const [relative, hashes] of changedFiles) {
        if (hashes.afterHash) {
          artifactHashes[relative] = hashes.afterHash;
        }
      }
      for (const artifact of definition.produces) {
        if (artifact === 'checklists') {
          continue;
        }
        const absolute = artifact.startsWith('.specify/')
          ? path.join(worktreePath, artifact)
          : path.join(worktreePath, feature.specDir, artifact);
        const hash = await fileHash(absolute);
        if (hash) {
          artifactHashes[path.relative(worktreePath, absolute)] = hash;
        }
      }

      const gate = await validateArtifacts(definition, feature, worktreePath);
      const status = gate.ok ? 'awaiting_review' : 'failed';
      await this.deps.registry.mutate(featureId, (item) => {
        item.stages[stage].status = status;
        item.stages[stage].error = gate.ok ? undefined : gate.reason;
        item.stages[stage].artifactHashes = artifactHashes;
      });

      if (gate.ok) {
        await emit({
          ts: new Date().toISOString(),
          type: 'stage_awaiting_review',
          artifacts: Object.keys(artifactHashes),
        });
        if (this.deps.config.autoCommit !== 'off') {
          await stageAndCommit(worktreePath, `[SpecFlow] ${definition.label}: ${feature.slug}`);
        }
      } else {
        await emit({ ts: new Date().toISOString(), type: 'error', message: gate.reason ?? 'Stage validation failed' });
      }

      await this.deps.runStore.prune(featureId, this.deps.config.retainRuns);
      return { runId, loop, gate };
    } catch (error) {
      const message = toErrorMessage(error);
      this.deps.logger.error(`Stage ${stage} failed`, error);
      await this.deps.registry.setStageStatus(featureId, stage, 'failed', message);
      await emit({ ts: new Date().toISOString(), type: 'error', message });
      return {
        runId,
        loop: { completed: false, artifacts: [], iterations: 0, responseText: '', cancelled: false },
        gate: { ok: false, reason: message },
      };
    }
  }
}
