const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const git = require('../out/git/gitCli.js');
const { preflightCreate } = require('../out/git/preflight.js');
const { Registry } = require('../out/state/registry.js');
const { checklistStats, extractClarifications, parseTasks } = require('../out/stages/parsers.js');
const { isSensitivePath, resolveInside } = require('../out/agent/sandbox.js');
const { findDiscrepancies } = require('../out/orchestrator/reconcile.js');
const { buildStagePrompt } = require('../out/speckit/promptBuilder.js');
const { locateSpecKit } = require('../out/speckit/locator.js');
const { validateArtifacts } = require('../out/stages/gates.js');
const { STAGE_DEFINITIONS } = require('../out/stages/definitions.js');
const { uvInstallCommand } = require('../out/speckit/cli.js');
const { doctor } = require('../out/speckit/doctor.js');
const { isSpecKitInstalled } = require('../out/speckit/locator.js');
const { SpecKitSetupError, runSpecKitInit } = require('../out/speckit/setup.js');
const { provisionSpecKit } = require('../out/speckit/provision.js');
const { commandEnvironment } = require('../out/agent/commandEnv.js');
const { addRecentProject } = require('../out/state/projectList.js');
const { assertSpecPathAllowed } = require('../out/agent/specPaths.js');
const { recoverMisplacedSpecArtifacts } = require('../out/stages/artifacts.js');
const { collectFeatureChanges } = require('../out/git/changes.js');
const {
  IssueSourceError,
  featureSourceFromIssue,
  fetchIssue,
  formatIssueBrief,
  looksLikeIssueUrl,
  parseIssueUrl,
} = require('../out/issues/issueSource.js');

const fakeLogger = { info() {}, warn() {}, error() {}, show() {}, dispose() {} };

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'specflow-test-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, '.specify', 'templates', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'README.md'), 'initial\n');
  fs.writeFileSync(path.join(repo, '.specify', 'templates', 'commands', 'speckit.specify.md'), 'Specify\n');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'init']);
  return { root, repo };
}

test('creates, lists and removes a worktree', async () => {
  const { root, repo } = makeRepo();
  const worktree = path.join(root, 'repo-worktrees', '001-demo');
  await git.createWorktree(repo, worktree, '001-demo', 'HEAD');
  const worktrees = await git.listWorktrees(repo);
  assert.equal(worktrees.length, 2);
  assert.equal(git.isBranchCheckedOut(worktrees, '001-demo'), true);
  assert.equal((await git.statusPorcelain(worktree)).length, 0);
  await git.removeWorktree(repo, worktree);
  assert.equal((await git.listWorktrees(repo)).length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('preflight rejects invalid branch and accepts a new branch', async () => {
  const { root, repo } = makeRepo();
  const worktree = path.join(root, 'wt');
  const invalid = await preflightCreate({
    projectRoot: repo,
    branch: 'bad..branch',
    baseRef: 'HEAD',
    worktreePath: worktree,
  });
  assert.equal(invalid.ok, false);
  const valid = await preflightCreate({
    projectRoot: repo,
    branch: '001-ok',
    baseRef: 'HEAD',
    worktreePath: worktree,
  });
  assert.equal(valid.ok, true);
  assert.ok(valid.baseSha);
  fs.rmSync(root, { recursive: true, force: true });
});

test('registry allocates unique numbers and persists stage state', async () => {
  const { root, repo } = makeRepo();
  const registry = new Registry(repo, fakeLogger);
  const first = await registry.allocateNumber([path.join(repo, 'specs')]);
  const second = await registry.allocateNumber([path.join(repo, 'specs')]);
  assert.equal(second, first + 1);
  const feature = await registry.addFeature(
    {
      projectRoot: repo,
      title: 'Demo',
      description: 'Demo feature',
      slug: 'demo',
      branch: '002-demo',
      baseRef: 'HEAD',
      baseSha: 'abc',
      worktreePath: path.join(root, 'wt'),
      specDir: 'specs/002-demo',
      number: second,
      sourceIssue: {
        provider: 'github',
        url: 'https://github.com/owner/repo/issues/12',
        projectPath: 'owner/repo',
        number: 12,
      },
    },
    'model-1',
  );
  await registry.setStageStatus(feature.id, 'specify', 'awaiting_review');
  assert.equal((await registry.getFeature(feature.id)).stages.specify.status, 'awaiting_review');
  assert.deepEqual((await registry.getFeature(feature.id)).sourceIssue, {
    provider: 'github',
    url: 'https://github.com/owner/repo/issues/12',
    projectPath: 'owner/repo',
    number: 12,
  });
  fs.rmSync(root, { recursive: true, force: true });
});

test('parses GitHub and GitLab issue URLs into canonical sources', () => {
  const github = parseIssueUrl('https://github.com/owner/repo/issues/123?utm_source=test#issuecomment-1');
  assert.equal(github.provider, 'github');
  assert.equal(github.projectPath, 'owner/repo');
  assert.equal(github.number, 123);
  assert.equal(github.label, 'owner/repo#123');
  assert.equal(github.url, 'https://github.com/owner/repo/issues/123');
  assert.equal(github.apiUrl, 'https://api.github.com/repos/owner/repo/issues/123');

  const bare = parseIssueUrl('github.com/owner/repo/issues/7/');
  assert.equal(bare.url, 'https://github.com/owner/repo/issues/7');
  assert.equal(bare.number, 7);

  const namedPull = parseIssueUrl('https://github.com/pull/pull/issues/3');
  assert.equal(namedPull.label, 'pull/pull#3');

  const gitlab = parseIssueUrl('https://www.gitlab.com/group/sub/project/-/issues/42');
  assert.equal(gitlab.provider, 'gitlab');
  assert.equal(gitlab.projectPath, 'group/sub/project');
  assert.equal(gitlab.number, 42);
  assert.equal(gitlab.label, 'group/sub/project#42');
  assert.equal(gitlab.url, 'https://gitlab.com/group/sub/project/-/issues/42');
  assert.equal(gitlab.apiUrl, 'https://gitlab.com/api/v4/projects/group%2Fsub%2Fproject/issues/42');

  const legacy = parseIssueUrl('https://gitlab.com/group/project/issues/9');
  assert.equal(legacy.url, 'https://gitlab.com/group/project/-/issues/9');

  const namedMergeRequests = parseIssueUrl('https://gitlab.com/merge_requests/project/-/issues/4');
  assert.equal(namedMergeRequests.label, 'merge_requests/project#4');

  assert.equal(looksLikeIssueUrl('https://github.com/owner/repo/issues/1'), true);
  assert.equal(looksLikeIssueUrl('github.com/owner/repo/issues/1'), true);
  assert.equal(looksLikeIssueUrl('Add a login flow'), false);
});

test('reports unsupported and malformed issue URLs clearly', () => {
  const cases = [
    ['https://bitbucket.org/team/repo/issues/12', 'unsupported', /Unsupported issue source "bitbucket\.org"/],
    ['https://example.com/issues/1', 'unsupported', /Unsupported issue source "example\.com"/],
    ['ftp://github.com/owner/repo/issues/1', 'unsupported', /Unsupported URL scheme "ftp"/],
    ['https://github.com/owner/repo/pull/12', 'malformed', /pull request, not an issue/],
    ['https://github.com/owner/repo', 'malformed', /not an issue link/],
    ['https://github.com/owner/repo/issues/abc', 'malformed', /positive integer/],
    ['https://github.com/owner/repo/issues/0', 'malformed', /positive integer/],
    ['https://github.com/owner/repo/issues/1/extra', 'malformed', /not an issue link/],
    ['https://gitlab.com/group/project/-/merge_requests/4', 'malformed', /merge request, not an issue/],
    ['https://gitlab.com/group/project/merge_requests/4', 'malformed', /merge request, not an issue/],
    ['https://gitlab.com/group/project/-/issues/abc', 'malformed', /positive integer/],
    ['https://gitlab.com/onlyone/-/issues/3', 'malformed', /invalid project path/],
    ['not a url', 'malformed', /not a valid issue URL/],
  ];
  for (const [input, code, pattern] of cases) {
    assert.throws(
      () => parseIssueUrl(input),
      (error) => error instanceof IssueSourceError && error.code === code && pattern.test(error.message),
      input,
    );
  }
});

test('fetches GitHub issue details and builds the requirement brief', async () => {
  const source = parseIssueUrl('https://github.com/owner/repo/issues/12');
  let request;
  const fetchImpl = async (url, init) => {
    request = { url, init };
    return new Response(
      JSON.stringify({ title: '  Add login  ', body: 'Users need to sign in.\r\n\r\nSee notes.', state: 'open' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const issue = await fetchIssue(source, { token: 'gh-secret', fetchImpl });
  assert.equal(request.url, 'https://api.github.com/repos/owner/repo/issues/12');
  assert.equal(request.init.headers.Authorization, 'Bearer gh-secret');
  assert.equal(request.init.headers.Accept, 'application/vnd.github+json');
  assert.equal(issue.title, 'Add login');
  assert.equal(issue.body, 'Users need to sign in.\n\nSee notes.');
  assert.equal(issue.state, 'open');
  assert.deepEqual(featureSourceFromIssue(issue), {
    provider: 'github',
    url: 'https://github.com/owner/repo/issues/12',
    projectPath: 'owner/repo',
    number: 12,
  });
  assert.equal(formatIssueBrief(issue), 'Add login\n\nUsers need to sign in.\n\nSee notes.');
});

test('fetches GitLab issue details with an encoded project path', async () => {
  const source = parseIssueUrl('https://gitlab.com/group/sub/project/-/issues/8');
  let request;
  const fetchImpl = async (url, init) => {
    request = { url, init };
    return new Response(JSON.stringify({ title: 'Export CSV', description: null, state: 'opened' }), { status: 200 });
  };

  const issue = await fetchIssue(source, { token: 'gl-secret', fetchImpl });
  assert.equal(request.url, 'https://gitlab.com/api/v4/projects/group%2Fsub%2Fproject/issues/8');
  assert.equal(request.init.headers['PRIVATE-TOKEN'], 'gl-secret');
  assert.equal(issue.body, '');
  assert.equal(issue.state, 'opened');
  assert.equal(formatIssueBrief(issue), 'Export CSV');
});

test('reports inaccessible and failing issue requests clearly', async () => {
  const source = parseIssueUrl('https://github.com/owner/repo/issues/404');
  const respond =
    (status, body = {}, headers = {}) =>
    async () =>
      new Response(JSON.stringify(body), { status, headers });

  await assert.rejects(
    () => fetchIssue(source, { fetchImpl: respond(404, { message: 'Not Found' }) }),
    (error) =>
      error instanceof IssueSourceError &&
      error.code === 'inaccessible' &&
      /Could not access GitHub issue owner\/repo#404/.test(error.message) &&
      /private/.test(error.message),
  );
  await assert.rejects(
    () => fetchIssue(source, { fetchImpl: respond(403, {}, { 'x-ratelimit-remaining': '0' }) }),
    (error) => error instanceof IssueSourceError && error.code === 'unavailable' && /rate-limited/.test(error.message),
  );
  await assert.rejects(
    () => fetchIssue(source, { fetchImpl: respond(401) }),
    (error) =>
      error instanceof IssueSourceError &&
      error.code === 'inaccessible' &&
      /rejected the credentials/.test(error.message),
  );
  await assert.rejects(
    () => fetchIssue(source, { fetchImpl: respond(500) }),
    (error) =>
      error instanceof IssueSourceError &&
      error.code === 'unavailable' &&
      /unavailable right now \(HTTP 500\)/.test(error.message),
  );
  await assert.rejects(
    () =>
      fetchIssue(source, {
        fetchImpl: async () => {
          throw new Error('offline');
        },
      }),
    (error) =>
      error instanceof IssueSourceError && error.code === 'unavailable' && /Could not reach GitHub/.test(error.message),
  );
  await assert.rejects(
    () => fetchIssue(source, { fetchImpl: respond(200, { title: 'PR', pull_request: { url: 'x' } }) }),
    (error) => error instanceof IssueSourceError && error.code === 'unsupported' && /pull request/.test(error.message),
  );
  await assert.rejects(
    () => fetchIssue(source, { fetchImpl: respond(200, { body: 'no title' }) }),
    (error) =>
      error instanceof IssueSourceError &&
      error.code === 'inaccessible' &&
      /does not include a title/.test(error.message),
  );

  const gitlab = parseIssueUrl('https://gitlab.com/group/project/-/issues/5');
  await assert.rejects(
    () => fetchIssue(gitlab, { fetchImpl: respond(404) }),
    (error) =>
      error instanceof IssueSourceError &&
      /Could not access GitLab issue group\/project#5/.test(error.message) &&
      /GITLAB_TOKEN/.test(error.message),
  );
});

test('reconciliation detects missing and orphan worktrees', async () => {
  const { root, repo } = makeRepo();
  const registered = path.join(root, 'repo-worktrees', '001-registered');
  const orphan = path.join(root, 'repo-worktrees', '002-orphan');
  await git.createWorktree(repo, registered, '001-registered', 'HEAD');
  await git.createWorktree(repo, orphan, '002-orphan', 'HEAD');
  const worktrees = await git.listWorktrees(repo);
  const feature = {
    id: 'test-feature',
    status: 'active',
    worktreePath: registered,
    branch: '001-registered',
  };
  const inSync = await findDiscrepancies([feature], worktrees);
  assert.equal(inSync.missing.length, 0);
  assert.equal(inSync.orphans.length, 1);
  assert.equal(inSync.orphans[0].branch, '002-orphan');

  fs.rmSync(registered, { recursive: true, force: true });
  const afterDeletion = await findDiscrepancies([feature], await git.listWorktrees(repo));
  assert.equal(afterDeletion.missing[0].id, 'test-feature');
  fs.rmSync(root, { recursive: true, force: true });
});

test('parses spec-kit task and checklist artifacts', () => {
  const tasks = parseTasks('## Phase 1\n- [ ] T001 [P] first\n- [x] T002 second\n## Polish\n- [ ] T003 third');
  assert.equal(tasks.tasks.length, 3);
  assert.equal(tasks.tasks[0].parallel, true);
  assert.equal(tasks.tasks[1].done, true);
  assert.deepEqual(checklistStats('- [ ] a\n- [x] b'), { total: 2, done: 1 });
  assert.equal(extractClarifications('Text [NEEDS CLARIFICATION: scope]').length, 1);
});

test('loads an installed speckit skill and builds a stage prompt', async () => {
  const { root, repo } = makeRepo();
  const skillDir = path.join(repo, '.github', 'skills', 'speckit-specify');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: speckit.specify\n---\n# Specify $ARGUMENTS\n');
  fs.writeFileSync(path.join(repo, '.specify', 'VERSION'), '0.0.0-test\n');
  const layout = await locateSpecKit(repo);
  assert.ok(layout);
  assert.equal(layout.kind, 'skills');
  assert.equal(layout.files.specify, path.join(skillDir, 'SKILL.md'));

  const feature = {
    id: 'x',
    title: 'Login',
    description: 'Add login',
    slug: 'login',
    number: 1,
    branch: '001-login',
    baseRef: 'main',
    specDir: 'specs/001-login',
    worktreePath: repo,
    stages: {},
  };
  const { prompt, hash } = await buildStagePrompt({
    stage: STAGE_DEFINITIONS.specify,
    layout,
    feature,
    args: 'Add login with email',
    worktreePath: repo,
  });
  assert.match(prompt, /# Specify Add login with email/);
  assert.match(prompt, /stage_complete/);
  assert.match(
    prompt,
    /Required artifact\(s\) for this stage: specs\/001-login\/spec\.md, specs\/001-login\/checklists\/requirements\.md/,
  );
  assert.match(prompt, /SPECIFY_FEATURE_DIRECTORY=/);
  assert.match(prompt, /already chosen and fixed to 'specs\/001-login'/);
  assert.match(prompt, /Do NOT create, rename, or timestamp another directory/);
  assert.doesNotMatch(prompt, /^---/);
  assert.equal(hash.length, 64);
  fs.rmSync(root, { recursive: true, force: true });
});

test('stage gates reject unresolved clarifications and missing artifacts', async () => {
  const { root, repo } = makeRepo();
  const feature = { specDir: 'specs/001-demo' };
  const specDir = path.join(repo, feature.specDir);
  fs.mkdirSync(specDir, { recursive: true });
  const failing = await validateArtifacts(STAGE_DEFINITIONS.specify, feature, repo);
  assert.equal(failing.ok, false);

  fs.writeFileSync(path.join(specDir, 'spec.md'), 'Need [NEEDS CLARIFICATION: scope]\n');
  fs.mkdirSync(path.join(specDir, 'checklists'), { recursive: true });
  fs.writeFileSync(path.join(specDir, 'checklists', 'requirements.md'), '- [ ] Check\n');
  const unresolved = await validateArtifacts(STAGE_DEFINITIONS.specify, feature, repo);
  assert.equal(unresolved.ok, false);
  assert.match(unresolved.reason, /clarification/);

  fs.writeFileSync(path.join(specDir, 'spec.md'), 'Complete spec\n');
  const passing = await validateArtifacts(STAGE_DEFINITIONS.specify, feature, repo);
  assert.equal(passing.ok, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('provisioning copies missing Spec Kit files into a worktree without overwriting or escaping', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'specflow-provision-'));
  const project = path.join(root, 'project');
  const worktree = path.join(root, 'worktree');
  const outside = path.join(root, 'outside.txt');
  fs.mkdirSync(path.join(project, '.specify', 'scripts', 'bash'), { recursive: true });
  fs.mkdirSync(path.join(project, '.specify', 'templates'), { recursive: true });
  fs.mkdirSync(path.join(project, '.specify', 'memory'), { recursive: true });
  fs.mkdirSync(path.join(project, '.specify', 'integrations'), { recursive: true });
  fs.mkdirSync(path.join(project, '.github', 'skills', 'speckit-plan'), { recursive: true });
  fs.mkdirSync(path.join(worktree, '.specify', 'templates'), { recursive: true });
  fs.writeFileSync(outside, 'not for the worktree\n');

  const script = path.join(project, '.specify', 'scripts', 'bash', 'setup-plan.sh');
  fs.writeFileSync(script, '#!/usr/bin/env bash\necho setup-plan\n');
  fs.chmodSync(script, 0o755);
  fs.writeFileSync(path.join(project, '.specify', 'templates', 'plan-template.md'), 'main template\n');
  fs.writeFileSync(path.join(project, '.specify', 'memory', 'constitution.md'), 'main constitution\n');
  fs.writeFileSync(path.join(project, '.specify', 'feature.json'), '{"feature_directory":"specs/001-main"}\n');
  fs.writeFileSync(
    path.join(project, '.specify', 'integration.json'),
    JSON.stringify({ integration: 'copilot', installed_integrations: ['copilot'] }),
  );
  fs.writeFileSync(
    path.join(project, '.specify', 'integrations', 'copilot.manifest.json'),
    JSON.stringify({
      files: {
        '.github/skills/speckit-plan/SKILL.md': 'hash',
        '../escape.txt': 'hash',
        '/etc/passwd': 'hash',
      },
    }),
  );
  fs.writeFileSync(path.join(project, '.github', 'skills', 'speckit-plan', 'SKILL.md'), '# Plan\n');
  fs.symlinkSync(outside, path.join(project, '.specify', 'linked-secret.txt'));

  // Files that already exist in the worktree belong to its branch and stay untouched.
  fs.writeFileSync(path.join(worktree, '.specify', 'templates', 'plan-template.md'), 'worktree template\n');
  fs.writeFileSync(path.join(worktree, '.specify', 'feature.json'), '{"feature_directory":"specs/009-worktree"}\n');

  const result = await provisionSpecKit(project, worktree);
  assert.ok(result.copied.includes('.specify/scripts/bash/setup-plan.sh'));
  assert.ok(result.copied.includes('.specify/memory/constitution.md'));
  assert.ok(result.copied.includes('.github/skills/speckit-plan/SKILL.md'));
  assert.ok(!result.copied.includes('.specify/feature.json'));
  assert.ok(!result.copied.includes('.specify/linked-secret.txt'));
  assert.equal(
    fs.readFileSync(path.join(worktree, '.specify', 'templates', 'plan-template.md'), 'utf8'),
    'worktree template\n',
  );
  assert.equal(
    fs.readFileSync(path.join(worktree, '.specify', 'feature.json'), 'utf8'),
    '{"feature_directory":"specs/009-worktree"}\n',
  );
  assert.equal(
    fs.readFileSync(path.join(worktree, '.specify', 'memory', 'constitution.md'), 'utf8'),
    'main constitution\n',
  );
  assert.equal(
    fs.readFileSync(path.join(worktree, '.github', 'skills', 'speckit-plan', 'SKILL.md'), 'utf8'),
    '# Plan\n',
  );
  assert.ok((fs.statSync(path.join(worktree, '.specify', 'scripts', 'bash', 'setup-plan.sh')).mode & 0o111) !== 0);
  assert.ok(result.copied.every((entry) => !entry.startsWith('..') && !entry.startsWith('/')));
  assert.equal(fs.existsSync(path.join(root, 'escape.txt')), false);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'not for the worktree\n');
  fs.rmSync(root, { recursive: true, force: true });
});

test('command environment strips secrets and exports the feature context', () => {
  const env = commandEnvironment(
    {
      PATH: '/usr/bin',
      GITHUB_TOKEN: 'secret',
      MY_API_KEY: 'secret',
      PASSWORD: 'secret',
      NORMAL_VAR: 'kept',
    },
    { cwd: '/tmp/specflow-worktree', feature: { specDir: 'specs/003-custom', branch: 'feature/custom-name' } },
  );
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.NORMAL_VAR, 'kept');
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.MY_API_KEY, undefined);
  assert.equal(env.PASSWORD, undefined);
  assert.equal(env.SPECIFY_FEATURE_DIRECTORY, path.resolve('/tmp/specflow-worktree', 'specs/003-custom'));
  assert.equal(env.SPECIFY_FEATURE, 'feature/custom-name');
});

test('service switches tracked projects and rejects non-repositories', async () => {
  const Module = require('node:module');
  const first = makeRepo();
  const second = makeRepo();
  const originalLoad = Module._load;
  class EventEmitter {
    constructor() {
      this.event = () => ({ dispose() {} });
    }
    fire() {}
    dispose() {}
  }
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        EventEmitter,
        workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
        window: {},
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  let SpecFlowService;
  try {
    ({ SpecFlowService } = require('../out/orchestrator/service.js'));
  } finally {
    Module._load = originalLoad;
  }

  const service = new SpecFlowService(first.repo, fakeLogger);
  assert.equal(await service.switchProject(second.repo), await git.repoTopLevel(second.repo));
  assert.equal(service.repoRoot, await git.repoTopLevel(second.repo));
  assert.deepEqual(await service.registry.listFeatures(), []);
  assert.ok(fs.existsSync(path.join(service.repoRoot, '.git', 'specflow', 'registry.json')));
  const nested = path.join(service.repoRoot, 'nested', 'folder');
  fs.mkdirSync(nested, { recursive: true });
  assert.equal(await service.switchProject(nested), service.repoRoot);
  const mainRoot = service.repoRoot;
  const linked = path.join(second.root, 'second-worktrees', '001-linked');
  await git.createWorktree(mainRoot, linked, '001-linked', 'HEAD');
  assert.equal(await service.switchProject(linked), mainRoot);
  assert.equal(await git.primaryWorktreeRoot(nested), mainRoot);
  await assert.rejects(() => service.switchProject(first.root), /Not a git repository/);
  assert.equal(service.repoRoot, mainRoot);
  service.dispose();

  fs.rmSync(first.root, { recursive: true, force: true });
  fs.rmSync(second.root, { recursive: true, force: true });
});

test('deleting a requirement removes its worktree, branch, run logs and registry entry', async () => {
  const Module = require('node:module');
  const { RunStore } = require('../out/state/runStore.js');
  const { root, repo } = makeRepo();
  const worktree = path.join(root, 'repo-worktrees', '001-demo');
  await git.createWorktree(repo, worktree, '001-demo', 'HEAD');
  fs.writeFileSync(path.join(worktree, 'dirty.txt'), 'uncommitted\n');

  const registry = new Registry(repo, fakeLogger);
  const feature = await registry.addFeature(
    {
      projectRoot: repo,
      title: 'Demo requirement',
      description: 'Demo requirement',
      slug: 'demo',
      branch: '001-demo',
      baseRef: 'main',
      baseSha: '',
      number: 1,
      worktreePath: worktree,
      specDir: 'specs/001-demo',
    },
    'test-model',
  );
  const runStore = new RunStore(repo);
  await runStore.append(feature.id, 'run-1', { ts: new Date().toISOString(), type: 'text', text: 'hello' });
  const featureStateDir = path.join(repo, '.git', 'specflow', 'features', feature.id);
  assert.ok(fs.existsSync(featureStateDir));

  const originalLoad = Module._load;
  class EventEmitter {
    constructor() {
      this.event = () => ({ dispose() {} });
    }
    fire() {}
    dispose() {}
  }
  let observedOptions;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        EventEmitter,
        workspace: {
          getConfiguration: () => ({ get: (_key, fallback) => fallback }),
          workspaceFolders: [],
          updateWorkspaceFolders() {},
        },
        window: {
          showWarningMessage: async (_message, options, item) => {
            observedOptions = options;
            return item;
          },
          showInformationMessage: async () => undefined,
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const servicePath = require.resolve('../out/orchestrator/service.js');
  delete require.cache[servicePath];
  let SpecFlowService;
  try {
    ({ SpecFlowService } = require(servicePath));
  } finally {
    Module._load = originalLoad;
  }

  const service = new SpecFlowService(repo, fakeLogger);
  assert.equal(await service.deleteFeature(feature.id), true);
  assert.equal(observedOptions.modal, true);
  assert.match(observedOptions.detail, /uncommitted changes/);
  assert.equal(fs.existsSync(worktree), false);
  assert.equal((await git.listWorktrees(repo)).length, 1);
  assert.equal(await git.branchExists(repo, '001-demo'), false);
  assert.deepEqual(await service.registry.listFeatures(), []);
  assert.equal(fs.existsSync(featureStateDir), false);
  // Deleting an already removed feature is a no-op.
  assert.equal(await service.deleteFeature(feature.id), false);
  service.dispose();

  fs.rmSync(root, { recursive: true, force: true });
});

test('change history lists commits, working changes and diffs for a feature worktree', async () => {
  const { root, repo } = makeRepo();
  const baseSha = await git.resolveCommit(repo, 'HEAD');
  const baseRef = await git.currentBranch(repo);
  const worktree = path.join(root, 'repo-worktrees', '001-demo');
  await git.createWorktree(repo, worktree, '001-demo', 'HEAD');

  fs.writeFileSync(path.join(worktree, 'feature.txt'), 'hello feature\n');
  execFileSync('git', ['-C', worktree, 'add', '-A']);
  execFileSync('git', ['-C', worktree, 'commit', '-qm', 'Add feature file']);
  const commitHash = await git.resolveCommit(worktree, 'HEAD');

  fs.appendFileSync(path.join(worktree, 'README.md'), 'uncommitted edit\n');
  fs.writeFileSync(path.join(worktree, 'notes.txt'), 'untracked\n');

  const changes = await collectFeatureChanges({
    worktreePath: worktree,
    branch: '001-demo',
    baseRef,
    baseSha,
  });
  assert.equal(changes.ahead, 1);
  assert.equal(changes.behind, 0);
  assert.equal(changes.commits.length, 1);
  assert.equal(changes.commits[0].hash, commitHash);
  assert.equal(changes.commits[0].subject, 'Add feature file');
  assert.equal(changes.commits[0].filesChanged, 1);
  assert.equal(changes.commits[0].additions, 1);
  assert.match(changes.diff, /feature\.txt/);
  assert.match(changes.diff, /\+hello feature/);
  assert.match(changes.diff, /\+uncommitted edit/);
  assert.equal(changes.selectedCommit, undefined);
  assert.deepEqual(changes.working.map((file) => `${file.status}:${file.path}`).sort(), ['?:notes.txt', 'M:README.md']);

  const single = await collectFeatureChanges({
    worktreePath: worktree,
    branch: '001-demo',
    baseRef,
    baseSha,
    commit: commitHash.slice(0, 7),
  });
  assert.equal(single.selectedCommit, commitHash);
  assert.equal(single.selectedCommitSubject, 'Add feature file');
  assert.match(single.diff, /Add feature file/);
  assert.match(single.diff, /\+hello feature/);
  assert.doesNotMatch(single.diff, /uncommitted edit/);

  fs.rmSync(root, { recursive: true, force: true });
});

test('recent projects deduplicate paths and keep the newest first', () => {
  const a = path.join(os.tmpdir(), 'specflow-recent-a');
  const b = path.join(os.tmpdir(), 'specflow-recent-b');
  const c = path.join(os.tmpdir(), 'specflow-recent-c');
  let recent = addRecentProject([], a);
  assert.deepEqual(recent, [path.resolve(a)]);
  recent = addRecentProject(recent, b);
  assert.deepEqual(recent, [path.resolve(b), path.resolve(a)]);
  recent = addRecentProject(recent, a);
  assert.deepEqual(recent, [path.resolve(a), path.resolve(b)]);
  recent = addRecentProject(recent, c, 2);
  assert.deepEqual(recent, [path.resolve(c), path.resolve(a)]);
});

test('model file writes are restricted to the feature spec directory', () => {
  assert.doesNotThrow(() => assertSpecPathAllowed('specs/004-demo', 'specs/004-demo/spec.md'));
  assert.doesNotThrow(() => assertSpecPathAllowed('specs/004-demo', 'specs/004-demo/checklists/requirements.md'));
  assert.doesNotThrow(() => assertSpecPathAllowed('specs/004-demo', 'src/app.ts'));
  assert.throws(
    () => assertSpecPathAllowed('specs/004-demo', 'specs/20231005-123456-demo/spec.md'),
    /must stay inside the current feature directory 'specs\/004-demo'/,
  );
  assert.throws(
    () => assertSpecPathAllowed('specs/004-demo', 'specs\\other\\plan.md'),
    /must stay inside the current feature directory/,
  );
  assert.throws(() => assertSpecPathAllowed('specs/004-demo', 'specs'), /must stay inside/);
});

test('misplaced untracked spec artifacts are moved into the feature directory', async () => {
  const { root, repo } = makeRepo();
  fs.mkdirSync(path.join(repo, 'specs', '001-existing'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'specs', '001-existing', 'spec.md'), 'tracked feature\n');
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'existing spec']);

  const stray = path.join(repo, 'specs', '20231005-123456-demo');
  fs.mkdirSync(path.join(stray, 'checklists'), { recursive: true });
  fs.writeFileSync(path.join(stray, 'spec.md'), '# Demo spec\n');
  fs.writeFileSync(path.join(stray, 'checklists', 'requirements.md'), '- [x] Ready\n');
  fs.writeFileSync(path.join(stray, 'notes.txt'), 'leave unrelated files alone\n');

  const feature = { specDir: 'specs/004-demo' };
  const recovered = await recoverMisplacedSpecArtifacts(feature, STAGE_DEFINITIONS.specify, repo);
  assert.deepEqual(recovered.moved.map((item) => item.to).sort(), [
    'specs/004-demo/checklists/requirements.md',
    'specs/004-demo/spec.md',
  ]);
  assert.equal(fs.readFileSync(path.join(repo, 'specs', '004-demo', 'spec.md'), 'utf8'), '# Demo spec\n');
  assert.equal(
    fs.readFileSync(path.join(repo, 'specs', '004-demo', 'checklists', 'requirements.md'), 'utf8'),
    '- [x] Ready\n',
  );
  // Tracked specs and unrelated files are untouched.
  assert.equal(fs.readFileSync(path.join(repo, 'specs', '001-existing', 'spec.md'), 'utf8'), 'tracked feature\n');
  assert.equal(fs.readFileSync(path.join(stray, 'notes.txt'), 'utf8'), 'leave unrelated files alone\n');

  // A stray duplicate is removed when the canonical artifact already exists.
  fs.mkdirSync(stray, { recursive: true });
  fs.writeFileSync(path.join(stray, 'spec.md'), '# Older duplicate\n');
  const duplicate = await recoverMisplacedSpecArtifacts(feature, STAGE_DEFINITIONS.specify, repo);
  assert.deepEqual(duplicate.removed, ['specs/20231005-123456-demo/spec.md']);
  assert.equal(fs.readFileSync(path.join(repo, 'specs', '004-demo', 'spec.md'), 'utf8'), '# Demo spec\n');
  assert.equal(fs.existsSync(path.join(stray, 'spec.md')), false);
  assert.equal(fs.existsSync(path.join(stray, 'checklists')), false);
  assert.equal(fs.readFileSync(path.join(stray, 'notes.txt'), 'utf8'), 'leave unrelated files alone\n');
  fs.rmSync(root, { recursive: true, force: true });
});

test('sandbox blocks escapes, symlink escapes and sensitive files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'specflow-sandbox-'));
  const cwd = path.join(root, 'project');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret\n');
  const realCwd = fs.realpathSync(cwd);

  await assert.rejects(() => resolveInside(cwd, '../outside/secret.txt'), /outside the worktree/);
  await assert.rejects(() => resolveInside(cwd, '/etc/passwd'), /outside the worktree/);
  await assert.rejects(() => resolveInside(cwd, ''));
  await assert.rejects(() => resolveInside(cwd, 'a\0b'));
  assert.equal(await resolveInside(cwd, 'specs/001-demo/spec.md'), path.join(realCwd, 'specs', '001-demo', 'spec.md'));

  // A symlinked directory inside the worktree must not allow reads or writes outside it.
  fs.symlinkSync(outside, path.join(cwd, 'escape-dir'), 'dir');
  await assert.rejects(() => resolveInside(cwd, 'escape-dir/secret.txt'), /symbolic link/);

  // A dangling symlink must not be followed when creating a new file.
  fs.symlinkSync(path.join(outside, 'planted.txt'), path.join(cwd, 'dangling.txt'));
  await assert.rejects(() => resolveInside(cwd, 'dangling.txt'), /symbolic link/);

  assert.equal(isSensitivePath(path.join(realCwd, '.env'), realCwd), true);
  assert.equal(isSensitivePath(path.join(realCwd, '.env.production'), realCwd), true);
  assert.equal(isSensitivePath(path.join(realCwd, '.env.example'), realCwd), false);
  assert.equal(isSensitivePath(path.join(realCwd, '.git', 'config'), realCwd), true);
  assert.equal(isSensitivePath(path.join(realCwd, 'certs', 'server.pem'), realCwd), true);
  assert.equal(isSensitivePath(path.join(realCwd, 'specs', '001-demo', 'spec.md'), realCwd), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('doctor allows initialization through uv when the specify CLI is missing', async () => {
  const { root, repo } = makeRepo();
  fs.writeFileSync(path.join(repo, '.specify', 'VERSION'), '0.0.0-test\n');

  const withUv = await doctor({
    projectRoot: repo,
    trusted: true,
    modelAvailable: true,
    cli: { cliAvailable: false, uvAvailable: true },
  });
  assert.equal(withUv.canInitialize, true);
  assert.equal(withUv.cliAvailable, false);
  assert.match(withUv.checks.find((check) => check.id === 'cli').detail, /uv/);
  assert.equal(withUv.initialized, true);

  const withoutUv = await doctor({
    projectRoot: repo,
    trusted: true,
    modelAvailable: true,
    cli: { cliAvailable: false, uvAvailable: false },
  });
  assert.equal(withoutUv.canInitialize, true);
  const withoutUvDetail = withoutUv.checks.find((check) => check.id === 'cli').detail;
  assert.match(withoutUvDetail, /can install uv/);
  assert.match(withoutUvDetail, /uv tool install/);

  const untrusted = await doctor({
    projectRoot: repo,
    trusted: false,
    modelAvailable: true,
    cli: { cliAvailable: true, uvAvailable: false },
  });
  assert.equal(untrusted.canInitialize, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('spec-kit init runs non-interactively and reports detected command files', {
  skip: process.platform === 'win32',
}, async () => {
  const { root, repo } = makeRepo();
  fs.rmSync(path.join(repo, '.specify'), { recursive: true, force: true });
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const fake = path.join(bin, 'specify');
  fs.writeFileSync(
    fake,
    [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "specify 9.9.9-test"; exit 0; fi',
      'if [ "$1" = "init" ]; then',
      '  mkdir -p .github/skills/speckit-specify .specify',
      '  printf "%s\\n" "$@" > .fake-init-args',
      '  echo "# fake" > .github/skills/speckit-specify/SKILL.md',
      '  exit 0',
      'fi',
      'exit 2',
      '',
    ].join('\n'),
  );
  fs.chmodSync(fake, 0o755);

  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ''}`;
  try {
    const lines = [];
    const channel = { appendLine: (line) => lines.push(line) };
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
    let installUvCalls = 0;
    await runSpecKitInit({
      projectRoot: repo,
      cliAvailable: true,
      channel,
      token,
      installUv: async () => {
        installUvCalls += 1;
        throw new Error('uv should not be installed when the specify CLI is already available');
      },
    });
    assert.equal(installUvCalls, 0);

    const args = fs.readFileSync(path.join(repo, '.fake-init-args'), 'utf8').trim().split('\n');
    assert.deepEqual(args, ['init', '--here', '--force', '--non-interactive', '--integration', 'copilot']);
    assert.ok(lines.some((line) => line.includes('specify 9.9.9-test')));
    assert.ok(lines.some((line) => line.includes('finished successfully')));
    assert.equal(await isSpecKitInstalled(repo), true);
  } finally {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('selects the official uv installer command per platform', () => {
  const unix = uvInstallCommand('darwin');
  assert.equal(unix.command, 'sh');
  assert.deepEqual(unix.args, ['-c', 'curl -LsSf https://astral.sh/uv/install.sh | sh']);
  assert.equal(unix.display, 'curl -LsSf https://astral.sh/uv/install.sh | sh');

  const windows = uvInstallCommand('win32');
  assert.equal(windows.command, 'powershell');
  assert.match(windows.args.join(' '), /irm https:\/\/astral\.sh\/uv\/install\.ps1 \| iex/);
  assert.match(windows.display, /^powershell -NoProfile -ExecutionPolicy Bypass -Command/);
});

function isolateSpecKitEnv(root) {
  const bin = path.join(root, 'bin');
  const uvBin = path.join(root, 'uv-bin');
  const toolBin = path.join(root, 'tool-bin');
  const home = path.join(root, 'home');
  for (const dir of [bin, uvBin, toolBin, home]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const saved = {};
  const values = {
    PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
    HOME: home,
    UV_INSTALL_DIR: uvBin,
    UV_TOOL_BIN_DIR: toolBin,
    XDG_BIN_HOME: uvBin,
  };
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  return {
    bin,
    uvBin,
    toolBin,
    restore() {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    },
  };
}

test('spec-kit init installs uv when missing, then the CLI and project files', {
  skip: process.platform === 'win32',
}, async () => {
  const { root, repo } = makeRepo();
  fs.rmSync(path.join(repo, '.specify'), { recursive: true, force: true });
  const env = isolateSpecKitEnv(root);
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
  try {
    const specArgsPath = path.join(root, 'fake-uv-args');
    const fakeUvTemplate = path.join(root, 'uv.template');
    fs.writeFileSync(
      fakeUvTemplate,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo "uv 9.9.9-test"; exit 0; fi',
        `printf "%s\\n" "$@" > "${specArgsPath}"`,
        'if [ "$1" = "tool" ] && [ "$2" = "install" ]; then',
        `  cp "${path.join(root, 'specify.template')}" "$UV_TOOL_BIN_DIR/specify"`,
        '  chmod +x "$UV_TOOL_BIN_DIR/specify"',
        '  exit 0',
        'fi',
        'exit 2',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(root, 'specify.template'),
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo "specify 9.9.9-test"; exit 0; fi',
        'if [ "$1" = "init" ]; then',
        '  mkdir -p .github/skills/speckit-specify .specify',
        '  printf "%s\\n" "$@" > .fake-init-args',
        '  echo "# fake" > .github/skills/speckit-specify/SKILL.md',
        '  exit 0',
        'fi',
        'exit 2',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    let installUvCalls = 0;
    const lines = [];
    const channel = { appendLine: (line) => lines.push(line) };
    await runSpecKitInit({
      projectRoot: repo,
      cliAvailable: false,
      channel,
      token,
      installUv: async () => {
        installUvCalls += 1;
        fs.copyFileSync(fakeUvTemplate, path.join(env.uvBin, 'uv'));
        fs.chmodSync(path.join(env.uvBin, 'uv'), 0o755);
        return { code: 0, signal: null, cancelled: false, output: ['installed uv'] };
      },
    });

    assert.equal(installUvCalls, 1);
    assert.deepEqual(fs.readFileSync(specArgsPath, 'utf8').trim().split('\n'), [
      'tool',
      'install',
      'specify-cli',
      '--from',
      'git+https://github.com/github/spec-kit.git',
    ]);
    assert.deepEqual(fs.readFileSync(path.join(repo, '.fake-init-args'), 'utf8').trim().split('\n'), [
      'init',
      '--here',
      '--force',
      '--non-interactive',
      '--integration',
      'copilot',
    ]);
    assert.ok(lines.some((line) => line.includes('uv was not found')));
    assert.ok(lines.some((line) => line.includes('uv installed (uv 9.9.9-test)')));
    assert.ok(lines.some((line) => line.includes('Spec Kit CLI installed')));
    assert.ok(lines.some((line) => line.includes('finished successfully')));
    assert.equal(await isSpecKitInstalled(repo), true);
  } finally {
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('spec-kit setup reports uv installer failures and cancellation clearly', {
  skip: process.platform === 'win32',
}, async () => {
  const { root, repo } = makeRepo();
  fs.rmSync(path.join(repo, '.specify'), { recursive: true, force: true });
  const env = isolateSpecKitEnv(root);
  const channel = { appendLine() {} };
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
  const runWithInstaller = (installUv) =>
    runSpecKitInit({ projectRoot: repo, cliAvailable: false, channel, token, installUv });
  try {
    await assert.rejects(
      () => runWithInstaller(async () => ({ code: null, signal: 'SIGTERM', cancelled: true, output: [] })),
      (error) => error instanceof SpecKitSetupError && /uv installation was cancelled/.test(error.message),
    );
    await assert.rejects(
      () => runWithInstaller(async () => ({ code: 1, signal: null, cancelled: false, output: ['network down'] })),
      (error) =>
        error instanceof SpecKitSetupError &&
        /Installing uv failed \(exit code 1\)/.test(error.message) &&
        /network down/.test(error.message),
    );
    await assert.rejects(
      () => runWithInstaller(async () => ({ code: 0, signal: null, cancelled: false, output: [] })),
      (error) =>
        error instanceof SpecKitSetupError && /uv installation finished, but uv could not be found/.test(error.message),
    );
    await assert.rejects(
      () =>
        runWithInstaller(async () => {
          throw new Error('spawn sh ENOENT');
        }),
      (error) =>
        error instanceof SpecKitSetupError && /Could not start the uv installer: spawn sh ENOENT/.test(error.message),
    );
  } finally {
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('spec-kit setup reports Spec Kit CLI installation failures clearly', {
  skip: process.platform === 'win32',
}, async () => {
  const { root, repo } = makeRepo();
  fs.rmSync(path.join(repo, '.specify'), { recursive: true, force: true });
  const env = isolateSpecKitEnv(root);
  const channel = { appendLine() {} };
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
  try {
    fs.writeFileSync(
      path.join(env.uvBin, 'uv'),
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo "uv 9.9.9-test"; exit 0; fi',
        'echo "network down"',
        'exit 1',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    await assert.rejects(
      () =>
        runSpecKitInit({
          projectRoot: repo,
          cliAvailable: false,
          channel,
          token,
          installUv: async () => {
            throw new Error('uv was already available, installer should not run');
          },
        }),
      (error) =>
        error instanceof SpecKitSetupError &&
        /Installing the Spec Kit CLI failed \(exit code 1\)/.test(error.message) &&
        /network down/.test(error.message),
    );
    assert.equal(fs.existsSync(path.join(repo, '.fake-init-args')), false);
  } finally {
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
