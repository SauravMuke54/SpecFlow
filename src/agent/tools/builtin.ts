import { exec } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { runGit } from '../../git/gitCli';
import { parseTasks } from '../../stages/parsers';
import { commandEnvironment } from '../commandEnv';
import { isSensitivePath, relativeTo, resolveInside } from '../sandbox';
import { assertSpecPathAllowed } from '../specPaths';
import {
  type AgentTool,
  optionalBoolean,
  optionalNumber,
  stringArray,
  stringInput,
  type ToolContext,
  truncate,
} from './types';

const execAsync = promisify(exec);

async function hashFile(file: string): Promise<string | undefined> {
  try {
    const content = await fs.readFile(file);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return undefined;
  }
}

async function writeFile(context: ToolContext, relative: string, content: string): Promise<void> {
  const absolute = await resolveInside(context.cwd, relative);
  if (isSensitivePath(absolute, context.cwd)) {
    throw new Error(`Writing to a protected path is not allowed: ${relative}`);
  }
  assertSpecPathAllowed(context.feature.specDir, await relativeTo(context.cwd, absolute));
  const beforeHash = await hashFile(absolute);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, content, 'utf8');
  await context.onFileChanged(
    await relativeTo(context.cwd, absolute),
    beforeHash,
    createHash('sha256').update(content).digest('hex'),
  );
}

async function walkFiles(cwd: string, limit: number): Promise<string[]> {
  const results: string[] = [];
  const excluded = new Set(['.git', 'node_modules', 'dist', 'out', '.vscode-test']);
  async function visit(directory: string): Promise<void> {
    if (results.length >= limit) {
      return;
    }
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (excluded.has(entry.name)) {
        continue;
      }
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(full);
      } else if (entry.isFile()) {
        results.push(path.relative(cwd, full));
        if (results.length >= limit) {
          return;
        }
      }
    }
  }
  await visit(cwd);
  return results;
}

const readFileTool: AgentTool = {
  name: 'read_file',
  description:
    'Read a text file inside the worktree. Use this to inspect spec-kit templates, specs, plan, tasks, and source files.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path relative to the worktree root' },
      startLine: { type: 'number', description: 'Optional first line (1-based)' },
      endLine: { type: 'number', description: 'Optional last line (1-based, inclusive)' },
    },
    required: ['path'],
  },
  async execute(input, context) {
    const relative = stringInput(input, 'path');
    const absolute = await resolveInside(context.cwd, relative);
    if (isSensitivePath(absolute, context.cwd)) {
      throw new Error(`Reading a protected path is not allowed: ${relative}`);
    }
    const content = await fs.readFile(absolute, 'utf8');
    const lines = content.split(/\r?\n/);
    const start = Math.max(1, optionalNumber(input, 'startLine', 1));
    const end = Math.min(lines.length, optionalNumber(input, 'endLine', lines.length));
    return truncate(
      lines
        .slice(start - 1, end)
        .map((line, index) => `${start + index}| ${line}`)
        .join('\n'),
    );
  },
};

const listFilesTool: AgentTool = {
  name: 'list_files',
  description: 'List files inside the worktree (excluding .git, node_modules and build output).',
  inputSchema: {
    type: 'object',
    properties: { limit: { type: 'number', description: 'Maximum files to return (default 200)' } },
  },
  async execute(input, context) {
    const files = await walkFiles(context.cwd, optionalNumber(input, 'limit', 200));
    return files.length ? files.join('\n') : '(no files found)';
  },
};

const searchTool: AgentTool = {
  name: 'search',
  description: 'Search text in worktree files (case-insensitive substring search) and return matching lines.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Text to find' },
      maxResults: { type: 'number', description: 'Maximum matches (default 40)' },
    },
    required: ['query'],
  },
  async execute(input, context) {
    const query = stringInput(input, 'query').toLowerCase();
    const max = optionalNumber(input, 'maxResults', 40);
    const files = await walkFiles(context.cwd, 500);
    const matches: string[] = [];
    for (const file of files) {
      let absolute: string;
      try {
        absolute = await resolveInside(context.cwd, file);
      } catch {
        continue;
      }
      if (isSensitivePath(absolute, context.cwd)) {
        continue;
      }
      let content: string;
      try {
        content = await fs.readFile(absolute, 'utf8');
      } catch {
        continue;
      }
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(query)) {
          matches.push(`${file}:${i + 1}: ${lines[i].trim()}`);
          if (matches.length >= max) {
            return truncate(matches.join('\n'));
          }
        }
      }
    }
    return matches.length ? truncate(matches.join('\n')) : `No matches for '${query}'`;
  },
};

const writeFileTool: AgentTool = {
  name: 'write_file',
  description:
    'Create or replace a text file inside the worktree. Use absolute-safe relative paths from the worktree root.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the worktree root' },
      content: { type: 'string', description: 'Full file content' },
    },
    required: ['path', 'content'],
  },
  async execute(input, context) {
    const relative = stringInput(input, 'path');
    const content = stringInput(input, 'content');
    await writeFile(context, relative, content);
    return `Wrote ${relative} (${content.length} characters)`;
  },
};

const applyPatchTool: AgentTool = {
  name: 'apply_patch',
  description:
    'Make targeted text replacements in an existing file. Provide replacements with find and replace strings.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the worktree root' },
      replacements: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            find: { type: 'string' },
            replace: { type: 'string' },
          },
          required: ['find', 'replace'],
        },
      },
    },
    required: ['path', 'replacements'],
  },
  async execute(input, context) {
    const relative = stringInput(input, 'path');
    const absolute = await resolveInside(context.cwd, relative);
    if (isSensitivePath(absolute, context.cwd)) {
      throw new Error(`Writing to a protected path is not allowed: ${relative}`);
    }
    let content = await fs.readFile(absolute, 'utf8');
    const replacements = input.replacements;
    if (!Array.isArray(replacements) || replacements.length === 0) {
      throw new Error('apply_patch requires at least one replacement');
    }
    let count = 0;
    for (const item of replacements) {
      if (typeof item !== 'object' || item === null) {
        continue;
      }
      const find = (item as Record<string, unknown>).find;
      const replace = (item as Record<string, unknown>).replace;
      if (typeof find !== 'string' || typeof replace !== 'string' || find.length === 0) {
        throw new Error('Each replacement needs non-empty find and string replace values');
      }
      const occurrences = content.split(find).length - 1;
      if (occurrences === 0) {
        throw new Error(`Text not found in ${relative}: ${find.slice(0, 80)}`);
      }
      if (occurrences > 1) {
        throw new Error(`Text occurs ${occurrences} times in ${relative}; make find more specific`);
      }
      content = content.replace(find, replace);
      count++;
    }
    await writeFile(context, relative, content);
    return `Applied ${count} replacement(s) to ${relative}`;
  },
};

const runCommandTool: AgentTool = {
  name: 'run_command',
  description:
    'Run a shell command in the worktree. Requires user approval unless allowlisted. Do not run git branch/checkout/worktree/reset/clean/push commands.',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Command to execute' },
      reason: { type: 'string', description: 'Why this command is needed' },
    },
    required: ['command'],
  },
  async execute(input, context) {
    const command = stringInput(input, 'command');
    // Defence in depth: SpecFlow owns branches, worktrees and history rewriting.
    // This is not a sandbox boundary — every command is still shown to the user
    // for approval unless it exactly matches the configured allowlist.
    const blocked =
      /\bgit\b[^;&|]*\b(checkout|switch|branch|worktree|reset|clean|push|rebase|merge|cherry-pick)\b/i.test(command);
    if (blocked) {
      throw new Error('SpecFlow owns git branches, worktrees and history; that git command is blocked');
    }
    const approved = await context.approvals.approveCommand(command, context.cwd, context.feature.id);
    if (!approved) {
      return 'Command rejected by the user. Do not retry the same command.';
    }
    const env = commandEnvironment(process.env, context);
    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd: context.cwd,
        env,
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return truncate(`EXIT 0\n${stdout}${stderr ? `\nSTDERR:\n${stderr}` : ''}`);
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string; message?: string };
      return truncate(`COMMAND FAILED\n${err.message ?? ''}\n${err.stdout ?? ''}\n${err.stderr ?? ''}`);
    }
  },
};

const gitStatusTool: AgentTool = {
  name: 'git_status',
  description: 'Show uncommitted changes in the worktree using git status --short.',
  inputSchema: { type: 'object', properties: {} },
  async execute(_input, context) {
    const result = await runGit(context.cwd, ['status', '--short']);
    return result.stdout.trim() || 'Working tree clean';
  },
};

const gitDiffTool: AgentTool = {
  name: 'git_diff',
  description: 'Show the current diff in the worktree. Use stat=true for a short summary.',
  inputSchema: {
    type: 'object',
    properties: { stat: { type: 'boolean', description: 'Return only a diff stat' } },
  },
  async execute(input, context) {
    const stat = optionalBoolean(input, 'stat', false);
    const result = await runGit(context.cwd, stat ? ['diff', '--stat'] : ['diff', '--no-ext-diff']);
    return truncate(result.stdout.trim() || result.stderr.trim() || 'No changes');
  },
};

const updateTasksTool: AgentTool = {
  name: 'update_tasks',
  description: 'Mark a T### task complete or incomplete in tasks.md after implementing it.',
  inputSchema: {
    type: 'object',
    properties: {
      taskId: { type: 'string', description: 'Task id, for example T003' },
      done: { type: 'boolean', description: 'True to check the task, false to uncheck it' },
    },
    required: ['taskId', 'done'],
  },
  async execute(input, context) {
    const taskId = stringInput(input, 'taskId');
    const done = optionalBoolean(input, 'done', true);
    const relative = path.join(context.feature.specDir, 'tasks.md');
    const absolute = await resolveInside(context.cwd, relative);
    const content = await fs.readFile(absolute, 'utf8');
    const id = taskId.replace(/^T/i, 'T');
    const pattern = new RegExp(`^(\\s*- \\[)[ xX](\\]\\s+${id}\\b)`, 'm');
    if (!pattern.test(content)) {
      throw new Error(`Task ${id} not found in ${relative}`);
    }
    const updated = content.replace(pattern, `$1${done ? 'x' : ' '}$2`);
    await writeFile(context, relative, updated);
    const parsed = parseTasks(updated);
    const completed = parsed.tasks.filter((task) => task.done).length;
    return `Updated ${id}. Progress: ${completed}/${parsed.tasks.length}`;
  },
};

const askUserTool: AgentTool = {
  name: 'ask_user',
  description: 'Ask the user a clarifying question and wait for their answer. Use this instead of asking in prose.',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', description: 'Question to ask' },
      options: { type: 'array', items: { type: 'string' }, description: 'Optional suggested answers' },
    },
    required: ['question'],
  },
  async execute(input, context) {
    const question = stringInput(input, 'question');
    const options = stringArray(input, 'options');
    const answer = await context.askUser(question, options);
    return answer
      ? `User answered: ${answer}`
      : 'User did not provide an answer; make a reasonable assumption and document it.';
  },
};

const stageCompleteTool: AgentTool = {
  name: 'stage_complete',
  description: 'Signal that the stage is complete. Call this only after writing all required artifacts.',
  inputSchema: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'Short summary of what was produced' },
      artifacts: { type: 'array', items: { type: 'string' }, description: 'Files written by this stage' },
    },
    required: ['summary'],
  },
  async execute(input, context) {
    context.completion.value = {
      summary: typeof input.summary === 'string' ? input.summary : 'Stage complete',
      artifacts: stringArray(input, 'artifacts'),
    };
    return 'Stage marked complete';
  },
};

export const BUILTIN_TOOLS: AgentTool[] = [
  readFileTool,
  listFilesTool,
  searchTool,
  writeFileTool,
  applyPatchTool,
  runCommandTool,
  gitStatusTool,
  gitDiffTool,
  updateTasksTool,
  askUserTool,
  stageCompleteTool,
];

export async function askUserViaQuickPick(question: string, options: string[]): Promise<string | undefined> {
  if (options.length > 0) {
    const choice = await vscode.window.showQuickPick([...options, 'Custom answer…'], {
      placeHolder: question,
      ignoreFocusOut: true,
    });
    if (!choice) {
      return undefined;
    }
    if (choice !== 'Custom answer…') {
      return choice;
    }
  }
  return vscode.window.showInputBox({ prompt: question, ignoreFocusOut: true });
}
