import path from 'node:path';
import type * as vscode from 'vscode';
import { addRecentProject } from './projectList';

const ACTIVE_PROJECT_KEY = 'specflow.activeProject';
const RECENT_PROJECTS_KEY = 'specflow.recentProjects';

/**
 * Persists the project SpecFlow is currently tracking and a short recent list.
 * Projects are tracked by path so they do not have to be open as workspace folders.
 */
export class ProjectStore {
  constructor(private readonly state: vscode.Memento) {}

  getActive(): string | undefined {
    const value = this.state.get<unknown>(ACTIVE_PROJECT_KEY);
    return typeof value === 'string' && value.trim().length > 0 ? path.resolve(value) : undefined;
  }

  getRecent(): string[] {
    const value = this.state.get<unknown>(RECENT_PROJECTS_KEY);
    if (!Array.isArray(value)) {
      return [];
    }
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }

  async setActive(projectRoot: string): Promise<void> {
    const normalized = path.resolve(projectRoot);
    const recent = addRecentProject(this.getRecent(), normalized);
    await this.state.update(ACTIVE_PROJECT_KEY, normalized);
    await this.state.update(RECENT_PROJECTS_KEY, recent);
  }
}
