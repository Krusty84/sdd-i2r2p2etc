/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const vscode = require('vscode');

class StatusBar {
  constructor(store) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.item.command = 'sdd.openWorkspace';
    this.sub = store.onChange((s) => this.render(s));
    this.render(store.get());
    this.item.show();
  }
  render({ model, busy }) {
    if (!model) { this.item.text = '$(type-hierarchy) SDD: no .agents/STATUS.json'; this.item.tooltip = 'SDD workspace not initialised'; return; }
    const st = model.stages.find((s) => s.id === model.currentStage);
    const gaps = model.gaps.filter((g) => g.kind !== 'retired-ref').length;
    const problems = gaps + model.errors.length;
    this.item.text = `${busy ? '$(sync~spin)' : '$(type-hierarchy)'} SDD: ${st.id} · ${st.state} · rev ${model.revision}${problems ? `  $(warning) ${problems}` : ''}`;
    this.item.tooltip = new vscode.MarkdownString([
      ...model.stages.map((s) => `${s.state === 'approved' ? '$(check)' : s.state === 'draft' ? '$(edit)' : '$(lock)'} **${s.id}** · ${s.state} · ${s.ids.length} ${s.prefix}`),
      problems ? `\n$(warning) ${gaps} trace gap(s), ${model.errors.length} schema error(s)` : '\n$(pass) trace complete, schemas valid',
    ].join('\n\n'), true);
    this.item.backgroundColor = problems ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  }
  dispose() { this.sub.dispose(); this.item.dispose(); }
}

module.exports = { StatusBar };
