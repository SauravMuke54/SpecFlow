import * as vscode from 'vscode';
import type { RunEvent } from '../types';
import { toErrorMessage } from '../util/errors';
import type { Logger } from '../util/logger';
import type { AgentTool, ToolContext } from './tools/types';

export interface LoopOptions {
  model: vscode.LanguageModelChat;
  messages: vscode.LanguageModelChatMessage[];
  tools: AgentTool[];
  context: ToolContext;
  token: vscode.CancellationToken;
  budget: { iterations: number; tokens: number };
  onEvent: (event: RunEvent) => void | Promise<void>;
  logger: Logger;
}

export interface LoopResult {
  completed: boolean;
  summary?: string;
  artifacts: string[];
  iterations: number;
  responseText: string;
  cancelled: boolean;
}

function estimateTokens(messages: vscode.LanguageModelChatMessage[]): number {
  let characters = 0;
  for (const message of messages) {
    for (const part of message.content) {
      const value = (part as { value?: string }).value;
      if (typeof value === 'string') {
        characters += value.length;
      }
    }
  }
  return Math.ceil(characters / 4);
}

export async function runAgentLoop(options: LoopOptions): Promise<LoopResult> {
  const { model, tools, context, token, budget, onEvent, logger } = options;
  const messages = [...options.messages];
  const definitions: vscode.LanguageModelChatTool[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  let responseText = '';
  let iterations = 0;
  let cancelled = false;

  for (; iterations < budget.iterations; iterations++) {
    if (token.isCancellationRequested) {
      cancelled = true;
      break;
    }
    if (estimateTokens(messages) > budget.tokens) {
      logger.warn(`Stopping stage: token budget of ${budget.tokens} reached`);
      break;
    }

    const response = await model.sendRequest(
      messages,
      {
        justification: 'SpecFlow uses Copilot to generate and refine spec-kit artifacts in this worktree.',
        tools: definitions,
        toolMode: vscode.LanguageModelChatToolMode.Auto,
      },
      token,
    );

    const assistantParts: Array<vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart> = [];
    const toolCalls: vscode.LanguageModelToolCallPart[] = [];

    for await (const part of response.stream) {
      if (token.isCancellationRequested) {
        cancelled = true;
        break;
      }
      if (part instanceof vscode.LanguageModelTextPart) {
        responseText += part.value;
        assistantParts.push(part);
        await onEvent({ ts: new Date().toISOString(), type: 'text', text: part.value });
      } else if (part instanceof vscode.LanguageModelToolCallPart) {
        assistantParts.push(part);
        toolCalls.push(part);
      }
    }

    messages.push(vscode.LanguageModelChatMessage.Assistant(assistantParts));

    if (toolCalls.length === 0) {
      break;
    }

    const results: vscode.LanguageModelToolResultPart[] = [];
    for (const call of toolCalls) {
      if (token.isCancellationRequested) {
        cancelled = true;
        break;
      }
      const tool = byName.get(call.name);
      await onEvent({
        ts: new Date().toISOString(),
        type: 'tool_call',
        name: call.name,
        input: call.input,
        approved: true,
      });
      let output: string;
      let ok = true;
      try {
        output = tool
          ? await tool.execute(call.input as Record<string, unknown>, context)
          : `Unknown tool '${call.name}'. Available tools: ${tools.map((item) => item.name).join(', ')}`;
        ok = !/not allowed|rejected by the user|failed|error/i.test(output);
      } catch (error) {
        ok = false;
        output = `Tool error: ${toErrorMessage(error)}`;
      }
      await onEvent({
        ts: new Date().toISOString(),
        type: 'tool_result',
        name: call.name,
        ok,
        summary: output.slice(0, 2000),
      });
      results.push(new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart(output)]));
    }

    if (results.length > 0) {
      messages.push(vscode.LanguageModelChatMessage.User(results));
    }
    if (context.completion.value || cancelled) {
      break;
    }
  }

  return {
    completed: Boolean(context.completion.value),
    summary: context.completion.value?.summary,
    artifacts: context.completion.value?.artifacts ?? [],
    iterations,
    responseText,
    cancelled,
  };
}
