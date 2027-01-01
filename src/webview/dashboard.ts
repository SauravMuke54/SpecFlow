import { STAGE_DEFINITIONS } from '../stages/definitions';
import { failedStage, hasStarted, nextRequiredStage, reviewStage, runningStage } from '../stages/flow';
import { type FeatureRecord, STAGE_IDS, type StageId } from '../types';
import { FEATURE_GROUP_LABELS, type FeatureGroup, featureGroup } from '../ui/featureView';
import type { DashboardPayload, DashboardToHostMessage, HostToWebviewMessage } from '../ui/messages';
import {
  BRAND_LOGO,
  escapeHtml,
  formatRelativeTime,
  getVsCodeApi,
  ICONS,
  pillHtml,
  showToast,
  sourceIssueLabel,
  statusLabel,
  type Tone,
} from './shared';

type Filter = 'all' | 'active' | 'review';

interface PersistedState {
  filter?: Filter;
}

const api = getVsCodeApi<PersistedState>();
const root = document.getElementById('root');
let state: DashboardPayload | undefined;
let filter: Filter = api.getState()?.filter ?? 'all';
let pendingScroll: number | undefined;

const GROUP_RANK: Record<FeatureGroup, number> = {
  'In review': 0,
  Running: 1,
  Attention: 2,
  Draft: 3,
  'Missing worktrees': 4,
  Done: 5,
  Archived: 6,
};

const GROUP_TONE: Record<FeatureGroup, Tone> = {
  Running: 'blue',
  'In review': 'amber',
  Attention: 'red',
  Draft: 'neutral',
  Done: 'green',
  Archived: 'neutral',
  'Missing worktrees': 'red',
};

function post(message: DashboardToHostMessage): void {
  api.postMessage(message);
}

function stageLabel(stage: StageId): string {
  return STAGE_DEFINITIONS[stage].label;
}

function featureError(feature: FeatureRecord): string | undefined {
  for (const id of STAGE_IDS) {
    const error = feature.stages[id].error;
    if (error) {
      return error;
    }
  }
  return undefined;
}

function matchesFilter(feature: FeatureRecord, value: Filter): boolean {
  if (value === 'all') {
    return true;
  }
  if (value === 'review') {
    return Boolean(reviewStage(feature)) && !feature.worktreeMissing && feature.status === 'active';
  }
  return feature.status === 'active' && !feature.worktreeMissing;
}

function primaryAction(feature: FeatureRecord): { label: string; focus: 'run' | 'open'; icon: string } {
  if (feature.worktreeMissing) {
    return { label: 'Details', focus: 'open', icon: ICONS.alert };
  }
  const running = runningStage(feature);
  if (running) {
    return { label: 'View run', focus: 'open', icon: ICONS.eye };
  }
  if (reviewStage(feature)) {
    return { label: 'Review', focus: 'open', icon: ICONS.eye };
  }
  const failed = failedStage(feature);
  if (failed) {
    return { label: `Retry ${stageLabel(failed)}`, focus: 'run', icon: ICONS.refresh };
  }
  const next = nextRequiredStage(feature);
  if (next) {
    return { label: `Run ${stageLabel(next)}`, focus: 'run', icon: ICONS.play };
  }
  return { label: 'View', focus: 'open', icon: ICONS.panel };
}

function stageHint(feature: FeatureRecord): string {
  const running = runningStage(feature);
  if (running) {
    return `<strong>${escapeHtml(stageLabel(running))}</strong> is running`;
  }
  const review = reviewStage(feature);
  if (review) {
    return `<strong>${escapeHtml(stageLabel(review))}</strong> ready for review`;
  }
  const failed = failedStage(feature);
  if (failed) {
    return `<strong>${escapeHtml(stageLabel(failed))}</strong> needs attention`;
  }
  const next = nextRequiredStage(feature);
  if (next) {
    return hasStarted(feature) ? `Next: <strong>${escapeHtml(stageLabel(next))}</strong>` : 'Ready when you are';
  }
  return 'All required stages approved';
}

function renderPipeline(feature: FeatureRecord): string {
  return `<div class="pipeline" aria-hidden="true">${STAGE_IDS.map((id) => {
    const status = feature.stages[id].status;
    const title = `${STAGE_DEFINITIONS[id].label}: ${statusLabel(status)}`;
    return `<span class="seg seg-${status}" title="${escapeHtml(title)}"></span>`;
  }).join('')}</div>`;
}

function renderCard(feature: FeatureRecord): string {
  const group = featureGroup(feature);
  const label = FEATURE_GROUP_LABELS[group];
  const action = primaryAction(feature);
  const error = featureError(feature);
  const source = feature.sourceIssue;
  const sourceLink = source
    ? `<a class="source-link" href="${escapeHtml(source.url)}" data-external-link target="_blank" rel="noreferrer" title="Open source issue: ${escapeHtml(source.url)}">${ICONS.external}<span>${escapeHtml(sourceIssueLabel(source))}</span></a>`
    : '';
  const classes = ['card'];
  if (feature.worktreeMissing) {
    classes.push('is-missing');
  }
  if (group === 'Running') {
    classes.push('is-running');
  }
  return `
    <article class="${classes.join(' ')}" data-feature-id="${escapeHtml(feature.id)}" tabindex="0" role="group" aria-label="${escapeHtml(feature.title)}">
      <div class="card-head">
        <span class="num">#${String(feature.number).padStart(3, '0')}</span>
        ${pillHtml(label, GROUP_TONE[group])}
      </div>
      <h3 class="card-title">${escapeHtml(feature.title)}</h3>
      <div class="branch">${ICONS.branch}<span title="${escapeHtml(feature.branch)}">${escapeHtml(feature.branch)}</span></div>
      ${sourceLink}
      ${renderPipeline(feature)}
      <div class="card-meta">
        <span class="stage-hint">${stageHint(feature)}</span>
        <span class="time" title="${escapeHtml(feature.updatedAt)}">${escapeHtml(formatRelativeTime(feature.updatedAt))}</span>
      </div>
      ${error ? `<div class="card-error">${escapeHtml(error)}</div>` : ''}
      <div class="card-actions">
        <button class="btn btn-primary btn-sm" data-card-action="${action.focus}" data-feature-id="${escapeHtml(feature.id)}">${action.icon}<span>${escapeHtml(action.label)}</span></button>
        <button class="icon-btn" data-card-action="open" data-feature-id="${escapeHtml(feature.id)}" title="Open in editor panel" aria-label="Open ${escapeHtml(feature.title)} in editor panel">${ICONS.panel}</button>
        <button class="icon-btn" data-card-action="changes" data-feature-id="${escapeHtml(feature.id)}" title="View change history" aria-label="View change history for ${escapeHtml(feature.title)}"${feature.worktreeMissing ? ' disabled' : ''}>${ICONS.history}</button>
        <button class="icon-btn is-danger" data-card-action="delete" data-feature-id="${escapeHtml(feature.id)}" title="Delete requirement and remove worktree" aria-label="Delete requirement ${escapeHtml(feature.title)} and remove its worktree">${ICONS.trash}</button>
      </div>
    </article>`;
}

function renderRepoSwitch(repoName: string, repoPath: string): string {
  return `<button type="button" class="repo-line repo-switch" data-action="selectProject" title="Switch project · ${escapeHtml(repoPath)}" aria-label="Switch project (current: ${escapeHtml(repoName)})">${ICONS.folder}<span>${escapeHtml(repoName)}</span>${ICONS.chevronDown}</button>`;
}

function renderEmpty(repoName: string, hasSpecKit: boolean): string {
  const step = (done: boolean, number: number, text: string): string =>
    `<li><span class="step-mark${done ? ' done' : ''}">${done ? ICONS.check : number}</span><span>${text}</span></li>`;
  return `
    <div class="empty">
      <div class="empty-art">${ICONS.layers.replace('width="14" height="14"', 'width="30" height="30"')}</div>
      <h3>Start your first requirement</h3>
      <p>Turn an idea into a reviewed spec, plan, task list, and implementation — each in its own git worktree in <strong>${escapeHtml(repoName)}</strong>.</p>
      <div class="empty-actions">
        <button class="btn btn-primary" data-action="newRequirement">${ICONS.plus}<span>New Requirement</span></button>
        <button class="btn btn-secondary" data-action="initProject">${ICONS.layers}<span>Initialize Spec Kit</span></button>
      </div>
      <ul class="steps">
        ${step(hasSpecKit, 1, 'Spec Kit initialized in this repository')}
        ${step(false, 2, 'Create a requirement with its own branch and worktree')}
        ${step(false, 3, 'Review each stage, approve, and continue to the next')}
      </ul>
    </div>`;
}

function render(): void {
  if (!root) {
    return;
  }
  if (!state) {
    root.innerHTML = `<div class="dash"><div class="dash-main"><div class="repo-line">${ICONS.clock}<span>Loading SpecFlow…</span></div></div></div>`;
    return;
  }

  if (state.error) {
    const needsProject = Boolean(state.needsProject);
    root.innerHTML = `
      <div class="dash">
        <div class="dash-main">
          <div class="brand">
            <div class="brand-mark">${BRAND_LOGO}</div>
            <div class="brand-text">
              <div class="brand-name">SpecFlow</div>
              <div class="brand-sub">Spec · Plan · Tasks · Build</div>
            </div>
            <button class="icon-btn" data-action="refresh" title="Refresh features" aria-label="Refresh features">${ICONS.refresh}</button>
          </div>
          ${renderRepoSwitch(state.repoName, state.repoPath)}
          <div class="empty">
            <div class="empty-art error">${ICONS.alert.replace('width="14" height="14"', 'width="28" height="28"')}</div>
            <h3>${needsProject ? 'Select a project' : 'Cannot read this workspace'}</h3>
            <p>${needsProject ? 'Choose a git repository for SpecFlow to track. You can browse to any project on disk and stay in this window.' : escapeHtml(state.error)}</p>
            <div class="empty-actions">
              ${
                needsProject
                  ? `<button class="btn btn-primary" data-action="selectProject">${ICONS.folder}<span>Select Project</span></button>`
                  : `<button class="btn btn-primary" data-action="refresh">${ICONS.refresh}<span>Try again</span></button>
                   <button class="btn btn-secondary" data-action="selectProject">${ICONS.folder}<span>Select Project</span></button>`
              }
            </div>
            ${needsProject ? `<p class="empty-hint">SpecFlow stores its state inside the selected repository, so worktrees and run logs stay with the project.</p>` : ''}
          </div>
        </div>
        <footer class="dash-footer">
          <div class="model-chip">${ICONS.sparkle}<span>SpecFlow</span></div>
          <button class="icon-btn" data-action="openSettings" title="Open SpecFlow settings" aria-label="Open SpecFlow settings">${ICONS.settings}</button>
        </footer>
      </div>`;
    return;
  }

  const { features, repoName, defaultModel, hasSpecKit } = state;
  const active = features.filter((feature) => matchesFilter(feature, 'active')).length;
  const review = features.filter((feature) => matchesFilter(feature, 'review')).length;
  const running = features.filter((feature) => !feature.worktreeMissing && runningStage(feature)).length;

  const visible = features
    .filter((feature) => matchesFilter(feature, filter))
    .sort((a, b) => {
      const delta = GROUP_RANK[featureGroup(a)] - GROUP_RANK[featureGroup(b)];
      return delta !== 0 ? delta : a.number - b.number;
    });

  const filterButton = (value: Filter, label: string, count: number): string =>
    `<button class="filter${filter === value ? ' active' : ''}" data-filter="${value}" role="tab" aria-selected="${filter === value}">${label}<span class="filter-count">${count}</span></button>`;

  const list =
    features.length === 0
      ? renderEmpty(repoName, hasSpecKit)
      : visible.length === 0
        ? `<div class="list-empty">No features match this filter.</div>`
        : visible.map(renderCard).join('');

  const modelText = defaultModel.trim() ? defaultModel.trim() : 'Auto model';

  root.innerHTML = `
    <div class="dash">
      <div class="dash-main">
        <div class="brand">
          <div class="brand-mark">${BRAND_LOGO}</div>
          <div class="brand-text">
            <div class="brand-name">SpecFlow</div>
            <div class="brand-sub">Spec · Plan · Tasks · Build</div>
          </div>
          <button class="icon-btn" data-action="refresh" title="Refresh features" aria-label="Refresh features">${ICONS.refresh}</button>
        </div>
        ${renderRepoSwitch(repoName, state.repoPath)}
        ${
          hasSpecKit
            ? `<div class="spec-status" title="Spec Kit command files were detected in this repository">${ICONS.check}<span>Spec Kit ready</span></div>`
            : `<div class="setup-banner" role="note">
              <div class="setup-head">
                <span class="setup-icon">${ICONS.layers}</span>
                <div class="setup-copy">
                  <strong>Spec Kit isn't set up yet</strong>
                  <span>Initialize it to run Specify → Plan → Tasks stages. SpecFlow installs the CLI with <span class="mono">uv</span> if needed.</span>
                </div>
              </div>
              <button class="btn btn-primary btn-sm setup-btn" data-action="initProject">${ICONS.layers}<span>Initialize Spec Kit</span></button>
            </div>`
        }
        <button class="btn btn-primary new-btn" data-action="newRequirement">${ICONS.plus}<span>New Requirement</span></button>
        <div class="stats">
          <div class="stat"><div class="stat-value">${active}</div><div class="stat-label">Active</div></div>
          <div class="stat"><div class="stat-value review">${review}</div><div class="stat-label">Review</div></div>
          <div class="stat"><div class="stat-value running">${running}</div><div class="stat-label">Running</div></div>
        </div>
        <div class="filters" role="tablist" aria-label="Filter features">
          ${filterButton('all', 'All', features.length)}
          ${filterButton('active', 'Active', active)}
          ${filterButton('review', 'Review', review)}
        </div>
        ${features.length > 0 ? `<div class="section-label"><span>${filter === 'review' ? 'Waiting for review' : filter === 'active' ? 'Active features' : 'Features'}</span><span>${visible.length}</span></div>` : ''}
        <div class="feature-list">${list}</div>
      </div>
      <footer class="dash-footer">
        <div class="model-chip" title="Model: ${escapeHtml(modelText)}">${ICONS.sparkle}<span>${escapeHtml(modelText)}</span></div>
        <button class="icon-btn${hasSpecKit ? '' : ' is-accent'}" data-action="initProject" title="${hasSpecKit ? 'Re-run Spec Kit setup' : 'Initialize Spec Kit'}" aria-label="Initialize Spec Kit">${ICONS.layers}</button>
        <button class="icon-btn" data-action="reconcile" title="Reconcile worktrees" aria-label="Reconcile worktrees">${ICONS.branch}</button>
        <button class="icon-btn" data-action="selectModel" title="Select Copilot model" aria-label="Select Copilot model">${ICONS.rocket}</button>
        ${state.devMode ? `<button class="icon-btn" data-action="buildVsix" title="Build VSIX package" aria-label="Build VSIX package">${ICONS.package}</button>` : ''}
        <button class="icon-btn" data-action="openSettings" title="Open SpecFlow settings" aria-label="Open SpecFlow settings">${ICONS.settings}</button>
      </footer>
    </div>`;

  window.requestAnimationFrame(() => {
    if (pendingScroll !== undefined) {
      window.scrollTo(0, pendingScroll);
      pendingScroll = undefined;
    }
  });
}

function setFilter(next: Filter): void {
  filter = next;
  api.setState({ filter });
  pendingScroll = 0;
  render();
}

function openFeature(featureId: string): void {
  post({ type: 'openFeature', featureId });
}

function handleClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (!target) {
    return;
  }

  const filterButton = target.closest<HTMLElement>('[data-filter]');
  if (filterButton) {
    const value = filterButton.dataset.filter;
    if (value === 'all' || value === 'active' || value === 'review') {
      setFilter(value);
    }
    return;
  }

  const externalLink = target.closest<HTMLAnchorElement>('a[data-external-link]');
  if (externalLink) {
    event.preventDefault();
    event.stopPropagation();
    const href = externalLink.getAttribute('href')?.trim() ?? '';
    if (/^https?:\/\//i.test(href)) {
      post({ type: 'openExternal', href });
    }
    return;
  }

  const cardAction = target.closest<HTMLElement>('[data-card-action]');
  if (cardAction) {
    event.stopPropagation();
    const featureId = cardAction.dataset.featureId;
    if (!featureId) {
      return;
    }
    if (cardAction.dataset.cardAction === 'run') {
      post({ type: 'runStage', featureId });
    } else if (cardAction.dataset.cardAction === 'delete') {
      post({ type: 'deleteRequirement', featureId });
    } else if (cardAction.dataset.cardAction === 'changes') {
      post({ type: 'viewChanges', featureId });
    } else {
      openFeature(featureId);
    }
    return;
  }

  const action = target.closest<HTMLElement>('[data-action]');
  if (action) {
    switch (action.dataset.action) {
      case 'newRequirement':
        post({ type: 'newRequirement' });
        break;
      case 'initProject':
        post({ type: 'initProject' });
        break;
      case 'selectProject':
        post({ type: 'selectProject' });
        break;
      case 'refresh':
        post({ type: 'refresh' });
        break;
      case 'reconcile':
        post({ type: 'reconcile' });
        break;
      case 'selectModel':
        post({ type: 'selectModel' });
        break;
      case 'openSettings':
        post({ type: 'openSettings' });
        break;
      case 'buildVsix':
        post({ type: 'buildVsix' });
        break;
    }
    return;
  }

  const card = target.closest<HTMLElement>('.card[data-feature-id]');
  if (card?.dataset.featureId) {
    openFeature(card.dataset.featureId);
  }
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' && event.key !== ' ') {
    return;
  }
  const target = event.target as HTMLElement | null;
  if (target?.classList.contains('card') && target.dataset.featureId) {
    event.preventDefault();
    openFeature(target.dataset.featureId);
  }
}

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') {
    return;
  }
  if (message.type === 'state') {
    state = message.payload as DashboardPayload;
    render();
  } else if (message.type === 'toast') {
    showToast(message.message, message.kind);
  }
});

document.addEventListener('click', handleClick);
document.addEventListener('keydown', handleKeyDown);

render();
post({ type: 'ready' });
