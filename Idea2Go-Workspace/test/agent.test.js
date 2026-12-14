/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { CodexAgent } = require('../src/core/agent');

const root = '/tmp/idea2go-agent-project';
class Server extends EventEmitter {
  constructor() { super(); this.calls = []; this.responses = []; this.untrusted = false; }
  async connect() { this.emit('state', 'connected'); }
  async request(method, params) {
    this.calls.push({ method, params });
    if (method === 'account/read') return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true };
    if (method === 'config/read') return { config: { projects: { [root]: { trust_level: 'trusted' } } }, layers: [{ name: { type: 'user', file: '/tmp/codex-test/config.toml' }, version: '1' }] };
    if (method === 'hooks/list') return { data: [{ cwd: root, errors: [], hooks: ['userPromptSubmit', 'preToolUse'].map((eventName, i) => ({
      eventName, handlerType: 'command', key: eventName, currentHash: 'hash', sourcePath: path.join(root, '.codex/hooks.json'), command: `bun ${root}/.agents/idea2go/runtime/${i ? 'pre-tool-use' : 'user-prompt-submit'}.mjs`, enabled: true, trustStatus: this.untrusted ? 'untrusted' : 'trusted',
    })) }] };
    if (method === 'skills/list') return { data: [{ cwd: root, errors: [], skills: ['idea', 'requirements', 'tasks', 'approve', 'reject'].map(s => ({ name: `idea2go-${s}`, enabled: true, path: `${root}/.agents/skills/idea2go-${s}/SKILL.md` })) }] };
    if (['thread/read', 'thread/start', 'thread/resume'].includes(method)) return { thread: { id: 'thread-1', cwd: root, turns: [] } };
    if (method === 'turn/start') {
      this.note('turn/started', { turn: { id: 'turn-1' } });
      if (this.immediateCompletion) this.complete();
      return { turn: { id: 'turn-1' } };
    }
    if (method === 'turn/interrupt') { this.complete('interrupted'); return {}; }
    return {};
  }
  note(method, params) { this.emit('notification', { method, params: { threadId: 'thread-1', ...params } }); }
  complete(status = 'completed') { this.note('turn/completed', { turn: { id: 'turn-1', status, error: status === 'failed' ? { message: 'Quota exceeded' } : null } }); }
  respond(id, result) { this.responses.push({ id, result }); }
  rejectRequest(id, message) { this.responses.push({ id, error: message || 'unsupported' }); }
  dispose() { this.emit('state', 'disconnected'); this.emit('disconnect', null); }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(t, options = {}) {
  const client = new Server();
  const agent = new CodexAgent({ root, client, isTrusted: () => true, ...options });
  t.after(() => agent.dispose());
  return { client, agent };
}

test('exact decisions survive transport; thread reused; completion before start response is handled', async t => {
  const { client, agent } = setup(t);
  client.immediateCompletion = true;
  await agent.send('$idea2go-approve');
  await agent.send('$idea2go-reject idea');
  assert.deepEqual(client.calls.filter(c => c.method === 'turn/start').map(c => c.params.input), [
    [{ type: 'text', text: '$idea2go-approve' }], [{ type: 'text', text: '$idea2go-reject idea' }],
  ]);
  const starts = client.calls.filter(c => c.method === 'thread/start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].params.model, undefined);
  assert.equal(starts[0].params.sandbox, 'workspace-write');
});

test('untrusted hooks fail closed before any thread or turn', async t => {
  const { client, agent } = setup(t);
  client.untrusted = true;
  await assert.rejects(agent.send('$idea2go-approve'), /не подтвердил доверие/);
  assert.equal(client.calls.some(c => c.method.startsWith('thread/') || c.method === 'turn/start'), false);
});

test('saved session resumes and model override is optional', async t => {
  let saved;
  const { client, agent } = setup(t, { threadId: 'thread-1', model: 'configured-model', saveThread: id => { saved = id; } });
  client.immediateCompletion = true;
  await agent.send('hello');
  assert.equal(client.calls.find(c => c.method === 'thread/resume').params.model, 'configured-model');
  assert.equal(saved, 'thread-1');
  await agent.newSession();
  assert.equal(saved, null);
});

test('streams multiple messages, authoritative final text, scoped approvals and user input', async t => {
  const { client, agent } = setup(t);
  const messages = [];
  agent.on('message', m => messages.push(m));
  const done = agent.send('Draft idea');
  await tick();
  client.note('item/agentMessage/delta', { itemId: 'message-1', delta: 'Draft' });
  client.note('item/completed', { item: { id: 'message-1', type: 'agentMessage', text: 'Draft completed' } });
  client.note('item/agentMessage/delta', { threadId: 'other-thread', itemId: 'hidden', delta: 'wrong' });
  assert.deepEqual(messages, [{ id: 'message-1', delta: 'Draft' }, { id: 'message-1', text: 'Draft completed' }]);
  client.emit('request', { id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1', turnId: 'turn-1', command: 'bun validate', availableDecisions: ['accept', 'decline'] } });
  assert.equal(client.responses.length, 0);
  assert.throws(() => agent.answer(1, { decision: 'acceptForSession' }), /Invalid approval/);
  agent.answer(1, { decision: 'accept' });
  assert.deepEqual(client.responses[0], { id: 1, result: { decision: 'accept' } });
  client.emit('request', { id: 'question', method: 'item/tool/requestUserInput', params: { threadId: 'thread-1', questions: [{ id: 'scope', question: 'Scope?' }] } });
  assert.throws(() => agent.answer('question', { answers: {} }), /every question/);
  agent.answer('question', { answers: { scope: 'Local only' } });
  assert.deepEqual(client.responses[1], { id: 'question', result: { answers: { scope: { answers: ['Local only'] } } } });
  client.complete();
  await done;
  assert.throws(() => agent.answer(1, { decision: 'accept' }), /no longer pending/);
});

test('cancel, turn failure and disconnect always release an active send', async t => {
  const { client, agent } = setup(t);
  let done = agent.send('work');
  await tick();
  await assert.rejects(agent.send('overlap'), /already working/);
  await agent.interrupt();
  assert.equal((await done).status, 'interrupted');
  done = agent.send('work again');
  const failure = assert.rejects(done, /Quota exceeded/);
  await tick(); client.complete('failed'); await failure;
  done = agent.send('one more');
  const disconnected = assert.rejects(done, /disconnected/);
  await tick(); agent.dispose(); await disconnected;
  assert.equal(agent.sending, false);
});

test('resolved permissions cannot be answered and unknown tools fail explicitly', async t => {
  const { client, agent } = setup(t);
  const done = agent.send('work');
  await tick();
  const params = { threadId: 'thread-1', permissions: { network: { enabled: true } } };
  client.emit('request', { id: 2, method: 'item/permissions/requestApproval', params });
  agent.answer(2, { decision: 'decline' });
  assert.deepEqual(client.responses[0].result, { permissions: {}, scope: 'turn' });
  client.emit('request', { id: 3, method: 'item/permissions/requestApproval', params });
  client.note('serverRequest/resolved', { requestId: 3 });
  assert.throws(() => agent.answer(3, { decision: 'accept' }), /no longer pending/);
  client.emit('request', { id: 4, method: 'item/tool/call', params: { threadId: 'thread-1' } });
  assert.ok(client.responses.at(-1).error);
  client.complete(); await done;
});

test('resuming a running turn never silently steers it; Stop interrupts the resumed turn', async t => {
  const { client, agent } = setup(t, { threadId: 'thread-1' });
  const original = client.request.bind(client);
  client.request = async (method, params) => method === 'thread/resume'
    ? { thread: { id: 'thread-1', cwd: root, turns: [{ id: 'turn-1', status: 'inProgress', items: [] }] } }
    : original(method, params);
  await assert.rejects(agent.send('A new user request'), /still running/);
  assert.equal(client.calls.some(call => call.method === 'turn/start'), false);
  await agent.interrupt();
  assert.equal(agent.remoteTurnId, null);
  client.immediateCompletion = true;
  await agent.send('Now start a new turn');
  assert.equal(client.calls.filter(call => call.method === 'turn/start').length, 1);
});

test('Restricted Mode prevents even app-server startup', async t => {
  const { client, agent } = setup(t, { isTrusted: () => false });
  let starts = 0; client.connect = async () => { starts++; };
  await assert.rejects(agent.connect(), /Trust this VS Code workspace/);
  assert.equal(starts, 0); assert.equal(client.calls.length, 0);
});

test('Stop during trust setup prevents writes, restarts and turns; retry is possible', async t => {
  const { client, agent } = setup(t);
  const original = client.request.bind(client);
  let release;
  client.request = (method, params) => method === 'config/read'
    ? new Promise(resolve => { release = () => resolve({ config: {}, layers: [] }); }) : original(method, params);
  const preparation = agent.connect();
  const stopped = assert.rejects(preparation, /остановлена/);
  await tick(); await agent.interrupt(); release(); await stopped;
  assert.equal(client.calls.some(c => c.method === 'config/batchWrite' || c.method === 'turn/start'), false);
  client.request = original;
  const statuses = []; agent.on('trust', trust => statuses.push(trust.status));
  await agent.connect(); assert.equal(statuses.at(-1), 'ready');
});

test('trust reconnect retains the saved thread and never runs during an active turn', async t => {
  const { client, agent } = setup(t, { threadId: 'thread-1' });
  const original = client.request.bind(client);
  client.untrusted = true;
  client.request = async (method, params) => {
    if (method === 'config/batchWrite') client.untrusted = false;
    return original(method, params);
  };
  const done = agent.send('work'); await tick();
  assert.equal(agent.threadId, 'thread-1'); assert.equal(agent.resumed, true);
  const before = client.calls.length;
  await assert.rejects(agent.connect(), /already working/);
  assert.equal(client.calls.length, before);
  client.complete(); await done;
});

test('a saved running turn is detected before any trust configuration changes', async t => {
  const { client, agent } = setup(t, { threadId: 'thread-1' });
  const original = client.request.bind(client);
  client.request = async (method, params) => ['thread/read', 'thread/resume'].includes(method)
    ? { thread: { id: 'thread-1', cwd: root, turns: [{ id: 'turn-1', status: 'inProgress', items: [] }] } } : original(method, params);
  await assert.rejects(agent.connect(), /still running/);
  assert.equal(client.calls.some(c => c.method === 'config/read' || c.method === 'config/batchWrite'), false);
  await agent.interrupt(); assert.equal(agent.remoteTurnId, null);
});
