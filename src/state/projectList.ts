import path from 'node:path';

export const MAX_RECENT_PROJECTS = 10;

/** Adds a project to the front of the recent list, dropping duplicates and old entries. */
export function addRecentProject(
  recent: readonly string[],
  projectRoot: string,
  max = MAX_RECENT_PROJECTS,
): string[] {
  const normalized = path.resolve(projectRoot);
  const rest = recent
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => path.resolve(item))
    .filter((item) => item !== normalized);
  return [normalized, ...rest].slice(0, Math.max(1, max));
}
