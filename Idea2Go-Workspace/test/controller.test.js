/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
const vscode = { workspace: { isTrusted: true }, window: { showQuickPick: async values => values[0] } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { Store, createController } = require('../src/extension');
Module._load = load;
const { loadModel } = require('../src/core/model');
const { chatDisplayText } = require('../src/core/actions');
const { project } = require('./helpers');

async function setup(t, stage = 'tasks') {
  const root = await project(t, 'en', stage);
  const store = new Store();
  store.set({ model: await loadModel({ root }), trusted: true, selection: 'REQ-001' });
  const calls = [], focused = [];
  const agent = { async send(text) { calls.push(text); return { status: 'completed' }; } };
  const ctl = createController({ store, getAgent: () => agent, reload: async () => {}, focusChat: async () => { focused.push(calls.length); }, output: { appendLine() {} } });
  return { store, ctl, calls, agent, focused };
}

test('selected graph context is added only to ordinary prompts', async t => {
  const { ctl, calls } = await setup(t);
  await ctl.ask('Explain this requirement');
  await ctl.ask('$idea2go-approve');
  await ctl.stageAction('approve');
  await ctl.stageAction('reopen');
  assert.ok(calls[0].startsWith('$idea2go-tasks\n'));
  assert.ok(calls[0].includes('Selected SDD entity: REQ-001'));
  assert.ok(calls[0].endsWith('Explain this requirement'));
  assert.deepEqual(calls.slice(1), ['$idea2go-approve', '$idea2go-approve', '$idea2go-reject idea']);
});

test('first IDEA message and subsequent answers invoke the stage with the complete user input', async t => {
  const { ctl, store, calls } = await setup(t, 'idea');
  store.set({ selection: null });
  const messages = ['Нужно сделать приложение на базе LangChain', 'Для сотрудников поддержки.\nИскать ответы в документах.'];
  for (const text of messages) await ctl.handle({ type: 'ask', text });
  assert.equal(calls.length, messages.length);
  for (const [i, prompt] of calls.entries()) {
    assert.ok(prompt.startsWith('$idea2go-idea\n'));
    assert.ok(prompt.includes('docs/IDEA.md'));
    assert.ok(prompt.endsWith(messages[i]));
    assert.equal(chatDisplayText(prompt), messages[i], 'restored history hides routing instructions');
  }
  assert.deepEqual(store.get().chat.map(m => m.text), messages, 'chat displays user input without the routing instructions');
  store.set({ chat: [], threadId: 'resumed-session' });
  await ctl.handle({ type: 'ask', text: 'Сначала только поиск' });
  assert.ok(calls.at(-1).startsWith('$idea2go-idea\n'), 'routing also works in a restored conversation');
});

test('ordinary messages use the refreshed stage after a workflow transition', async t => {
  const { store, agent, calls } = await setup(t, 'idea');
  const root = await project(t, 'en', 'requirements');
  const model = await loadModel({ root });
  const ctl = createController({ store, getAgent: () => agent, reload: async () => store.set({ model }), output: { appendLine() {} } });
  await ctl.ask('Добавь поиск по документам');
  assert.ok(calls[0].startsWith('$idea2go-requirements\n'));
  assert.ok(calls[0].includes('docs/REQUIREMENTS.md'));
  assert.equal(calls[0].includes('$idea2go-idea'), false);
});

test('explicit skills and slash decisions bypass chat routing unchanged', async t => {
  const { ctl, calls } = await setup(t, 'idea');
  const explicit = ['$idea2go-idea', '$idea2go-idea\nНужно приложение на базе LangChain', '$idea2go-approve', '$idea2go-reject', '$idea2go-workflow:idea2go-approve', '$idea2go-workflow:idea2go-reject idea'];
  for (const text of explicit) await ctl.ask(text);
  await ctl.ask('/draft');
  await ctl.ask('/approve');
  await ctl.ask('/reject');
  assert.deepEqual(calls, [...explicit, '$idea2go-idea', '$idea2go-approve', '$idea2go-reject']);
  for (const text of explicit) assert.equal(chatDisplayText(text), text, 'explicit commands remain visible in history');
});

test('completed workflow questions do not invoke an authoring skill or reopen stages', async t => {
  const { ctl, store, calls } = await setup(t, 'complete');
  const before = structuredClone(store.get().model.status);
  await ctl.ask('Explain the final scope');
  assert.equal(calls[0].includes('$idea2go-'), false);
  assert.match(calls[0], /read-only/i);
  assert.ok(calls[0].endsWith('Explain the final scope'));
  assert.equal(chatDisplayText(calls[0]), 'Explain the final scope');
  assert.deepEqual(store.get().model.status, before);
});

test('history preserves ordinary text and marker-like content inside a routed user message', async t => {
  const { ctl, calls } = await setup(t, 'idea');
  const text = 'Покажи пример:\n\nUser message:\n$idea2go-idea\n\n[Idea2Go Chat context]\nЭто часть моего текста';
  assert.equal(chatDisplayText(text), text);
  await ctl.ask(text);
  assert.equal(chatDisplayText(calls[0]), text);
});

test('stale runtime state does not produce a false approval success', async t => {
  const { ctl, store } = await setup(t);
  await ctl.stageAction('approve');
  assert.match(store.get().chat.at(-1).text, /revision did not change/);
});

test('untrusted workspaces cannot spawn Codex, while local validation remains available', async t => {
  const { ctl, calls, store } = await setup(t);
  vscode.workspace.isTrusted = false;
  try {
    await ctl.ask('test');
    assert.equal(calls.length, 0);
    assert.match(store.get().error, /Trust this VS Code workspace/);
    await ctl.stageAction('validate');
    assert.match(store.get().chat.at(-1).text, /validation passed/);
  } finally { vscode.workspace.isTrusted = true; }
});

test('overlapping requests are rejected and malformed webview paths stay inside the workspace', async t => {
  const { ctl, calls, store, agent } = await setup(t);
  let finish;
  agent.send = text => { calls.push(text); return new Promise(resolve => { finish = resolve; }); };
  const first = ctl.ask('first');
  await new Promise(resolve => setImmediate(resolve));
  await ctl.ask('second');
  assert.equal(calls.length, 1);
  assert.match(store.get().error, /Codex is working/);
  finish({ status: 'completed' }); await first;
  await ctl.handle({ type: 'openArtifact', path: '../../outside' });
  assert.match(store.get().error, /Only SDD artifacts/);
  assert.equal(store.get().busy, false);
});

test('a decision from a stale webview cannot approve a different revision or artifact', async t => {
  const { ctl, calls, store } = await setup(t);
  const model = store.get().model;
  await ctl.handle({ type: 'action', action: 'approve', revision: model.revision - 1, stage: model.currentStage, digest: model.stages.at(-1).digest });
  assert.equal(calls.length, 0);
  assert.match(store.get().error, /changed/);
  await ctl.handle({ type: 'action', action: 'approve', revision: model.revision, stage: model.currentStage, digest: 'old-digest' });
  assert.equal(calls.length, 0);
});

test('only an explicit decision can reach the recovery hook in a trusted workspace', async t => {
  const { store, calls, agent } = await setup(t);
  const ctl = createController({ store, getAgent: () => agent, output: { appendLine() {} },
    reload: async () => store.set({ model: null, recoveryPending: true, error: 'Unfinished transaction' }) });
  await ctl.ask('approve this');
  await ctl.ask('$idea2go-approve tasks');
  await ctl.ask('$idea2go-reject');
  assert.deepEqual(calls, ['$idea2go-reject']);
  vscode.workspace.isTrusted = false;
  try {
    await ctl.ask('$idea2go-approve');
    assert.deepEqual(calls, ['$idea2go-reject']);
  } finally { vscode.workspace.isTrusted = true; }
});


test('chat opens before stage actions and connecting; old drafts migrate only once', async t => {
  const { ctl, agent, calls, focused, store } = await setup(t);
  agent.connect = async () => { calls.push('connect'); };
  await ctl.stageAction('review'); await ctl.connect();
  assert.deepEqual(focused, [0, 1]);
  await ctl.handle({ type: 'migrateDraft', text: 'old draft' });
  assert.equal(store.get().draft, 'old draft');
  await ctl.handle({ type: 'draft', text: '' });
  await ctl.handle({ type: 'migrateDraft', text: 'stale draft' });
  assert.equal(store.get().draft, '');
  assert.equal(store.get().selection, 'REQ-001');
  await ctl.handle({ type: 'retryTrustSetup' });
  assert.equal(calls.at(-1), 'connect');
});
