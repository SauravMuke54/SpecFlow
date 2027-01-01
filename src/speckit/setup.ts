import type * as vscode from 'vscode';
import { toErrorMessage } from '../util/errors';
import {
  detectCli,
  INIT_ARGS,
  resolveSpecify,
  resolveUv,
  runStreamed,
  type StreamedResult,
  UV_INSTALL_ARGS,
  UV_INSTALL_HINT,
  UV_RUN_PREFIX,
  uvInstallCommand,
} from './cli';

export class SpecKitSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpecKitSetupError';
  }
}

export interface InstallUvOptions {
  projectRoot: string;
  token: vscode.CancellationToken;
  onOutput: (line: string) => void;
}

export type UvInstaller = (options: InstallUvOptions) => Promise<StreamedResult>;

/** Runs the official uv installer for the current platform. */
export function installUv(options: InstallUvOptions): Promise<StreamedResult> {
  const invocation = uvInstallCommand();
  return runStreamed(invocation.command, invocation.args, {
    cwd: options.projectRoot,
    token: options.token,
    onOutput: options.onOutput,
  });
}

export interface SpecKitInitOptions {
  projectRoot: string;
  /** Skip CLI installation and only run `specify init` (Re-run init). */
  cliAvailable: boolean;
  channel: vscode.OutputChannel;
  token: vscode.CancellationToken;
  progress?: vscode.Progress<{ message?: string; increment?: number }>;
  /** Overrides the uv installer, mainly for tests. */
  installUv?: UvInstaller;
}

function tailHint(output: string[]): string {
  const tail = output
    .filter((line) => line.trim())
    .slice(-3)
    .join(' | ');
  return tail ? ` Last output: ${tail}` : '';
}

/**
 * Installs uv and the Spec Kit CLI when missing, then initializes the project
 * non-interactively with the Copilot integration.
 */
export async function runSpecKitInit(options: SpecKitInitOptions): Promise<void> {
  const { projectRoot, channel, token, progress } = options;
  channel.appendLine(`[specflow] Project: ${projectRoot}`);

  if (!options.cliAvailable) {
    let detected = await detectCli();
    if (!detected.cliAvailable) {
      if (!detected.uvAvailable) {
        const invocation = uvInstallCommand();
        progress?.report({ message: 'Installing uv…', increment: 5 });
        channel.appendLine(`[specflow] uv was not found. Installing uv with: ${invocation.display}`);
        const runInstaller = options.installUv ?? installUv;
        let uvInstall: StreamedResult;
        try {
          uvInstall = await runInstaller({
            projectRoot,
            token,
            onOutput: (line) => channel.appendLine(line),
          });
        } catch (error) {
          throw new SpecKitSetupError(
            `Could not start the uv installer: ${toErrorMessage(error)}. Install uv manually from https://docs.astral.sh/uv/, then retry.`,
          );
        }
        if (uvInstall.cancelled) {
          throw new SpecKitSetupError(
            'uv installation was cancelled. Install uv (https://docs.astral.sh/uv/) and retry Initialize Spec Kit.',
          );
        }
        if (uvInstall.code !== 0) {
          throw new SpecKitSetupError(
            `Installing uv failed (exit code ${uvInstall.code ?? 'unknown'}). See the "SpecFlow Init" output channel for details.${tailHint(uvInstall.output)}`,
          );
        }
        detected = await detectCli();
        if (!detected.uvAvailable) {
          throw new SpecKitSetupError(
            'uv installation finished, but uv could not be found. Open a new terminal or add uv to PATH, then retry Initialize Spec Kit.',
          );
        }
        channel.appendLine(`[specflow] uv installed (${detected.uvVersion ?? 'available'}).`);
      }
      const uvCommand = detected.uvPath ?? 'uv';
      progress?.report({ message: 'Installing the Spec Kit CLI with uv…', increment: 10 });
      channel.appendLine(`[specflow] $ ${uvCommand} ${UV_INSTALL_ARGS.join(' ')}`);
      let install: StreamedResult;
      try {
        install = await runStreamed(uvCommand, UV_INSTALL_ARGS, {
          cwd: projectRoot,
          token,
          onOutput: (line) => channel.appendLine(line),
        });
      } catch (error) {
        throw new SpecKitSetupError(
          `Could not run uv to install the Spec Kit CLI: ${toErrorMessage(error)}. See the "SpecFlow Init" output channel for details.`,
        );
      }
      if (install.cancelled) {
        throw new SpecKitSetupError('Spec Kit CLI installation was cancelled.');
      }
      if (install.code !== 0) {
        throw new SpecKitSetupError(
          `Installing the Spec Kit CLI failed (exit code ${install.code ?? 'unknown'}). See the "SpecFlow Init" output channel for details.${tailHint(install.output)}`,
        );
      }
      channel.appendLine('[specflow] Spec Kit CLI installed.');
    }
  }

  progress?.report({ message: 'Initializing Spec Kit in the project…', increment: 35 });
  const cli = await resolveSpecify();
  let command: string;
  let args: string[];
  if (cli) {
    command = cli.path;
    args = INIT_ARGS;
    channel.appendLine(`[specflow] Using Spec Kit CLI: ${cli.path} (${cli.version})`);
  } else {
    const uv = await resolveUv();
    if (!uv) {
      throw new SpecKitSetupError(
        `The Spec Kit CLI is still not available and uv was not found. Install uv (https://docs.astral.sh/uv/) and retry, or install the CLI manually with: ${UV_INSTALL_HINT}`,
      );
    }
    command = uv.path;
    args = [...UV_RUN_PREFIX, ...INIT_ARGS];
    channel.appendLine(`[specflow] specify executable not found; running it through "${uv.path} tool run".`);
  }

  channel.appendLine(`[specflow] $ ${command} ${args.join(' ')}`);
  let init: StreamedResult;
  try {
    init = await runStreamed(command, args, {
      cwd: projectRoot,
      token,
      onOutput: (line) => channel.appendLine(line),
    });
  } catch (error) {
    throw new SpecKitSetupError(
      `Could not run Spec Kit initialization: ${toErrorMessage(error)}. See the "SpecFlow Init" output channel for details.`,
    );
  }
  if (init.cancelled) {
    throw new SpecKitSetupError('Spec Kit initialization was cancelled.');
  }
  if (init.code !== 0) {
    throw new SpecKitSetupError(
      `Spec Kit initialization failed (exit code ${init.code ?? 'unknown'}). See the "SpecFlow Init" output channel for details.${tailHint(init.output)}`,
    );
  }
  progress?.report({ message: 'Spec Kit initialized.', increment: 60 });
  channel.appendLine('[specflow] Spec Kit initialization finished successfully.');
}
