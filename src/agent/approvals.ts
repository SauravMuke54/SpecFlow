import * as vscode from 'vscode';
import type { Logger } from '../util/logger';

export type ApprovalPolicy = 'always' | 'allowlist' | 'never';

export class ApprovalService {
  private readonly alwaysAllowed = new Set<string>();

  constructor(
    private readonly policy: ApprovalPolicy,
    private readonly allowlist: string[],
    private readonly logger: Logger,
  ) {}

  async approveCommand(command: string, cwd: string, featureId: string): Promise<boolean> {
    const normalized = command.trim();
    const key = `${featureId}:${normalized}`;
    if (this.alwaysAllowed.has(key)) {
      return true;
    }
    if (this.policy === 'never') {
      this.logger.warn(`Running command without approval (policy=never): ${normalized}`);
      return true;
    }
    if (this.policy === 'allowlist' && this.allowlist.some((item) => item.trim() === normalized)) {
      return true;
    }

    const choice = await vscode.window.showWarningMessage(
      `SpecFlow wants to run a command in ${cwd}:\n\n${normalized}`,
      { modal: true },
      'Run',
      'Always allow for this feature',
    );
    if (choice === 'Always allow for this feature') {
      this.alwaysAllowed.add(key);
      return true;
    }
    return choice === 'Run';
  }
}
