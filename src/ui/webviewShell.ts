import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

export type WebviewEntry = 'dashboard' | 'feature';

export interface ShellOptions {
  featureId?: string;
}

export function webviewRoots(extensionUri: vscode.Uri): vscode.Uri[] {
  return [vscode.Uri.joinPath(extensionUri, 'dist', 'webview')];
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderWebviewShell(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  entry: WebviewEntry,
  options: ShellOptions = {},
): string {
  const mediaRoot = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, `${entry}.js`));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'specflow.css'));
  const nonce = randomBytes(16).toString('base64');
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}' ${webview.cspSource}`,
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const featureAttribute = options.featureId ? ` data-feature-id="${escapeAttribute(options.featureId)}"` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri}">
  <title>SpecFlow</title>
</head>
<body class="view-${entry}">
  <div id="root" data-view="${entry}"${featureAttribute}></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
