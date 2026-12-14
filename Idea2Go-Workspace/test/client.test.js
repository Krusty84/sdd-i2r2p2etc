/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { CodexClient } = require('../src/codex/client');
const fixture = path.join(__dirname, 'fixtures/app-server.js');
const clientFor = t => {
  let starts = 0;
  const client = new CodexClient({ requestTimeout: 150, spawnProcess: () => { starts++; return spawn(process.execPath, [fixture]); } });
  t.after(() => client.dispose());
  return { client, starts: () => starts };
};
test('initializes once and decodes fragmented UTF-8 JSONL responses', async t => {
  const { client, starts } = clientFor(t);
  await Promise.all([client.connect(), client.connect()]);
  assert.equal(starts(), 1);
  assert.equal(client.state, 'connected');
  assert.deepEqual(await client.request('echo', { text: 'Привет, Codex' }), { text: 'Привет, Codex' });
  await assert.rejects(client.request('failure'), error => error.code === 42 && error.message === 'Test error');
});
test('timeout closes connection and rejects every pending request', async t => {
  const { client } = clientFor(t);
  await client.connect();
  const results = await Promise.allSettled([client.request('hang'), client.request('hang')]);
  assert.ok(results.every(r => r.status === 'rejected'));
  assert.equal(client.pending.size, 0);
  assert.equal(client.state, 'disconnected');
  await client.connect();
  assert.deepEqual(await client.request('echo', { resumed: true }), { resumed: true });
});
for (const method of ['crash', 'malformed']) test(`${method} rejects pending operations without an unhandled event`, async t => {
  const { client } = clientFor(t);
  await client.connect();
  await assert.rejects(client.request(method));
  assert.equal(client.state, 'disconnected');
});
test('missing executable gives an actionable error', async t => {
  const client = new CodexClient({ executable: '/does/not/exist/codex' });
  t.after(() => client.dispose());
  await assert.rejects(client.connect(), /Check sdd.codexPath/);
});
