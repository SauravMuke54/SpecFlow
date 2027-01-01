import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { STAGE_DEFINITIONS } from '../stages/definitions';
import { failedStage, nextRequiredStage, reviewStage, runningStage } from '../stages/flow';
import { type FeatureRecord, type RunEvent, STAGE_IDS, type StageId } from '../types';
import { FEATURE_GROUP_LABELS, type FeatureGroup, featureGroup } from '../ui/featureView';
import type {
  ArtifactPreview,
  FeatureChangesPayload,
  FeatureDetailPayload,
  FeatureToHostMessage,
  HostToWebviewMessage,
  StageView,
} from '../ui/messages';
import {
  escapeHtml,
  formatRelativeTime,
  getVsCodeApi,
  ICONS,
  pillHtml,
  showToast,
  sourceIssueLabel,
  statusLabel,
  statusTone,
  type Tone,
  truncate,
} from './shared';

interface PersistedState {
  featureId?: string;
  runId?: string;
}

const api = getVsCodeApi<PersistedState>();
const root = document.getElementById('root');
const featureId = api.getState()?.featureId ?? root?.dataset.featureId;
if (featureId) {
  api.setState({ ...(api.getState() ?? {}), featureId });
}
let payload: FeatureDetailPayload | undefined;
let logStick = true;
let busy: string | undefined;
let lastRenderedRun: string | undefined;
let preview: ArtifactPreview | undefined;
let previewMode: 'rendered' | 'source' = 'rendered';
let previewHost: HTMLElement | undefined;
let previewReturnFocus: HTMLElement | null = null;
let changes: FeatureChangesPayload | undefined;
let changesHost: HTMLElement | undefined;
let changesReturnFocus: HTMLElement | null = null;

const GROUP_TONE: Record<FeatureGroup, Tone> = {
  Running: 'blue',
  'In review': 'amber',
  Attention: 'red',
  Draft: 'neutral',
  Done: 'green',
  Archived: 'neutral',
  'Missing worktrees': 'red',
};

function post(message: FeatureToHostMessage): void {
  api.postMessage(message);
}

function stageLabel(stage: StageId): string {
  return STAGE_DEFINITIONS[stage].label;
}

function withClass(svg: string, className: string): string {
  return svg.replace('<svg ', `<svg class="${className}" `);
}

function nodeContent(stage: StageView, index: number): string {
  switch (stage.status) {
    case 'approved':
      return ICONS.check;
    case 'awaiting_review':
      return ICONS.eye;
    case 'running':
      return withClass(ICONS.clock, 'spin');
    case 'failed':
      return ICONS.x;
    case 'changes_requested':
      return ICONS.edit;
    case 'stale':
      return ICONS.refresh;
    case 'cancelled':
      return ICONS.stop;
    default:
      return String(index + 1);
  }
}

function renderArtifacts(stage: StageView): string {
  if (stage.artifacts.length === 0) {
    return '';
  }
  const chips = stage.artifacts
    .map((artifact) => {
      const label = artifact.label;
      if (artifact.exists) {
        return `<button class="artifact" data-artifact-path="${escapeHtml(artifact.path)}" title="Open ${escapeHtml(artifact.path)}">${ICONS.file}<span>${escapeHtml(label)}</span></button>`;
      }
      return `<span class="artifact missing" title="${escapeHtml(artifact.path)} is not present yet">${ICONS.file}<span>${escapeHtml(label)}</span></span>`;
    })
    .join('');
  return `<div class="artifact-row">${chips}</div>`;
}

function renderStageSide(stage: StageView, feature: FeatureRecord, running: boolean): string {
  const disabled = running || Boolean(feature.worktreeMissing) || feature.status === 'archived';
  if (stage.status === 'awaiting_review') {
    return `<div class="stage-side"><button class="btn btn-primary btn-xs" data-feature-action="approve" title="Approve ${escapeHtml(stage.label)}"${disabled ? ' disabled' : ''}>${ICONS.check}<span>Approve</span></button></div>`;
  }
  if (stage.status === 'running') {
    return `<div class="stage-side"><span class="icon-btn sm" aria-hidden="true">${withClass(ICONS.clock, 'spin')}</span></div>`;
  }
  const verb = stage.status === 'pending' ? 'Run' : 'Re-run';
  return `<div class="stage-side"><button class="icon-btn sm" data-feature-action="run-stage" data-stage="${stage.id}" title="${verb} ${escapeHtml(stage.label)}" aria-label="${verb} ${escapeHtml(stage.label)}"${disabled ? ' disabled' : ''}>${ICONS.play}</button></div>`;
}

function renderStages(feature: FeatureRecord, stages: StageView[]): string {
  const running = Boolean(runningStage(feature));
  const rows = stages
    .map((stage, index) => {
      const tone = statusTone(stage.status);
      const tag = stage.optional && stage.status === 'pending' ? '<span class="stage-tag">Optional</span>' : '';
      const approvedAt = stage.approvedAt
        ? `<span class="stage-tag" title="${escapeHtml(stage.approvedAt)}">Approved ${escapeHtml(formatRelativeTime(stage.approvedAt))}</span>`
        : '';
      return `
        <li class="stage-row is-${stage.status}">
          <div class="stage-rail"><span class="stage-node ${stage.status}">${nodeContent(stage, index)}</span></div>
          <div class="stage-main">
            <div class="stage-head">
              <span class="stage-name">${escapeHtml(stage.label)}</span>
              ${pillHtml(statusLabel(stage.status), tone)}
              ${tag}
              ${approvedAt}
            </div>
            <div class="stage-desc">${escapeHtml(stage.description)}</div>
            ${stage.error ? `<div class="stage-error">${escapeHtml(stage.error)}</div>` : ''}
            ${renderArtifacts(stage)}
          </div>
          ${renderStageSide(stage, feature, running)}
        </li>`;
    })
    .join('');
  return `<ol class="stages">${rows}</ol>`;
}

interface LogEntry {
  html: string;
}

function logRow(type: string, glyph: string, content: string, extraClass = ''): LogEntry {
  return {
    html: `<div class="log-item log-${type}${extraClass ? ` ${extraClass}` : ''}"><span class="log-glyph">${glyph}</span><div class="log-content">${content}</div></div>`,
  };
}

function renderLogItems(events: RunEvent[]): LogEntry[] {
  const entries: LogEntry[] = [];
  let pendingText = '';
  const flushText = (): void => {
    if (pendingText) {
      entries.push(logRow('text', '', escapeHtml(pendingText)));
      pendingText = '';
    }
  };

  for (const event of events) {
    if (event.type === 'text') {
      pendingText += event.text;
      continue;
    }
    flushText();
    switch (event.type) {
      case 'stage_started':
        entries.push(
          logRow(
            'stage_started',
            ICONS.play,
            `Started <strong>${escapeHtml(stageLabel(event.stage))}</strong> · ${escapeHtml(event.model)}`,
          ),
        );
        break;
      case 'tool_call': {
        let input = '';
        try {
          input = JSON.stringify(event.input);
        } catch {
          input = String(event.input);
        }
        entries.push(
          logRow(
            'tool_call',
            ICONS.terminal,
            `<span class="tool-name">${escapeHtml(event.name)}</span> ${escapeHtml(truncate(input ?? '', 260))}`,
          ),
        );
        break;
      }
      case 'tool_result':
        entries.push(
          logRow(
            'tool_result',
            event.ok ? ICONS.check : ICONS.x,
            `<strong>${escapeHtml(event.name)}</strong> · ${escapeHtml(truncate(event.summary, 1200))}`,
            event.ok ? 'ok' : 'err',
          ),
        );
        break;
      case 'file_changed':
        entries.push(logRow('file_changed', ICONS.edit, escapeHtml(event.path)));
        break;
      case 'stage_awaiting_review':
        entries.push(
          logRow(
            'stage_awaiting_review',
            ICONS.eye,
            escapeHtml(
              event.artifacts.length > 0 ? `Ready for review · ${event.artifacts.join(', ')}` : 'Ready for review',
            ),
          ),
        );
        break;
      case 'stage_approved':
        entries.push(
          logRow('stage_approved', ICONS.check, `Approved <strong>${escapeHtml(stageLabel(event.stage))}</strong>`),
        );
        break;
      case 'error':
        entries.push(logRow('error', ICONS.alert, escapeHtml(event.message)));
        break;
      case 'stage_cancelled':
        entries.push(
          logRow('stage_cancelled', ICONS.stop, `Cancelled <strong>${escapeHtml(stageLabel(event.stage))}</strong>`),
        );
        break;
    }
  }
  flushText();
  return entries;
}

function runLabel(runId: string, index: number): string {
  const stamp = runId.slice(-6);
  return index === 0 ? `Latest · ${stamp}` : `Run ${stamp}`;
}

function renderLog(feature: FeatureRecord, events: RunEvent[]): string {
  const running = runningStage(feature);
  const entries = renderLogItems(events);
  const body =
    entries.length > 0
      ? entries.map((entry) => entry.html).join('')
      : `<div class="log-empty"><div class="empty-icon">${ICONS.inbox}</div><div><strong>No activity yet</strong><br/>Run a stage to see the model's output, tool calls, and file changes stream here.</div></div>`;

  const runSelect =
    payload && payload.runs.length > 1
      ? `<select class="run-select" data-run-select aria-label="Select run">${payload.runs
          .map(
            (runId, index) =>
              `<option value="${escapeHtml(runId)}"${runId === payload?.runId ? ' selected' : ''}>${escapeHtml(runLabel(runId, index))}</option>`,
          )
          .join('')}</select>`
      : payload?.runId
        ? `<span class="mono" title="Run ${escapeHtml(payload.runId)}">${escapeHtml(runLabel(payload.runId, 0))}</span>`
        : '';

  return `
    <section class="panel log-panel" aria-label="Run activity">
      <div class="panel-head">
        <h2 class="panel-title">Activity</h2>
        <div class="panel-meta">
          ${runSelect}
          ${running ? `<button class="btn btn-ghost btn-xs btn-danger" data-feature-action="cancel">${ICONS.stop}<span>Cancel</span></button>` : ''}
        </div>
      </div>
      <div class="log-body" data-log-body>${body}</div>
    </section>`;
}

/* ------------------------------------------------------- artifact preview */

function slugifyHeading(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\w\- ]+/g, '')
    .replace(/\s+/g, '-');
  return slug || 'section';
}

function renderMarkdown(source: string): string {
  const raw = marked.parse(source, { async: false, gfm: true, breaks: false }) as string;
  const clean = DOMPurify.sanitize(raw);
  const template = document.createElement('template');
  template.innerHTML = clean;
  const used = new Map<string, number>();
  template.content.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading) => {
    const base = slugifyHeading(heading.textContent ?? '');
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    heading.id = count === 0 ? base : `${base}-${count}`;
  });
  return template.innerHTML;
}

function normalizeRelativePath(input: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(input);
  } catch {
    decoded = input;
  }
  const parts: string[] = [];
  for (const segment of decoded.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (parts.length === 0) {
        return undefined;
      }
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.length > 0 ? parts.join('/') : undefined;
}

function ensurePreviewHost(): HTMLElement {
  if (!previewHost) {
    previewHost = document.createElement('div');
    previewHost.className = 'preview-backdrop';
    previewHost.setAttribute('data-preview-backdrop', '');
    previewHost.setAttribute('aria-hidden', 'true');
    document.body.appendChild(previewHost);
  }
  return previewHost;
}

function closePreview(): void {
  preview = undefined;
  if (previewHost) {
    previewHost.classList.remove('open');
    previewHost.setAttribute('aria-hidden', 'true');
    previewHost.innerHTML = '';
  }
  previewReturnFocus?.focus?.();
  previewReturnFocus = null;
}

function renderPreview(): void {
  const host = ensurePreviewHost();
  if (!preview) {
    closePreview();
    return;
  }
  const mode: 'rendered' | 'source' = preview.markdown ? previewMode : 'source';
  const body =
    mode === 'rendered'
      ? `<article class="md-body">${renderMarkdown(preview.content)}</article>`
      : `<pre class="preview-source"><code>${escapeHtml(preview.content)}</code></pre>`;
  const tabs = preview.markdown
    ? `<div class="preview-tabs" role="tablist" aria-label="Preview mode">
        <button class="preview-tab${mode === 'rendered' ? ' active' : ''}" data-preview-mode="rendered" role="tab" aria-selected="${mode === 'rendered'}">Preview</button>
        <button class="preview-tab${mode === 'source' ? ' active' : ''}" data-preview-mode="source" role="tab" aria-selected="${mode === 'source'}">Source</button>
      </div>`
    : '<span class="preview-tag">Source</span>';
  host.innerHTML = `
    <div class="preview-modal" role="dialog" aria-modal="true" aria-label="Preview ${escapeHtml(preview.title)}" tabindex="-1">
      <header class="preview-head">
        <div class="preview-heading">
          <span class="preview-file-icon">${ICONS.file}</span>
          <div class="preview-heading-text">
            <div class="preview-title">${escapeHtml(preview.title)}</div>
            <div class="preview-path mono" title="${escapeHtml(preview.path)}">${escapeHtml(preview.path)}</div>
          </div>
        </div>
        <div class="preview-tools">
          ${tabs}
          <button class="btn btn-secondary btn-sm" data-preview-editor title="Open this file in the VS Code editor">${ICONS.external}<span>Open in editor</span></button>
          <button class="icon-btn" data-preview-close title="Close preview (Esc)" aria-label="Close preview">${ICONS.x}</button>
        </div>
      </header>
      <div class="preview-body" data-preview-body>${body}</div>
    </div>`;
  host.classList.add('open');
  host.setAttribute('aria-hidden', 'false');
  const dialog = host.querySelector<HTMLElement>('.preview-modal');
  dialog?.focus({ preventScroll: true });
}

function openPreview(next: ArtifactPreview): void {
  const active = document.activeElement;
  previewReturnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
  preview = next;
  previewMode = next.markdown ? 'rendered' : 'source';
  renderPreview();
}

function handlePreviewLink(href: string): void {
  if (!preview) {
    return;
  }
  const value = href.trim();
  if (!value) {
    return;
  }
  if (value.startsWith('#')) {
    const id = normalizeRelativePath(value.slice(1));
    if (id) {
      const target = document.getElementById(id);
      target?.scrollIntoView({ block: 'start' });
    }
    return;
  }
  if (/^(https?:|mailto:)/i.test(value)) {
    post({ type: 'openExternal', href: value });
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    showToast('Only web and relative links can be opened from the preview.', 'info');
    return;
  }
  const rawPath = value.split('#')[0] ?? '';
  const directory = preview.path.split('/').slice(0, -1).join('/');
  const resolved = normalizeRelativePath(directory ? `${directory}/${rawPath}` : rawPath);
  if (resolved) {
    post({ type: 'previewArtifact', path: resolved });
  } else {
    showToast('That link points outside the feature worktree.', 'error');
  }
}

/* ----------------------------------------------------------- change history */

function ensureChangesHost(): HTMLElement {
  if (!changesHost) {
    changesHost = document.createElement('div');
    changesHost.className = 'preview-backdrop changes-backdrop';
    changesHost.setAttribute('data-changes-backdrop', '');
    changesHost.setAttribute('aria-hidden', 'true');
    document.body.appendChild(changesHost);
  }
  return changesHost;
}

function closeChanges(): void {
  changes = undefined;
  if (changesHost) {
    changesHost.classList.remove('open');
    changesHost.setAttribute('aria-hidden', 'true');
    changesHost.innerHTML = '';
  }
  changesReturnFocus?.focus?.();
  changesReturnFocus = null;
}

function renderDiffLines(patch: string): string {
  return patch
    .split(/\r?\n/)
    .map((line) => {
      let cls = 'diff-line';
      if (
        line.startsWith('+++') ||
        line.startsWith('---') ||
        line.startsWith('diff ') ||
        line.startsWith('index ') ||
        line.startsWith('commit ') ||
        line.startsWith('Author:') ||
        line.startsWith('Date:')
      ) {
        cls += ' diff-meta';
      } else if (line.startsWith('@@')) {
        cls += ' diff-hunk';
      } else if (line.startsWith('+')) {
        cls += ' diff-add';
      } else if (line.startsWith('-')) {
        cls += ' diff-del';
      }
      return `<span class="${cls}">${line ? escapeHtml(line) : ' '}</span>`;
    })
    .join('');
}

function renderChanges(): void {
  const host = ensureChangesHost();
  const data = changes;
  if (!data) {
    closeChanges();
    return;
  }

  const aheadLabel = `${data.ahead} commit${data.ahead === 1 ? '' : 's'} ahead`;
  const behindLabel = data.behind > 0 ? ` · ${data.behind} behind` : '';
  const selected = Boolean(data.selectedCommit);
  const title = selected ? data.selectedCommitSubject || 'Commit details' : 'Change history';

  const commitsHtml = data.commits.length
    ? `<div class="commit-list">${data.commits
        .map((commit) => {
          const active = data.selectedCommit === commit.hash;
          return `<button type="button" class="commit-item${active ? ' active' : ''}" data-commit-hash="${escapeHtml(commit.hash)}" title="${escapeHtml(commit.subject)}">
            <span class="commit-dot"></span>
            <span class="commit-main">
              <span class="commit-subject">${escapeHtml(commit.subject)}</span>
              <span class="commit-meta mono">${escapeHtml(commit.shortHash)} · ${escapeHtml(commit.author)}${commit.date ? ` · ${escapeHtml(formatRelativeTime(commit.date))}` : ''}</span>
              <span class="commit-stat">${commit.filesChanged} file${commit.filesChanged === 1 ? '' : 's'} <span class="stat-add">+${commit.additions}</span> <span class="stat-del">-${commit.deletions}</span></span>
            </span>
          </button>`;
        })
        .join('')}</div>`
    : `<div class="changes-empty">No commits since ${escapeHtml(data.baseRef)} yet. Stage runs create commits as they finish.</div>`;

  const workingHtml = data.working.length
    ? `<ul class="working-list">${data.working
        .map(
          (file) => `<li class="working-item">
            <span class="file-status status-${escapeHtml(file.status.toLowerCase())}">${escapeHtml(file.status)}</span>
            <span class="working-path mono" title="${escapeHtml(file.path)}">${escapeHtml(file.path)}</span>
          </li>`,
        )
        .join(
          '',
        )}</ul>${data.working.some((file) => file.status === '?') ? '<div class="changes-note">Untracked files are listed here but not included in the diff.</div>' : ''}`
    : '<div class="changes-empty">Working tree is clean.</div>';

  const diffHtml = data.diff.trim()
    ? `<pre class="preview-source diff-view"><code>${renderDiffLines(data.diff)}</code></pre>`
    : '<div class="changes-empty">No changes to show.</div>';

  host.innerHTML = `
    <div class="preview-modal changes-modal" role="dialog" aria-modal="true" aria-label="Change history" tabindex="-1">
      <header class="preview-head">
        <div class="preview-heading">
          <span class="preview-file-icon">${ICONS.history}</span>
          <div class="preview-heading-text">
            <div class="preview-title">${escapeHtml(title)}</div>
            <div class="preview-path mono" title="${escapeHtml(data.branch)} vs ${escapeHtml(data.baseRef)}">${escapeHtml(data.branch)} vs ${escapeHtml(data.baseRef)} · ${escapeHtml(aheadLabel)}${escapeHtml(behindLabel)}</div>
          </div>
        </div>
        <div class="preview-tools">
          <button type="button" class="btn btn-secondary btn-sm" data-changes-refresh title="Refresh changes">${ICONS.refresh}<span>Refresh</span></button>
          <button type="button" class="icon-btn" data-changes-close title="Close change history (Esc)" aria-label="Close change history">${ICONS.x}</button>
        </div>
      </header>
      <div class="preview-body changes-body">
        <div class="changes-layout">
          <aside class="changes-side">
            <section>
              <div class="changes-section-head"><h3>History</h3><span class="changes-count">${data.commits.length}</span></div>
              ${commitsHtml}
            </section>
            <section>
              <div class="changes-section-head"><h3>Uncommitted</h3><span class="changes-count">${data.working.length}</span></div>
              ${workingHtml}
            </section>
          </aside>
          <section class="changes-main" aria-label="Diff">
            <div class="changes-diff-head">
              <span class="changes-diff-label">${escapeHtml(data.diffLabel)}</span>
              ${selected ? `<button type="button" class="btn btn-ghost btn-xs" data-show-all-changes><span>All changes</span></button>` : ''}
            </div>
            ${diffHtml}
            ${data.truncated ? '<div class="changes-note">This diff is large and was truncated. Open the worktree or run git diff for the full output.</div>' : ''}
          </section>
        </div>
      </div>
    </div>`;

  host.classList.add('open');
  host.setAttribute('aria-hidden', 'false');
  host.querySelector<HTMLElement>('.changes-modal')?.focus({ preventScroll: true });
}

function openChanges(next: FeatureChangesPayload): void {
  if (!changes) {
    const active = document.activeElement;
    changesReturnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
  }
  changes = next;
  renderChanges();
}

function heroPrimary(feature: FeatureRecord): string {
  if (busy) {
    return `<button class="btn btn-primary" disabled>${withClass(ICONS.clock, 'spin')}<span>${escapeHtml(busy)}</span></button>`;
  }
  if (feature.worktreeMissing) {
    return `<button class="btn btn-primary" disabled>${ICONS.alert}<span>Worktree missing</span></button>`;
  }
  const running = runningStage(feature);
  if (running) {
    return `<button class="btn btn-primary" disabled>${withClass(ICONS.clock, 'spin')}<span>Running ${escapeHtml(stageLabel(running))}…</span></button>`;
  }
  const review = reviewStage(feature);
  if (review) {
    return `<button class="btn btn-primary" data-feature-action="approve">${ICONS.check}<span>Approve &amp; continue</span></button>`;
  }
  const failed = failedStage(feature);
  if (failed) {
    return `<button class="btn btn-primary" data-feature-action="run-stage" data-stage="${failed}">${ICONS.refresh}<span>Retry ${escapeHtml(stageLabel(failed))}</span></button>`;
  }
  const next = nextRequiredStage(feature);
  if (next) {
    return `<button class="btn btn-primary" data-feature-action="run-stage" data-stage="${next}">${ICONS.play}<span>Run ${escapeHtml(stageLabel(next))}</span></button>`;
  }
  return `<button class="btn btn-primary" disabled>${ICONS.check}<span>All required stages approved</span></button>`;
}

function render(): void {
  if (!root) {
    return;
  }
  if (!payload) {
    root.innerHTML = `<div class="feature"><div class="hero"><div class="hero-eyebrow">${ICONS.clock}<span class="feature-num">Loading feature…</span></div></div></div>`;
    return;
  }

  const { feature, stages, events, runs } = payload;
  const group = featureGroup(feature);
  const groupLabel = FEATURE_GROUP_LABELS[group];
  const groupTone = GROUP_TONE[group];
  const running = runningStage(feature);
  const review = reviewStage(feature);
  const canRequestChanges =
    Boolean(review) || STAGE_IDS.some((id) => feature.stages[id].status === 'changes_requested');
  const hasArtifact = stages.some((stage) => stage.artifacts.some((artifact) => artifact.exists));
  const missing = Boolean(feature.worktreeMissing);

  const prevLog = root.querySelector<HTMLElement>('[data-log-body]');
  const previousScroll = prevLog?.scrollTop ?? 0;
  const nextRun = payload.runId ?? runs[0];
  const runChanged = lastRenderedRun !== undefined && nextRun !== lastRenderedRun;
  const shouldStick = logStick || !prevLog || runChanged;
  if (runChanged) {
    logStick = true;
  }
  lastRenderedRun = nextRun;

  const modelText = payload.model.trim() ? payload.model.trim() : 'Auto model';

  const secondary: string[] = [];
  if (canRequestChanges) {
    secondary.push(
      `<button class="btn btn-secondary" data-feature-action="requestChanges"${running ? ' disabled' : ''}>${ICONS.edit}<span>Request changes</span></button>`,
    );
  }
  if (running) {
    secondary.push(
      `<button class="btn btn-secondary btn-danger" data-feature-action="cancel">${ICONS.stop}<span>Cancel run</span></button>`,
    );
  } else {
    secondary.push(
      `<button class="btn btn-secondary" data-feature-action="rerun"${missing || feature.status === 'archived' ? ' disabled' : ''}>${ICONS.refresh}<span>Re-run stage…</span></button>`,
    );
  }
  secondary.push(
    `<button class="btn btn-secondary" data-feature-action="openArtifact"${hasArtifact || review ? '' : ' disabled'}>${ICONS.file}<span>Preview artifact</span></button>`,
  );
  secondary.push(
    `<button class="btn btn-secondary" data-feature-action="showChanges"${missing ? ' disabled' : ''}>${ICONS.history}<span>View changes</span></button>`,
  );
  secondary.push(
    `<button class="btn btn-secondary" data-feature-action="openWorktree"${missing ? ' disabled' : ''}>${ICONS.external}<span>Open worktree</span></button>`,
  );

  const iconActions = [
    `<button class="icon-btn" data-feature-action="showRunLog" title="Open raw run log" aria-label="Open raw run log">${ICONS.terminal}</button>`,
    `<button class="icon-btn" data-feature-action="selectModel" title="Select Copilot model for this feature" aria-label="Select Copilot model">${ICONS.rocket}</button>`,
    `<button class="icon-btn" data-feature-action="archive" title="${feature.status === 'archived' ? 'Feature archived' : 'Archive feature'}" aria-label="Archive feature"${feature.status === 'archived' ? ' disabled' : ''}>${ICONS.inbox}</button>`,
    `<button class="icon-btn is-danger" data-feature-action="deleteRequirement" title="Delete requirement and remove worktree" aria-label="Delete requirement and remove worktree">${ICONS.trash}</button>`,
  ].join('');

  const banners: string[] = [];
  if (missing) {
    banners.push(
      `<div class="banner">${ICONS.alert}<div>The worktree for this feature no longer exists at <span class="mono">${escapeHtml(feature.worktreePath)}</span>. Restore it with git, or run <strong>SpecFlow: Reconcile Worktrees</strong> to clean up or re-import worktrees.</div></div>`,
    );
  }
  if (!payload.hasSpecKit) {
    banners.push(
      `<div class="banner banner-info">${ICONS.layers}<div class="banner-content">
        <div><strong>Spec Kit is not initialized in this repository.</strong> SpecFlow needs the spec-kit command files to run stages — it can install <span class="mono">uv</span> and the CLI if needed, then run <span class="mono">specify init</span> for you.</div>
        <div class="banner-actions"><button class="btn btn-primary btn-xs" data-feature-action="initProject">${ICONS.layers}<span>Initialize Spec Kit</span></button></div>
      </div></div>`,
    );
  }
  const banner = banners.join('');
  const source = feature.sourceIssue;
  const sourceChip = source
    ? `<a class="chip chip-link" href="${escapeHtml(source.url)}" data-external-link target="_blank" rel="noreferrer" title="Source issue: ${escapeHtml(source.url)}">${ICONS.external}<span class="truncate">${escapeHtml(sourceIssueLabel(source))}</span></a>`
    : '';

  root.innerHTML = `
    <div class="feature">
      <header class="hero">
        <div class="hero-eyebrow">
          <span class="feature-num">Feature ${String(feature.number).padStart(3, '0')}</span>
          ${pillHtml(groupLabel, groupTone)}
          ${running ? `<span class="feature-num">Started ${escapeHtml(formatRelativeTime(feature.createdAt))}</span>` : ''}
        </div>
        <h1>${escapeHtml(feature.title)}</h1>
        <p class="hero-desc">${escapeHtml(feature.description)}</p>
        <div class="meta-row">
          ${sourceChip}
          <span class="chip mono" title="Branch">${ICONS.branch}<span class="truncate">${escapeHtml(feature.branch)}</span></span>
          <span class="chip" title="Base ref">from <span class="mono">${escapeHtml(feature.baseRef)}</span></span>
          <span class="chip mono" title="${escapeHtml(feature.worktreePath)}">${ICONS.folder}<span class="truncate">${escapeHtml(feature.worktreePath)}</span></span>
          <span class="chip" title="Model">${ICONS.sparkle}<span>${escapeHtml(modelText)}</span></span>
          <span class="chip" title="Last updated ${escapeHtml(feature.updatedAt)}">${ICONS.clock}<span>${escapeHtml(formatRelativeTime(feature.updatedAt))}</span></span>
        </div>
        <div class="hero-actions">
          ${heroPrimary(feature)}
          ${secondary.join('')}
          <span class="spacer"></span>
          ${iconActions}
        </div>
        ${banner}
      </header>
      <div class="detail-grid">
        <section class="panel workflow-panel" aria-label="Workflow stages">
          <div class="panel-head">
            <h2 class="panel-title">Workflow</h2>
            <div class="panel-meta">${escapeHtml(feature.slug)}</div>
          </div>
          ${renderStages(feature, stages)}
        </section>
        ${renderLog(feature, events)}
      </div>
    </div>`;

  const logBody = root.querySelector<HTMLElement>('[data-log-body]');
  if (logBody) {
    logBody.scrollTop = shouldStick ? logBody.scrollHeight : previousScroll;
  }
}

function handleClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (!target) {
    return;
  }

  if (changesHost?.contains(target)) {
    if (target === changesHost || target.closest('[data-changes-close]')) {
      closeChanges();
      return;
    }
    if (target.closest('[data-changes-refresh]')) {
      post({ type: 'showChanges', commit: changes?.selectedCommit });
      return;
    }
    if (target.closest('[data-show-all-changes]')) {
      post({ type: 'showChanges' });
      return;
    }
    const commitButton = target.closest<HTMLElement>('[data-commit-hash]');
    if (commitButton?.dataset.commitHash) {
      post({ type: 'showChanges', commit: commitButton.dataset.commitHash });
    }
    return;
  }

  if (previewHost?.contains(target)) {
    if (target === previewHost || target.closest('[data-preview-close]')) {
      closePreview();
      return;
    }
    const editorButton = target.closest<HTMLElement>('[data-preview-editor]');
    if (editorButton && preview) {
      post({ type: 'openInEditor', path: preview.path });
      return;
    }
    const tab = target.closest<HTMLElement>('[data-preview-mode]');
    if (tab) {
      const mode = tab.dataset.previewMode;
      if (mode === 'rendered' || mode === 'source') {
        previewMode = mode;
        renderPreview();
      }
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>('a[href]');
    if (anchor) {
      event.preventDefault();
      handlePreviewLink(anchor.getAttribute('href') ?? '');
    }
    return;
  }

  const externalLink = target.closest<HTMLAnchorElement>('a[data-external-link]');
  if (externalLink) {
    event.preventDefault();
    const href = externalLink.getAttribute('href')?.trim() ?? '';
    if (/^https?:\/\//i.test(href)) {
      post({ type: 'openExternal', href });
    }
    return;
  }

  const artifact = target.closest<HTMLElement>('[data-artifact-path]');
  if (artifact?.dataset.artifactPath) {
    post({ type: 'previewArtifact', path: artifact.dataset.artifactPath });
    return;
  }

  const button = target.closest<HTMLElement>('[data-feature-action]');
  const action = button?.dataset.featureAction;
  if (!action) {
    return;
  }
  switch (action) {
    case 'approve':
      busy = 'Approving…';
      render();
      post({ type: 'approve' });
      break;
    case 'run-stage': {
      const stage = button?.dataset.stage as StageId | undefined;
      if (stage) {
        busy = `Starting ${stageLabel(stage)}…`;
        render();
        post({ type: 'runStage', stage });
      }
      break;
    }
    case 'requestChanges':
      post({ type: 'requestChanges' });
      break;
    case 'rerun':
      post({ type: 'rerun' });
      break;
    case 'openArtifact':
      post({ type: 'previewArtifact' });
      break;
    case 'initProject':
      post({ type: 'initProject' });
      break;
    case 'openWorktree':
      post({ type: 'openWorktree' });
      break;
    case 'showRunLog':
      post({ type: 'showRunLog' });
      break;
    case 'showChanges':
      post({ type: 'showChanges' });
      break;
    case 'cancel':
      post({ type: 'cancel' });
      break;
    case 'archive':
      post({ type: 'archive' });
      break;
    case 'deleteRequirement':
      post({ type: 'deleteRequirement' });
      break;
    case 'selectModel':
      post({ type: 'selectModel' });
      break;
  }
}

function handleChange(event: Event): void {
  const target = event.target as HTMLElement | null;
  if (target instanceof HTMLSelectElement && target.hasAttribute('data-run-select')) {
    const runId = target.value;
    api.setState({ ...(api.getState() ?? {}), runId });
    logStick = true;
    post({ type: 'selectRun', runId });
  }
}

function handleScroll(event: Event): void {
  const target = event.target as HTMLElement | null;
  if (target?.matches?.('[data-log-body]')) {
    logStick = target.scrollHeight - target.scrollTop - target.clientHeight < 40;
  }
}

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') {
    return;
  }
  if (message.type === 'state') {
    payload = message.payload as FeatureDetailPayload;
    busy = undefined;
    render();
  } else if (message.type === 'preview') {
    openPreview(message.payload);
  } else if (message.type === 'changes') {
    openChanges(message.payload);
  } else if (message.type === 'toast') {
    showToast(message.message, message.kind);
  }
});

document.addEventListener('click', handleClick);
document.addEventListener('change', handleChange);
document.addEventListener('scroll', handleScroll, true);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && changes) {
    event.preventDefault();
    closeChanges();
  } else if (event.key === 'Escape' && preview) {
    event.preventDefault();
    closePreview();
  }
});

render();
post({ type: 'ready' });
