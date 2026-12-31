import path from 'node:path';
import type { FeatureRecord, GateResult } from '../types';
import type { StageDefinition } from './definitions';
import { checklistStats, extractClarifications, listFiles, parseTasks, readIfExists } from './parsers';

export async function validateArtifacts(
  stage: StageDefinition,
  feature: FeatureRecord,
  worktreePath: string,
): Promise<GateResult> {
  const specDir = path.join(worktreePath, feature.specDir);
  const warnings: string[] = [];
  const missing: string[] = [];

  for (const artifact of stage.produces) {
    if (artifact === 'checklists') {
      const files = await listFiles(path.join(specDir, 'checklists'));
      if (files.length === 0) {
        missing.push('checklists/ (no checklist files found)');
      }
      continue;
    }
    const absolute = path.isAbsolute(artifact)
      ? artifact
      : artifact.startsWith('.specify/') || artifact.startsWith('specs/')
        ? path.join(worktreePath, artifact)
        : path.join(specDir, artifact);
    if ((await readIfExists(absolute)) === undefined) {
      missing.push(path.relative(worktreePath, absolute));
    }
  }

  if (stage.id === 'specify' || stage.id === 'clarify') {
    const spec = await readIfExists(path.join(specDir, 'spec.md'));
    if (spec) {
      const clarifications = extractClarifications(spec);
      if (clarifications.length > 0) {
        return {
          ok: false,
          reason: `${clarifications.length} unresolved clarification marker(s) remain in spec.md`,
          warnings,
        };
      }
      const checklist = await readIfExists(path.join(specDir, 'checklists', 'requirements.md'));
      if (checklist) {
        const stats = checklistStats(checklist);
        if (stats.done < stats.total) {
          warnings.push(`Spec quality checklist: ${stats.done}/${stats.total} items checked`);
        }
      }
    }
  }

  if (stage.id === 'tasks') {
    const tasksFile = await readIfExists(path.join(specDir, 'tasks.md'));
    if (tasksFile) {
      const parsed = parseTasks(tasksFile);
      if (parsed.tasks.length === 0) {
        missing.push('tasks.md (no T### tasks found)');
      } else {
        warnings.push(`${parsed.tasks.length} tasks across ${parsed.phases.length} phase(s)`);
      }
    }
  }

  if (stage.id === 'implement') {
    const tasksFile = await readIfExists(path.join(specDir, 'tasks.md'));
    if (tasksFile) {
      const parsed = parseTasks(tasksFile);
      const remaining = parsed.tasks.filter((task) => !task.done).length;
      if (remaining > 0) {
        warnings.push(`${remaining} task(s) are still unchecked`);
      }
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      reason: `Missing expected artifact(s): ${missing.join(', ')}`,
      warnings,
    };
  }

  return { ok: true, warnings };
}
