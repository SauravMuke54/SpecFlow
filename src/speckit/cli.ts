import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SPEC_KIT_SOURCE = 'git+https://github.com/github/spec-kit.git';
export const UV_INSTALL_ARGS = ['tool', 'install', 'specify-cli', '--from', SPEC_KIT_SOURCE];
export const UV_RUN_PREFIX = ['tool', 'run', '--from', SPEC_KIT_SOURCE, 'specify'];
/** Non-interactive init that works both for fresh projects and re-runs. */
export const INIT_ARGS = ['init', '--here', '--force', '--non-interactive', '--integration', 'copilot'];
export const UV_INSTALL_HINT = `uv tool install specify-cli --from ${SPEC_KIT_SOURCE}`;
export const UV_INSTALLER_URL = 'https://astral.sh/uv/install.sh';
export const UV_INSTALLER_PS1_URL = 'https://astral.sh/uv/install.ps1';
export const INIT_HINT = 'specify init --here --force --non-interactive --integration copilot';

export interface UvInstallCommand {
  command: string;
  args: string[];
  /** Human-readable command shown in confirmations and the output channel. */
  display: string;
}

/** Official uv installer invocation for the given platform. */
export function uvInstallCommand(platform: NodeJS.Platform = process.platform): UvInstallCommand {
  if (platform === 'win32') {
    const script = `irm ${UV_INSTALLER_PS1_URL} | iex`;
    return {
      command: 'powershell',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      display: `powershell -NoProfile -ExecutionPolicy Bypass -Command "${script}"`,
    };
  }
  const script = `curl -LsSf ${UV_INSTALLER_URL} | sh`;
  return {
    command: 'sh',
    args: ['-c', script],
    display: script,
  };
}

export interface CliInfo {
  cliAvailable: boolean;
  cliPath?: string;
  cliVersion?: string;
  uvAvailable: boolean;
  uvPath?: string;
  uvVersion?: string;
}

interface ExecResult {
  stdout: string;
  stderr: string;
}

async function tryExec(file: string, args: string[], timeout = 8000): Promise<ExecResult | undefined> {
  try {
    return await execFileAsync(file, args, { encoding: 'utf8', timeout, windowsHide: true });
  } catch {
    return undefined;
  }
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  );
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Directories where `uv tool install` places executables. */
async function uvToolBinDirs(): Promise<string[]> {
  const dirs = new Set<string>();
  const configured = process.env.UV_TOOL_BIN_DIR?.trim();
  if (configured) {
    dirs.add(configured);
  }
  const result = await tryExec('uv', ['tool', 'dir', '--bin']);
  const reported = result ? firstLine(result.stdout) : '';
  if (reported) {
    dirs.add(reported);
  }
  dirs.add(path.join(os.homedir(), '.local', 'bin'));
  return [...dirs];
}

/** Directories where the official uv installer may place the `uv` binary. */
function uvInstallDirs(): string[] {
  const dirs = new Set<string>();
  for (const configured of [process.env.UV_INSTALL_DIR, process.env.XDG_BIN_HOME]) {
    const value = configured?.trim();
    if (value) {
      dirs.add(value);
    }
  }
  dirs.add(path.join(os.homedir(), '.local', 'bin'));
  dirs.add(path.join(os.homedir(), '.cargo', 'bin'));
  return [...dirs];
}

async function probeExecutable(file: string): Promise<{ path: string; version: string } | undefined> {
  const result = await tryExec(file, ['--version']);
  if (!result) {
    return undefined;
  }
  const version = firstLine(result.stdout) || firstLine(result.stderr) || 'available';
  return { path: file, version };
}

/**
 * Finds a working `uv` executable on PATH or in the directories used by the
 * official installer, so a freshly installed uv works without restarting VS
 * Code or reloading the shell PATH.
 */
export async function resolveUv(): Promise<{ path: string; version: string } | undefined> {
  const onPath = await probeExecutable('uv');
  if (onPath) {
    return onPath;
  }
  const executable = process.platform === 'win32' ? 'uv.exe' : 'uv';
  for (const dir of uvInstallDirs()) {
    const candidate = path.join(dir, executable);
    if (await exists(candidate)) {
      const found = await probeExecutable(candidate);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

async function probeSpecify(file: string): Promise<{ path: string; version: string } | undefined> {
  return probeExecutable(file);
}

/**
 * Finds a working `specify` executable even when the VS Code process has a
 * stale PATH that lacks the uv tool bin directory.
 */
export async function resolveSpecify(): Promise<{ path: string; version: string } | undefined> {
  const onPath = await probeSpecify('specify');
  if (onPath) {
    return onPath;
  }
  const executable = process.platform === 'win32' ? 'specify.exe' : 'specify';
  for (const dir of await uvToolBinDirs()) {
    const candidate = path.join(dir, executable);
    if (await exists(candidate)) {
      const found = await probeSpecify(candidate);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

export async function detectCli(): Promise<CliInfo> {
  const [uv, cli] = await Promise.all([resolveUv(), resolveSpecify()]);
  return {
    cliAvailable: Boolean(cli),
    cliPath: cli?.path,
    cliVersion: cli?.version,
    uvAvailable: Boolean(uv),
    uvPath: uv?.path,
    uvVersion: uv?.version,
  };
}

export interface CancellationTokenLike {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}

export interface StreamedResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  cancelled: boolean;
  output: string[];
}

export interface StreamOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onOutput?: (line: string) => void;
  token?: CancellationTokenLike;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape sequences are intentionally matched here.
const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

function cleanLine(line: string): string {
  return line.replace(ANSI_PATTERN, '').replace(/\r+$/g, '');
}

/** Runs a command, streaming cleaned output line by line. Rejects only if spawning fails. */
export function runStreamed(command: string, args: string[], options: StreamOptions = {}): Promise<StreamedResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
    });
    const output: string[] = [];
    const pending: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };
    let cancelled = false;
    let settled = false;

    const emit = (raw: string): void => {
      const line = cleanLine(raw);
      if (!line.trim()) {
        return;
      }
      output.push(line);
      options.onOutput?.(line);
    };

    const consume = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
      pending[stream] += chunk.toString('utf8');
      const parts = pending[stream].split(/\r?\n/);
      pending[stream] = parts.pop() ?? '';
      for (const part of parts) {
        emit(part);
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => consume('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => consume('stderr', chunk));

    const subscription = options.token?.onCancellationRequested(() => {
      cancelled = true;
      child.kill();
    });

    const finish = (): void => {
      subscription?.dispose();
    };

    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      finish();
      reject(error);
    });

    child.on('close', (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      finish();
      emit(pending.stdout);
      emit(pending.stderr);
      resolve({ code, signal, cancelled, output });
    });
  });
}
