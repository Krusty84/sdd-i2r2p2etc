/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const vscode = require('vscode');

const nonce = () => require('node:crypto').randomBytes(18).toString('base64');

/** Shared HTML shell: CSP with nonce, theme-aware CSS vars come from VS Code automatically. */
function getHtml(webview, extensionUri, { script, style, title }) {
  const n = nonce();
  const uri = (p) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', p));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${n}'; img-src ${webview.cspSource} data:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('common.css')}"><link rel="stylesheet" href="${uri(style)}"><title>${title}</title></head>
<body><div id="app"></div><script nonce="${n}" src="${uri(script)}"></script></body></html>`;
}

module.exports = { getHtml };
