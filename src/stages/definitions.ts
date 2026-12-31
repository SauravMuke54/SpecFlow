import type { StageId } from '../types';

export interface StageDefinition {
  id: StageId;
  label: string;
  description: string;
  command: string;
  optional: boolean;
  consumes: StageId[];
  produces: string[];
  budget: { iterations: number; tokens: number };
}

export const STAGE_DEFINITIONS: Record<StageId, StageDefinition> = {
  constitution: {
    id: 'constitution',
    label: 'Constitution',
    description: 'Define project principles and non-negotiable constraints.',
    command: 'speckit.constitution',
    optional: false,
    consumes: [],
    produces: ['.specify/memory/constitution.md'],
    budget: { iterations: 20, tokens: 60_000 },
  },
  specify: {
    id: 'specify',
    label: 'Specify',
    description: 'Turn the requirement into a clear, testable specification.',
    command: 'speckit.specify',
    optional: false,
    consumes: ['constitution'],
    produces: ['spec.md', 'checklists/requirements.md'],
    budget: { iterations: 30, tokens: 80_000 },
  },
  clarify: {
    id: 'clarify',
    label: 'Clarify',
    description: 'Resolve ambiguities and open questions in the spec.',
    command: 'speckit.clarify',
    optional: true,
    consumes: ['specify'],
    produces: ['spec.md'],
    budget: { iterations: 20, tokens: 60_000 },
  },
  plan: {
    id: 'plan',
    label: 'Plan',
    description: 'Design the technical approach, data model, and contracts.',
    command: 'speckit.plan',
    optional: false,
    consumes: ['specify', 'clarify'],
    produces: ['plan.md', 'research.md', 'data-model.md', 'quickstart.md'],
    budget: { iterations: 40, tokens: 120_000 },
  },
  checklist: {
    id: 'checklist',
    label: 'Checklist',
    description: 'Generate quality checklists for the requirement.',
    command: 'speckit.checklist',
    optional: true,
    consumes: ['plan'],
    produces: ['checklists'],
    budget: { iterations: 20, tokens: 60_000 },
  },
  tasks: {
    id: 'tasks',
    label: 'Tasks',
    description: 'Break the plan into an ordered, executable task list.',
    command: 'speckit.tasks',
    optional: false,
    consumes: ['plan', 'checklist'],
    produces: ['tasks.md'],
    budget: { iterations: 25, tokens: 80_000 },
  },
  analyze: {
    id: 'analyze',
    label: 'Analyze',
    description: 'Cross-check spec, plan, and tasks for consistency.',
    command: 'speckit.analyze',
    optional: true,
    consumes: ['tasks'],
    produces: [],
    budget: { iterations: 20, tokens: 80_000 },
  },
  implement: {
    id: 'implement',
    label: 'Implement',
    description: 'Execute tasks in the worktree and update progress.',
    command: 'speckit.implement',
    optional: false,
    consumes: ['tasks', 'analyze'],
    produces: ['tasks.md'],
    budget: { iterations: 120, tokens: 300_000 },
  },
  converge: {
    id: 'converge',
    label: 'Converge',
    description: 'Close gaps and reconcile the final implementation.',
    command: 'speckit.converge',
    optional: true,
    consumes: ['implement'],
    produces: ['tasks.md'],
    budget: { iterations: 40, tokens: 100_000 },
  },
};

export function nextStage(id: StageId): StageId | undefined {
  const order = Object.keys(STAGE_DEFINITIONS) as StageId[];
  const index = order.indexOf(id);
  return index === -1 ? undefined : order[index + 1];
}
