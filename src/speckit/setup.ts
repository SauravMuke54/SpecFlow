import type * as vscode from 'vscode';
import {
  detectCli,
  INIT_ARGS,
  resolveSpecify,
  runStreamed,
  UV_INSTALL_ARGS,
  UV_INSTALL_HINT,
  UV_RUN_PREFIX,
} from './cli';

export class SpecKitSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpecKitSetupError';
  }
}

export interface SpecKitInitOptions {
  projectRoot: string;
  /** Skip installation and only run `specify init` (Re-run init). */
  cliAvailable: boolean;
  channel: vscode.OutputChannel;
  token: vscode.CancellationToken;
  progress?: vscode.Progress<{ message?: string; increment?: number }>;
}

function tailHint(output: string[]): string {
  const tail = output
    .filter((line) => line.trim())
    .slice(-3)
    .join(' | ');
  return tail ? ` Last output: ${tail}` : '';
}

/**
 * Installs the Spec Kit CLI with uv when needed, then initializes the project
 * non-interactively with the Copilot integration.
 */
export async function runSpecKitInit(options: SpecKitInitOptions): Promise<void> {
  const { projectRoot, channel, token, progress } = options;
  channel.appendLine(`[specflow] Project: ${projectRoot}`);

  if (!options.cliAvailable) {
    const detected = await detectCli();
    if (!detected.cliAvailable) {
      if (!detected.uvAvailable) {
        throw new SpecKitSetupError(
          `The Spec Kit CLI is not installed and uv was not found. Install uv (https://docs.astral.sh/uv/), then run: ${UV_INSTALL_HINT}`,
        );
      }
      progress?.report({ message: 'Installing the Spec Kit CLI with uv…', increment: 5 });
      channel.appendLine(`[specflow] $ uv ${UV_INSTALL_ARGS.join(' ')}`);
      const install = await runStreamed('uv', UV_INSTALL_ARGS, {
        cwd: projectRoot,
        token,
        onOutput: (line) => channel.appendLine(line),
      });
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
    command = 'uv';
    args = [...UV_RUN_PREFIX, ...INIT_ARGS];
    channel.appendLine('[specflow] specify executable not found; running it through "uv tool run".');
  }

  channel.appendLine(`[specflow] $ ${command} ${args.join(' ')}`);
  const init = await runStreamed(command, args, {
    cwd: projectRoot,
    token,
    onOutput: (line) => channel.appendLine(line),
  });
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
