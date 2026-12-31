import * as vscode from 'vscode';

export class Logger {
  private readonly channel: vscode.OutputChannel;

  constructor(name = 'SpecFlow') {
    this.channel = vscode.window.createOutputChannel(name);
  }

  info(message: string): void {
    this.channel.appendLine(`[${new Date().toISOString()}] ${message}`);
  }

  warn(message: string): void {
    this.channel.appendLine(`[${new Date().toISOString()}] WARN ${message}`);
  }

  error(message: string, error?: unknown): void {
    const detail =
      error instanceof Error ? `${error.message}${error.stack ? `\n${error.stack}` : ''}` : error ? String(error) : '';
    this.channel.appendLine(`[${new Date().toISOString()}] ERROR ${message}${detail ? `\n${detail}` : ''}`);
  }

  show(): void {
    this.channel.show(true);
  }

  dispose(): void {
    this.channel.dispose();
  }
}
