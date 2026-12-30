import { build, context } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

const watch = process.argv.includes('--watch');
const webviewOut = 'dist/webview';

async function copyWebviewAssets() {
  await mkdir(webviewOut, { recursive: true });
  await copyFile('src/webview/specflow.css', `${webviewOut}/specflow.css`);
}

const copyPlugin = {
  name: 'copy-webview-assets',
  setup(build) {
    build.onEnd(async (result) => {
      if (result.errors.length === 0) {
        await copyWebviewAssets();
      }
    });
  },
};

const extensionOptions = {
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
  sourcemap: true,
  logLevel: 'info',
  plugins: [copyPlugin],
};

const webviewOptions = {
  entryPoints: {
    dashboard: 'src/webview/dashboard.ts',
    feature: 'src/webview/feature.ts',
  },
  outdir: webviewOut,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  sourcemap: true,
  logLevel: 'info',
  plugins: [copyPlugin],
};

if (watch) {
  const [extensionCtx, webviewCtx] = await Promise.all([context(extensionOptions), context(webviewOptions)]);
  await Promise.all([extensionCtx.watch(), webviewCtx.watch()]);
  console.log('SpecFlow: watching for changes');
} else {
  await Promise.all([build(extensionOptions), build(webviewOptions)]);
}
