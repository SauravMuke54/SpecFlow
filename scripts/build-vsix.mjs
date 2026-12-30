#!/usr/bin/env node
/**
 * Builds a VSIX package for SpecFlow.
 *
 * Usage:
 *   node scripts/build-vsix.mjs [--out <file-or-directory>]
 *
 * `vsce package` runs the `vscode:prepublish` script, which bundles both the
 * extension host code and the webview assets before packaging.
 */
import { spawn } from 'node:child_process';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

function parseOut(argv) {
  const index = argv.indexOf('--out');
  if (index >= 0 && argv[index + 1]) {
    return argv[index + 1];
  }
  const inline = argv.find((arg) => arg.startsWith('--out='));
  return inline ? inline.slice('--out='.length) : undefined;
}

function npmCommand() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
      }
    });
  });
}

let vsceEntry;
try {
  vsceEntry = require.resolve('@vscode/vsce/vsce');
} catch {
  console.error('SpecFlow: @vscode/vsce is not installed. Run `npm install` first.');
  process.exit(1);
}

const requested = parseOut(process.argv.slice(2));
const defaultName = `${pkg.name}-${pkg.version}.vsix`;
let outPath;
if (!requested) {
  outPath = path.join(root, 'dist', defaultName);
} else {
  const resolved = path.resolve(root, requested);
  const info = await stat(resolved).catch(() => undefined);
  outPath = info?.isDirectory() ? path.join(resolved, defaultName) : resolved;
  if (!outPath.toLowerCase().endsWith('.vsix')) {
    outPath = `${outPath}.vsix`;
  }
}
await mkdir(path.dirname(outPath), { recursive: true });

// With a `repository` field, vsce rewrites relative README links/images to the
// published repository URL. Before the repository exists, keep the relative
// links as-is (the docs and screenshots are included in the VSIX so VS Code can
// still render them) instead of failing the package step.
const hasRepository = Boolean(pkg.repository);
const repositoryArgs = hasRepository ? [] : ['--allow-missing-repository', '--no-rewrite-relative-links'];

console.log(`SpecFlow: packaging ${pkg.name}@${pkg.version} → ${outPath}`);
try {
  await run(process.execPath, [
    vsceEntry,
    'package',
    ...repositoryArgs,
    '--out',
    outPath,
  ]);
} catch (error) {
  console.error(`SpecFlow: VSIX build failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

console.log(`SpecFlow: VSIX written to ${outPath}`);
console.log(`VSIX_OUTPUT=${outPath}`);
