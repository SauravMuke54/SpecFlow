import type * as vscode from 'vscode';
import type { FeatureRecord } from '../../types';
import type { Logger } from '../../util/logger';
import type { ApprovalService } from '../approvals';

export interface StageCompletion {
  summary: string;
  artifacts: string[];
}

export interface ToolContext {
  cwd: string;
  feature: FeatureRecord;
  token: vscode.CancellationToken;
  approvals: ApprovalService;
  logger: Logger;
  askUser: (question: string, options?: string[]) => Promise<string | undefined>;
  completion: { value?: StageCompletion };
  onFileChanged: (relativePath: string, beforeHash?: string, afterHash?: string) => Promise<void>;
}

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: object;
  execute(input: Record<string, unknown>, context: ToolContext): Promise<string>;
}

export function stringInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Tool input '${key}' must be a non-empty string`);
  }
  return value;
}

export function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function optionalBoolean(input: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = input[key];
  return typeof value === 'boolean' ? value : fallback;
}

export function optionalNumber(input: Record<string, unknown>, key: string, fallback: number): number {
  const value = input[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function stringArray(input: Record<string, unknown>, key: string): string[] {
  const value = input[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function truncate(value: string, max = 20_000): string {
  return value.length > max ? `${value.slice(0, max)}\n… [truncated ${value.length - max} characters]` : value;
}
