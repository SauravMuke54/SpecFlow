import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isGitRepo } from '../git/gitCli';
import { type CliInfo, detectCli, INIT_HINT, UV_INSTALL_HINT } from './cli';
import { hasSpecKit } from './locator';

export interface DoctorCheck {
  id: 'trust' | 'git' | 'cli' | 'speckit' | 'model';
  label: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  initialized: boolean;
  canInitialize: boolean;
  cliAvailable: boolean;
  uvAvailable: boolean;
}

export interface DoctorInput {
  projectRoot: string;
  trusted: boolean;
  modelAvailable: boolean;
  /** Optional pre-detected CLI info, mainly for tests. */
  cli?: CliInfo;
}

async function hasDirectory(root: string, relative: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.join(root, relative));
    return stat.isDirectory();
  } catch {
    return false;
  }
}

function cliDetail(cli: CliInfo): string {
  if (cli.cliAvailable) {
    const version = cli.cliVersion?.trim();
    if (!version) {
      return 'Installed';
    }
    return version.toLowerCase().startsWith('specify') ? version : `specify ${version}`;
  }
  if (cli.uvAvailable) {
    return `Not installed. SpecFlow can install it with uv (${UV_INSTALL_HINT}).`;
  }
  return `Install uv (https://docs.astral.sh/uv/), then run: ${UV_INSTALL_HINT}`;
}

export async function doctor(input: DoctorInput): Promise<DoctorReport> {
  const [cli, gitOk, speckitOk] = await Promise.all([
    input.cli ? Promise.resolve(input.cli) : detectCli(),
    isGitRepo(input.projectRoot),
    hasDirectory(input.projectRoot, '.specify'),
  ]);
  const layout = speckitOk ? await hasSpecKit(input.projectRoot) : false;
  const checks: DoctorCheck[] = [
    {
      id: 'trust',
      label: 'Workspace trust',
      ok: input.trusted,
      detail: input.trusted ? 'Trusted' : 'Open the folder in a trusted workspace',
    },
    {
      id: 'git',
      label: 'Git repository',
      ok: gitOk,
      detail: gitOk ? 'Detected' : `Not a git repository: ${input.projectRoot}`,
    },
    {
      id: 'cli',
      label: 'Spec Kit CLI',
      ok: cli.cliAvailable,
      detail: cliDetail(cli),
    },
    {
      id: 'speckit',
      label: 'Spec Kit project files',
      ok: speckitOk,
      detail: layout
        ? 'Installed commands or skills detected'
        : speckitOk
          ? '.specify/ found, but no known command layout was detected'
          : `Not initialized. SpecFlow can run "${INIT_HINT}" for you.`,
    },
    {
      id: 'model',
      label: 'Copilot model',
      ok: input.modelAvailable,
      detail: input.modelAvailable ? 'Available' : 'Sign in to GitHub Copilot and enable a chat model',
    },
  ];

  // The CLI can be installed with uv when it is missing, so uv is enough to proceed.
  const cliReady = cli.cliAvailable || cli.uvAvailable;
  return {
    checks,
    initialized: speckitOk && layout,
    canInitialize: input.trusted && gitOk && cliReady,
    cliAvailable: cli.cliAvailable,
    uvAvailable: cli.uvAvailable,
  };
}
