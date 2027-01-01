import type { FeatureSourceIssue, StageStatus } from '../types';

declare global {
  function acquireVsCodeApi<T = unknown>(): {
    postMessage(message: unknown): void;
    getState(): T | undefined;
    setState(state: unknown): void;
  };
}

export interface VsCodeApi<T = unknown> {
  postMessage(message: unknown): void;
  getState(): T | undefined;
  setState(state: unknown): void;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function icon(body: string, size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export const ICONS = {
  plus: icon('<path d="M8 3v10M3 8h10"/>'),
  refresh: icon('<path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.65"/><path d="M13.3 2.8v2.6h-2.6"/>'),
  branch: icon(
    '<circle cx="4" cy="3.6" r="1.5"/><circle cx="4" cy="12.4" r="1.5"/><circle cx="12" cy="5.6" r="1.5"/><path d="M4 5.1v5.8M12 7.1v.4a3 3 0 0 1-3 3H4"/>',
  ),
  play: icon('<path d="M5.2 3.4l7 4.6-7 4.6z" fill="currentColor" stroke="none"/>'),
  check: icon('<path d="M3.2 8.4l3 3 6.6-6.8"/>'),
  x: icon('<path d="M4 4l8 8M12 4l-8 8"/>'),
  eye: icon('<path d="M1.6 8S4 3.6 8 3.6 14.4 8 14.4 8 12 12.4 8 12.4 1.6 8 1.6 8z"/><circle cx="8" cy="8" r="1.7"/>'),
  settings: icon(
    '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.5" fill="currentColor" stroke="none"/><circle cx="10" cy="8" r="1.5" fill="currentColor" stroke="none"/><circle cx="6.5" cy="11.5" r="1.5" fill="currentColor" stroke="none"/>',
  ),
  sparkle: icon(
    '<path d="M8 1.6l1.6 4.2 4.2 1.6-4.2 1.6L8 13.2 6.4 9l-4.2-1.6L6.4 5.8z" fill="currentColor" stroke="none"/>',
  ),
  folder: icon('<path d="M2 4.4a1 1 0 0 1 1-1h3l1.2 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>'),
  chevronDown: icon('<path d="M4.2 6.2L8 10l3.8-3.8"/>', 12),
  alert: icon('<path d="M8 2.2l6.2 10.8H1.8z"/><path d="M8 6.2v3.2M8 11.4v.2"/>'),
  file: icon(
    '<path d="M4 1.8h5l3 3V14a.8.8 0 0 1-.8.8H4a.8.8 0 0 1-.8-.8V2.6A.8.8 0 0 1 4 1.8z"/><path d="M9 1.8V5h3"/>',
  ),
  external: icon(
    '<path d="M9.5 2.5h4v4M13.2 2.8L7.2 8.8"/><path d="M6.5 4H3.8a1 1 0 0 0-1 1v7.2a1 1 0 0 0 1 1H11a1 1 0 0 0 1-1V9.5"/>',
  ),
  panel: icon('<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M9.5 2.5v11"/>'),
  stop: icon('<rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.2" fill="currentColor" stroke="none"/>'),
  clock: icon('<circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.2 1.4"/>'),
  terminal: icon('<path d="M3 4.6L6.4 8 3 11.4M8.5 11.4h4.5"/>'),
  edit: icon('<path d="M10.4 2.8l2.8 2.8L6.2 12.6l-3.4.6.6-3.4z"/>'),
  arrowRight: icon('<path d="M3 8h9.5M9 4.2L12.8 8 9 11.8"/>'),
  rocket: icon(
    '<path d="M9.2 2.2c2.2-.4 4.4.2 4.4.2s.6 2.2.2 4.4c-.4 2.1-2.3 4-4.3 4.8L7.2 9.4 5 7.2c.8-2 2.7-3.9 4.2-5z"/><path d="M5.4 8.2l-2.2 1L4 7.4M7.8 10.6l-1 2.2 1.8-1.8"/><circle cx="10" cy="6" r="1"/>',
  ),
  layers: icon('<path d="M8 2.2l5.6 3L8 8.2 2.4 5.2z"/><path d="M2.4 8.2L8 11.2l5.6-3M2.4 10.9L8 13.9l5.6-3"/>'),
  inbox: icon('<path d="M2.2 8.6L4 3.4h8l1.8 5.2v4.2H2.2z"/><path d="M2.2 8.6h3.4l.8 1.6h3.2l.8-1.6h3.4"/>'),
  package: icon('<path d="M8 1.8l5.4 2.8v6.8L8 14.2l-5.4-2.8V4.6z"/><path d="M2.6 4.6L8 7.4l5.4-2.8M8 7.4v6.8"/>'),
  trash: icon(
    '<path d="M3 4.5h10M6 4.5V3h4v1.5M4.4 4.5l.6 8.3a1 1 0 0 0 1 .8h4a1 1 0 0 0 1-.8l.6-8.3M6.8 7v3.8M9.2 7v3.8"/>',
  ),
  history: icon('<path d="M2.8 8a5.2 5.2 0 1 0 1.5-3.65"/><path d="M2.7 2.8v2.6h2.6"/><path d="M8 5.1v3.1l2.1 1.3"/>'),
};

export const BRAND_LOGO = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <defs>
    <mask id="sf-gate-cut">
      <rect width="24" height="24" fill="#fff" />
      <rect x="2.4" y="11.2" width="19.2" height="2.8" rx="1.4" fill="#000" />
      <circle cx="18.1" cy="18.1" r="3.95" fill="#000" />
    </mask>
    <mask id="sf-check-cut">
      <rect width="24" height="24" fill="#fff" />
      <path d="M16.45 18.1l1.1 1.1 2.05-2.3" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </mask>
  </defs>
  <g mask="url(#sf-gate-cut)">
    <rect x="5.4" y="3.7" width="10.4" height="13.8" rx="2" />
    <path d="M8 7.2h4.2M8 9.9h3.4" />
  </g>
  <path d="M3.3 12.6h17" stroke-width="1.8" />
  <circle cx="18.1" cy="18.1" r="3.5" fill="currentColor" stroke="none" mask="url(#sf-check-cut)" />
</svg>`;

export function sourceIssueLabel(source: FeatureSourceIssue): string {
  return `${source.provider === 'github' ? 'GitHub' : 'GitLab'} · ${source.projectPath}#${source.number}`;
}

export function statusLabel(status: StageStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending';
    case 'running':
      return 'Running';
    case 'awaiting_review':
      return 'Needs review';
    case 'approved':
      return 'Approved';
    case 'changes_requested':
      return 'Changes requested';
    case 'stale':
      return 'Stale';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
  }
}

export type Tone = 'green' | 'amber' | 'blue' | 'red' | 'orange' | 'purple' | 'neutral';

export function statusTone(status: StageStatus): Tone {
  switch (status) {
    case 'approved':
      return 'green';
    case 'awaiting_review':
      return 'amber';
    case 'running':
      return 'blue';
    case 'failed':
      return 'red';
    case 'changes_requested':
      return 'orange';
    case 'stale':
      return 'purple';
    default:
      return 'neutral';
  }
}

export function pillHtml(label: string, tone: Tone, withDot = true): string {
  return `<span class="pill pill-${tone}">${withDot ? '<span class="pill-dot"></span>' : ''}${escapeHtml(label)}</span>`;
}

export function formatRelativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) {
    return '';
  }
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return `${days}d ago`;
  }
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatClock(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

let toastTimer: number | undefined;

export function showToast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
  let host = document.querySelector<HTMLElement>('.toast');
  if (!host) {
    host = document.createElement('div');
    host.className = 'toast';
    host.setAttribute('role', 'status');
    document.body.appendChild(host);
  }
  host.className = `toast toast-${kind}`;
  host.innerHTML = `${kind === 'error' ? ICONS.alert : kind === 'success' ? ICONS.check : ICONS.sparkle}<span>${escapeHtml(message)}</span>`;
  host.classList.add('visible');
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    host?.classList.remove('visible');
  }, 4000);
}

export function getVsCodeApi<T = unknown>(): VsCodeApi<T> {
  return acquireVsCodeApi<T>();
}
