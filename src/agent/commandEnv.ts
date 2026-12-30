import path from 'node:path';

export interface CommandEnvironmentContext {
  cwd: string;
  feature: { specDir: string; branch: string };
}

const SECRET_ENV_VARIABLE = /TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|CREDENTIAL|PRIVATE_KEY|ACCESS_KEY/i;

/**
 * Environment for model-requested shell commands: strip secret-bearing
 * variables and give spec-kit scripts the current feature context so they do
 * not need a machine-local `.specify/feature.json` in the worktree.
 */
export function commandEnvironment(base: NodeJS.ProcessEnv, context: CommandEnvironmentContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(env)) {
    if (SECRET_ENV_VARIABLE.test(key)) {
      delete env[key];
    }
  }
  env.SPECIFY_FEATURE_DIRECTORY = path.resolve(context.cwd, context.feature.specDir);
  env.SPECIFY_FEATURE = context.feature.branch;
  return env;
}
