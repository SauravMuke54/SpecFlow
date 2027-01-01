import type { FeatureSourceIssue } from '../types';

export type IssueErrorCode = 'malformed' | 'unsupported' | 'inaccessible' | 'unavailable';

export class IssueSourceError extends Error {
  constructor(
    readonly code: IssueErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'IssueSourceError';
  }
}

export interface IssueSource extends FeatureSourceIssue {
  /** Human-readable reference such as `owner/repo#123` or `group/project#42`. */
  label: string;
  /** REST API endpoint used to retrieve the issue title and description. */
  apiUrl: string;
}

export interface IssueDetails {
  source: IssueSource;
  title: string;
  body: string;
  state?: string;
}

export interface FetchIssueOptions {
  /** Optional access token for private repositories or higher API rate limits. */
  token?: string;
  /** Injectable fetch implementation for tests. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const GITHUB_HINT = 'Expected a GitHub issue URL such as https://github.com/owner/repo/issues/123.';
const GITLAB_HINT = 'Expected a GitLab issue URL such as https://gitlab.com/group/project/-/issues/123.';
const SUPPORTED_SOURCES = 'SpecFlow supports GitHub (github.com) and GitLab (gitlab.com) issue URLs.';
const SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/;
const ISSUE_NUMBER_PATTERN = /^[1-9]\d*$/;
const DEFAULT_TIMEOUT_MS = 15_000;

function validSegment(segment: string): boolean {
  return SEGMENT_PATTERN.test(segment) && segment !== '.' && segment !== '..';
}

function parseIssueNumber(value: string, provider: 'GitHub' | 'GitLab', hint: string): number {
  if (!ISSUE_NUMBER_PATTERN.test(value)) {
    throw new IssueSourceError(
      'malformed',
      `Malformed ${provider} issue URL: the issue number must be a positive integer. ${hint}`,
    );
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new IssueSourceError('malformed', `Malformed ${provider} issue URL: the issue number is too large. ${hint}`);
  }
  return number;
}

/**
 * True when the input should be treated as an issue URL rather than a plain
 * requirement description. Any http(s) URL (or bare github.com/gitlab.com link)
 * is routed to `parseIssueUrl` so unsupported hosts get an explicit error.
 */
export function looksLikeIssueUrl(value: string): boolean {
  return /^(?:https?:\/\/|(?:www\.)?(?:github|gitlab)\.com\/)/i.test(value.trim());
}

export function parseIssueUrl(raw: string): IssueSource {
  const value = raw.trim();
  if (!value) {
    throw new IssueSourceError(
      'malformed',
      `Paste a GitHub or GitLab issue URL, for example https://github.com/owner/repo/issues/123 or https://gitlab.com/group/project/-/issues/123.`,
    );
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new IssueSourceError(
      'malformed',
      `That is not a valid issue URL. Expected https://github.com/owner/repo/issues/123 or https://gitlab.com/group/project/-/issues/123.`,
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new IssueSourceError(
      'unsupported',
      `Unsupported URL scheme "${url.protocol.replace(/:$/, '')}". Use an https:// GitHub or GitLab issue URL.`,
    );
  }

  let segments: string[];
  try {
    segments = url.pathname
      .split('/')
      .filter((segment) => segment.length > 0)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    throw new IssueSourceError('malformed', `That issue URL contains an invalid path. ${SUPPORTED_SOURCES}`);
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'github.com') {
    return parseGithub(segments);
  }
  if (host === 'gitlab.com') {
    return parseGitlab(segments);
  }
  throw new IssueSourceError(
    'unsupported',
    `Unsupported issue source "${host || value}". ${SUPPORTED_SOURCES} Paste a GitHub or GitLab issue URL instead.`,
  );
}

function parseGithub(segments: string[]): IssueSource {
  if (segments.length >= 4 && segments[2] === 'pull') {
    throw new IssueSourceError('malformed', `That GitHub URL points to a pull request, not an issue. ${GITHUB_HINT}`);
  }
  if (segments.length !== 4 || segments[2] !== 'issues') {
    throw new IssueSourceError('malformed', `That GitHub URL is not an issue link. ${GITHUB_HINT}`);
  }
  const [owner, repo] = segments;
  if (!owner || !repo || !validSegment(owner) || !validSegment(repo)) {
    throw new IssueSourceError(
      'malformed',
      `Malformed GitHub issue URL: invalid owner or repository name. ${GITHUB_HINT}`,
    );
  }
  const number = parseIssueNumber(segments[3] ?? '', 'GitHub', GITHUB_HINT);
  const projectPath = `${owner}/${repo}`;
  return {
    provider: 'github',
    url: `https://github.com/${projectPath}/issues/${number}`,
    projectPath,
    number,
    label: `${projectPath}#${number}`,
    apiUrl: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`,
  };
}

function gitlabNotIssue(detail: string): IssueSourceError {
  return new IssueSourceError('malformed', `${detail} ${GITLAB_HINT}`);
}

function parseGitlab(segments: string[]): IssueSource {
  let projectSegments: string[];
  let numberSegment: string;
  const dashIndex = segments.lastIndexOf('-');
  if (
    (dashIndex !== -1 && segments[dashIndex + 1] === 'merge_requests') ||
    (dashIndex === -1 && segments.length >= 4 && segments[segments.length - 2] === 'merge_requests')
  ) {
    throw gitlabNotIssue('That GitLab URL points to a merge request, not an issue.');
  }
  if (dashIndex !== -1) {
    if (segments[dashIndex + 1] !== 'issues' || segments.length !== dashIndex + 3) {
      throw gitlabNotIssue('That GitLab URL is not an issue link.');
    }
    projectSegments = segments.slice(0, dashIndex);
    numberSegment = segments[dashIndex + 2] ?? '';
  } else {
    if (segments.length < 4 || segments[segments.length - 2] !== 'issues') {
      throw gitlabNotIssue('That GitLab URL is not an issue link.');
    }
    projectSegments = segments.slice(0, -2);
    numberSegment = segments[segments.length - 1] ?? '';
  }

  if (projectSegments.length < 2 || !projectSegments.every(validSegment)) {
    throw new IssueSourceError('malformed', `Malformed GitLab issue URL: invalid project path. ${GITLAB_HINT}`);
  }
  const number = parseIssueNumber(numberSegment, 'GitLab', GITLAB_HINT);
  const projectPath = projectSegments.join('/');
  return {
    provider: 'gitlab',
    url: `https://gitlab.com/${projectPath}/-/issues/${number}`,
    projectPath,
    number,
    label: `${projectPath}#${number}`,
    apiUrl: `https://gitlab.com/api/v4/projects/${encodeURIComponent(projectPath)}/issues/${number}`,
  };
}

function providerName(source: IssueSource): 'GitHub' | 'GitLab' {
  return source.provider === 'github' ? 'GitHub' : 'GitLab';
}

function authHint(source: IssueSource): string {
  return source.provider === 'github'
    ? 'Sign in to GitHub in VS Code or set GITHUB_TOKEN (or GH_TOKEN) with repository access, then try again.'
    : 'Set GITLAB_TOKEN (or GL_TOKEN) with access to the project, then try again.';
}

function httpError(source: IssueSource, status: number, response: Response): IssueSourceError {
  const provider = providerName(source);
  if (status === 404 || status === 410) {
    return new IssueSourceError(
      'inaccessible',
      `Could not access ${provider} issue ${source.label} (HTTP ${status}). It may not exist, be deleted, or be private. ${authHint(source)}`,
    );
  }
  if (status === 401) {
    return new IssueSourceError(
      'inaccessible',
      `${provider} rejected the credentials used to load issue ${source.label} (HTTP 401). ${authHint(source)}`,
    );
  }
  if (status === 403) {
    const remaining = response.headers.get('x-ratelimit-remaining');
    const retryAfter = response.headers.get('retry-after');
    if (remaining === '0' || retryAfter) {
      return new IssueSourceError(
        'unavailable',
        `${provider} rate-limited the request for issue ${source.label} (HTTP 403). ${authHint(source)}`,
      );
    }
    return new IssueSourceError(
      'inaccessible',
      `${provider} denied access to issue ${source.label} (HTTP 403). ${authHint(source)}`,
    );
  }
  if (status === 429) {
    return new IssueSourceError(
      'unavailable',
      `${provider} rate-limited the request for issue ${source.label} (HTTP 429). Wait a moment and try again.`,
    );
  }
  if (status >= 500) {
    return new IssueSourceError(
      'unavailable',
      `${provider} is unavailable right now (HTTP ${status}) while loading issue ${source.label}. Try again in a moment.`,
    );
  }
  return new IssueSourceError(
    'inaccessible',
    `${provider} could not load issue ${source.label} (HTTP ${status}). Check the URL and try again.`,
  );
}

export async function fetchIssue(source: IssueSource, options: FetchIssueOptions = {}): Promise<IssueDetails> {
  const provider = providerName(source);
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: source.provider === 'github' ? 'application/vnd.github+json' : 'application/json',
    'User-Agent': 'SpecFlow',
  };
  if (source.provider === 'github') {
    headers['X-GitHub-Api-Version'] = '2022-11-28';
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
  } else if (options.token) {
    headers['PRIVATE-TOKEN'] = options.token;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(source.apiUrl, { method: 'GET', headers, signal: controller.signal });
  } catch {
    if (controller.signal.aborted) {
      throw new IssueSourceError(
        'unavailable',
        `Timed out while loading ${provider} issue ${source.label}. Check your network connection and try again.`,
      );
    }
    throw new IssueSourceError(
      'unavailable',
      `Could not reach ${provider} to load issue ${source.label}. Check your network connection and try again.`,
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw httpError(source, response.status, response);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new IssueSourceError(
      'unavailable',
      `${provider} returned an unexpected response while loading issue ${source.label}. Try again in a moment.`,
    );
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new IssueSourceError(
      'unavailable',
      `${provider} returned an unexpected response while loading issue ${source.label}. Try again in a moment.`,
    );
  }

  const record = payload as Record<string, unknown>;
  if (source.provider === 'github' && record.pull_request) {
    throw new IssueSourceError('unsupported', `${source.url} points to a pull request, not an issue.`);
  }
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  if (!title) {
    throw new IssueSourceError('inaccessible', `${provider} issue ${source.label} does not include a title.`);
  }
  const rawBody = source.provider === 'github' ? record.body : record.description;
  const body = typeof rawBody === 'string' ? rawBody.replace(/\r\n?/g, '\n').trim() : '';
  const state = typeof record.state === 'string' ? record.state : undefined;
  return { source, title, body, state };
}

/** Builds the requirement brief passed into the existing stage workflow. */
export function formatIssueBrief(issue: Pick<IssueDetails, 'title' | 'body'>): string {
  return issue.body ? `${issue.title}\n\n${issue.body}` : issue.title;
}

/** Narrows fetched issue details to the reference stored on the requirement record. */
export function featureSourceFromIssue(issue: IssueDetails): FeatureSourceIssue {
  const { provider, url, projectPath, number } = issue.source;
  return { provider, url, projectPath, number };
}
