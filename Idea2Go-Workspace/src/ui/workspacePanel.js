/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const vscode = require('vscode');
const { getHtml } = require('./webviewHtml');

/** Editor tab "SDD Workspace": stage strip · Board/Graph toggle · trace graph (option 3a). Singleton. */
class WorkspacePanel {
  static show(extensionUri, store, ctl) {
    if (WorkspacePanel.current) { WorkspacePanel.current.panel.reveal(); return WorkspacePanel.current; }
    const panel = vscode.window.createWebviewPanel('sdd.workspace', 'SDD Workspace', vscode.ViewColumn.One, {
      enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    });
    panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'sdd.svg');
    panel.webview.html = getHtml(panel.webview, extensionUri, { script: 'workspace.js', style: 'workspace.css', title: 'SDD Workspace' });
    const inst = new WorkspacePanel(panel, store, ctl);
    WorkspacePanel.current = inst;
    return inst;
  }
  constructor(panel, store, ctl) {
    this.panel = panel; this.store = store; this.ctl = ctl;
    const sub = store.onChange((s) => this.post(s));
    panel.webview.onDidReceiveMessage((m) => (m.type === 'ready' ? this.post(store.get()) : ctl.handle(m, 'workspace')));
    panel.onDidDispose(() => { sub.dispose(); WorkspacePanel.current = null; });
  }
  post(state) { this.panel.webview.postMessage({ type: 'state', state: this.ctl.serialize(state) }); }
}

module.exports = { WorkspacePanel };
