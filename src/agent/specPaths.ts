import path from 'node:path';

function toPosix(value: string): string {
  return value.replace(/\\/g, '/');
}

/**
 * SpecFlow creates the feature directory before a requirement's stages run and
 * passes it to spec-kit as SPECIFY_FEATURE_DIRECTORY. Model tools must only
 * write spec artifacts inside that directory; otherwise a model can invent a
 * different numbering scheme (for example a timestamp prefix) and the stage
 * gate will not find the expected artifacts.
 */
export function assertSpecPathAllowed(specDir: string, relativeToWorktree: string): void {
  const relative = path.posix.normalize(toPosix(relativeToWorktree));
  if (relative !== 'specs' && !relative.startsWith('specs/')) {
    return;
  }
  const canonical = path.posix.normalize(toPosix(specDir)).replace(/\/+$/, '');
  if (relative === canonical || relative.startsWith(`${canonical}/`)) {
    return;
  }
  throw new Error(
    `Spec artifacts must stay inside the current feature directory '${canonical}'. Do not write to '${relative}'; use '${canonical}' as SPECIFY_FEATURE_DIRECTORY.`,
  );
}
