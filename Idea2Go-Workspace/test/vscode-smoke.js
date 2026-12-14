/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const assert = require('node:assert/strict');
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');

exports.run = async () => {
  const extension = vscode.extensions.getExtension('AlexeySedoykin.idea2go-workspace');
  assert.ok(extension, 'extension discovered');
  const api = await extension.activate();
  assert.equal(api.store.get().model.currentStage, 'tasks');
  assert.deepEqual(api.store.get().model.errors, []);
  assert.equal(Object.keys(api.store.get().model.entities).length, 3);
  const commands = await vscode.commands.getCommands(true);
  for (const name of ['openWorkspace', 'approve', 'reject', 'reopen', 'connect', 'stop', 'validate', 'openChat', 'askAgent', 'retryTrustSetup']) assert.ok(commands.includes('sdd.' + name));
  await vscode.commands.executeCommand('sdd.openWorkspace');
  await vscode.commands.executeCommand('sdd.sidebar.focus');
  assert.ok(extension.packageJSON.contributes.viewsContainers.panel.some(c => c.id === 'sdd-chatPanel'));
  assert.equal(extension.packageJSON.contributes.views['sdd-chatPanel'][0].id, 'sdd.chat');
  assert.ok(commands.includes('workbench.view.extension.sdd-chatPanel'), 'VS Code registered the Panel container');
  await vscode.commands.executeCommand('sdd.openChat');
  await api.controller.handle({ type: 'draft', text: 'Saved panel draft' });
  api.store.set({ threadId: 'smoke-session', busy: true });
  await vscode.commands.executeCommand('workbench.action.closePanel');
  await vscode.commands.executeCommand('sdd.askAgent');
  assert.equal(api.store.get().draft, 'Saved panel draft');
  assert.equal(api.store.get().threadId, 'smoke-session');
  assert.equal(api.store.get().busy, true);
  api.store.set({ busy: false, threadId: null });
  await vscode.commands.executeCommand('sdd.showTrace', 'REQ-001');
  assert.equal(api.store.get().selection, 'REQ-001');
  await api.controller.openEntity('REQ-001');
  assert.ok(vscode.window.visibleTextEditors.some(editor => editor.document.fileName.endsWith('REQUIREMENTS.md')));
  await vscode.commands.executeCommand('sdd.validate');
  assert.match(api.store.get().chat.at(-1).text, /validation passed/);
  await assert.rejects(api.controller.openFile('../private'), /Only SDD artifacts/);
  const taskPath = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, 'docs/TASKS.md');
  const original = await fs.readFile(taskPath, 'utf8');
  await fs.writeFile(taskPath, original.replace('TASK-001', 'TASK-002'));
  const deadline = Date.now() + 5000;
  while (!api.store.get().model.entities['TASK-002'] && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(api.store.get().model.entities['TASK-002'], 'file watcher refreshed the graph');
  await fs.writeFile(taskPath, original);
  await vscode.commands.executeCommand('sdd.refresh');
  const resource = vscode.workspace.workspaceFolders[0].uri;
  await vscode.workspace.getConfiguration('sdd', resource).update('codexPath', '/missing/codex', vscode.ConfigurationTarget.Workspace);
  await new Promise(resolve => setTimeout(resolve, 100));
  await vscode.commands.executeCommand('sdd.connect');
  assert.match(api.store.get().error, /codexPath/);
  assert.equal(api.store.get().busy, false);
  assert.equal(api.store.get().trust.status, 'error');
  await vscode.commands.executeCommand('sdd.retryTrustSetup');
  assert.match(api.store.get().trust.message, /codexPath/);
  await vscode.workspace.getConfiguration('sdd', resource).update('codexPath', undefined, vscode.ConfigurationTarget.Workspace);
  console.log('IDEA2GO_VSCODE_SMOKE_PASSED: activation, commands, chat Panel, hide/reveal, draft, sidebar, navigation, validation, watcher, failed server startup.');
};
