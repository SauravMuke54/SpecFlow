export const STAGE_IDS = [
  'constitution',
  'specify',
  'clarify',
  'plan',
  'checklist',
  'tasks',
  'analyze',
  'implement',
  'converge',
] as const;

export type StageId = (typeof STAGE_IDS)[number];

export const STAGE_ORDER: StageId[] = [
  'constitution',
  'specify',
  'clarify',
  'plan',
  'checklist',
  'tasks',
  'analyze',
  'implement',
  'converge',
];

export type StageStatus =
  'pending' | 'running' | 'awaiting_review' | 'approved' | 'changes_requested' | 'stale' | 'failed' | 'cancelled';

export type IssueProvider = 'github' | 'gitlab';

export interface FeatureSourceIssue {
  provider: IssueProvider;
  /** Canonical issue URL on github.com or gitlab.com. */
  url: string;
  /** Repository (`owner/repo`) or project (`group/project`) path. */
  projectPath: string;
  number: number;
}

export interface StageState {
  status: StageStatus;
  artifactHashes: Record<string, string>;
  approvedAt?: string;
  lastRunId?: string;
  error?: string;
}

export interface FeatureRecord {
  id: string;
  repoId: string;
  projectRoot: string;
  title: string;
  description: string;
  slug: string;
  number: number;
  branch: string;
  baseRef: string;
  baseSha: string;
  worktreePath: string;
  specDir: string;
  /** Issue this requirement was imported from, when created from a GitHub or GitLab issue URL. */
  sourceIssue?: FeatureSourceIssue;
  status: 'active' | 'done' | 'archived';
  /** Set by reconciliation when the registered worktree is gone. */
  worktreeMissing?: boolean;
  createdAt: string;
  updatedAt: string;
  model: {
    default: string;
    perStage: Partial<Record<StageId, string>>;
  };
  git: {
    autoCommit: 'off' | 'stage' | 'task';
    push: boolean;
  };
  stages: Record<StageId, StageState>;
  runs: string[];
}

export type RunEvent =
  | { ts: string; type: 'stage_started'; stage: StageId; model: string; promptHash: string }
  | { ts: string; type: 'text'; text: string }
  | { ts: string; type: 'tool_call'; name: string; input: unknown; approved: boolean }
  | { ts: string; type: 'tool_result'; name: string; ok: boolean; summary: string }
  | { ts: string; type: 'file_changed'; path: string; beforeHash?: string; afterHash?: string }
  | { ts: string; type: 'stage_awaiting_review'; artifacts: string[] }
  | { ts: string; type: 'stage_approved'; stage: StageId }
  | { ts: string; type: 'error'; message: string }
  | { ts: string; type: 'stage_cancelled'; stage: StageId };

export interface GateResult {
  ok: boolean;
  reason?: string;
  warnings?: string[];
}

export interface FeatureCreateInput {
  projectRoot: string;
  title: string;
  description: string;
  slug: string;
  branch: string;
  baseRef: string;
  baseSha: string;
  worktreePath: string;
  specDir: string;
  number: number;
  sourceIssue?: FeatureSourceIssue;
}

export function emptyStages(): Record<StageId, StageState> {
  const result = {} as Record<StageId, StageState>;
  for (const id of STAGE_IDS) {
    result[id] = { status: 'pending', artifactHashes: {} };
  }
  return result;
}
