import type { FeatureRecord, RunEvent, StageId, StageStatus } from '../types';

export interface StageArtifactView {
  /** Path relative to the worktree root. */
  path: string;
  label: string;
  exists: boolean;
}

export interface StageView {
  id: StageId;
  label: string;
  description: string;
  optional: boolean;
  status: StageStatus;
  error?: string;
  approvedAt?: string;
  artifacts: StageArtifactView[];
}

export interface ArtifactPreview {
  /** Path relative to the feature worktree, using forward slashes. */
  path: string;
  /** File name shown in the preview header. */
  title: string;
  /** Raw UTF-8 file contents. */
  content: string;
  /** True when the file is Markdown and should be rendered. */
  markdown: boolean;
}

export interface ChangeFileView {
  /** Path relative to the feature worktree, using forward slashes. */
  path: string;
  /** Single-letter git status such as M, A, D, R, or ? for untracked. */
  status: string;
  additions: number;
  deletions: number;
}

export interface CommitView {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface FeatureChangesPayload {
  branch: string;
  baseRef: string;
  /** Resolved base commit used for the comparison. */
  baseSha?: string;
  ahead: number;
  behind: number;
  commits: CommitView[];
  working: ChangeFileView[];
  diff: string;
  diffLabel: string;
  selectedCommit?: string;
  selectedCommitSubject?: string;
  truncated: boolean;
}

export interface FeatureDetailPayload {
  feature: FeatureRecord;
  stages: StageView[];
  events: RunEvent[];
  runs: string[];
  runId?: string;
  model: string;
  hasSpecKit: boolean;
}

export interface DashboardPayload {
  repoName: string;
  repoPath: string;
  features: FeatureRecord[];
  defaultModel: string;
  hasSpecKit: boolean;
  /** True when the extension runs from a source checkout that can build a VSIX. */
  devMode: boolean;
  error?: string;
  /** True when no git repository is selected yet and the user should pick a project. */
  needsProject?: boolean;
}

export interface StateMessage {
  type: 'state';
  payload: DashboardPayload | FeatureDetailPayload;
}

export interface ToastMessage {
  type: 'toast';
  kind: 'info' | 'success' | 'error';
  message: string;
}

export interface PreviewMessage {
  type: 'preview';
  payload: ArtifactPreview;
}

export interface ChangesMessage {
  type: 'changes';
  payload: FeatureChangesPayload;
}

export type HostToWebviewMessage = StateMessage | ToastMessage | PreviewMessage | ChangesMessage;

export type DashboardToHostMessage =
  | { type: 'ready' }
  | { type: 'newRequirement' }
  | { type: 'initProject' }
  | { type: 'selectProject' }
  | { type: 'deleteRequirement'; featureId: string }
  | { type: 'viewChanges'; featureId: string }
  | { type: 'openFeature'; featureId: string }
  | { type: 'runStage'; featureId: string }
  | { type: 'approve'; featureId: string }
  | { type: 'cancel'; featureId: string }
  | { type: 'refresh' }
  | { type: 'reconcile' }
  | { type: 'selectModel' }
  | { type: 'openSettings' }
  | { type: 'buildVsix' }
  | { type: 'openExternal'; href: string };

export type FeatureToHostMessage =
  | { type: 'ready' }
  | { type: 'runNext' }
  | { type: 'runStage'; stage: StageId }
  | { type: 'approve' }
  | { type: 'requestChanges' }
  | { type: 'rerun' }
  | { type: 'previewArtifact'; path?: string }
  | { type: 'openInEditor'; path: string }
  | { type: 'openExternal'; href: string }
  | { type: 'initProject' }
  | { type: 'openWorktree' }
  | { type: 'showRunLog' }
  | { type: 'showChanges'; commit?: string }
  | { type: 'cancel' }
  | { type: 'archive' }
  | { type: 'deleteRequirement' }
  | { type: 'selectRun'; runId: string }
  | { type: 'selectModel' };
