/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const vscode = require('vscode');
const { getHtml } = require('./webviewHtml');

/** Shared provider for the sidebar and Panel, backed by one store and agent. */
class WebviewProvider {
  constructor(extensionUri, store, ctl, kind = 'sidebar') { this.kind = kind; this.extensionUri = extensionUri; this.store = store; this.ctl = ctl; }
  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')] };
    view.webview.html = getHtml(view.webview, this.extensionUri, { script: `${this.kind}.js`, style: `${this.kind}.css`, title: this.kind === 'chat' ? 'Idea2Go Chat' : 'SDD' });
    const sub = this.store.onChange((s) => this.post(s));
    view.webview.onDidReceiveMessage(m => {
      if (m.type === 'ready') { this.ready = true; this.post(this.store.get()); if (this.focusPending) this.focusInput(); }
      else this.ctl.handle(m);
    });
    view.onDidDispose(() => { sub.dispose(); this.view = null; this.ready = false; });
  }
  focusInput() {
    this.focusPending = true;
    if (this.view && this.ready) { this.view.webview.postMessage({ type: 'focusInput' }); this.focusPending = false; }
  }
  post(state) { if (this.view) this.view.webview.postMessage({ type: 'state', state: this.ctl.serialize(state) }); }
}

module.exports = { WebviewProvider };
