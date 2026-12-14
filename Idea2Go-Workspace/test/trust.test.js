/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { setupTrust } = require('../src/codex/trust');
const root = '/tmp/kit.test "quoted" \'проект\'';
const quote = value => `'${value.replace(/'/g, `'"'"'`)}'`;

function fixture() {
  const config = { projects: { '/unrelated': { trust_level: 'untrusted' }, [root]: { trust_level: 'trusted', keep: 'project option' } }, hooks: { state: { foreign: { enabled: false, trusted_hash: 'keep' } } } };
  const hooks = ['userPromptSubmit', 'preToolUse'].map((eventName, i) => ({ key: `project.hook.${i}`, currentHash: `hash-${i}`, eventName, handlerType: 'command',
    command: `'bun' ${quote(path.join(root, '.agents/idea2go/runtime', i ? 'pre-tool-use.mjs' : 'user-prompt-submit.mjs'))}`,
    sourcePath: path.join(root, '.codex/hooks.json'), enabled: true, trustStatus: 'trusted' }));
  let version = 1;
  const f = { config, hooks, calls: [], restarts: 0, trusted: true, reports: [],
    async request(method, params) {
      f.calls.push({ method, params });
      if (method === 'config/read') return { config: structuredClone(config), layers: [{ name: { type: 'user', file: '/tmp/custom-codex/config.toml' }, version: String(version), disabledReason: f.disabledReason }] };
      if (method === 'config/batchWrite') {
        if (f.writeError) throw new Error(f.writeError);
        assert.equal(params.expectedVersion, String(version));
        assert.equal(params.filePath, '/tmp/custom-codex/config.toml');
        for (const { keyPath, value, mergeStrategy } of params.edits) {
          assert.equal(mergeStrategy, 'upsert');
          if (keyPath === 'projects') for (const [key, item] of Object.entries(value)) config.projects[key] = { ...config.projects[key], ...item };
          else for (const [key, item] of Object.entries(value)) {
            config.hooks.state[key] = { ...config.hooks.state[key], ...item };
            const h = hooks.find(hook => hook.key === key);
            if (!f.ignoreWrites) Object.assign(h, { enabled: item.enabled, trustStatus: item.trusted_hash === h.currentHash ? 'trusted' : 'modified' });
          }
        }
        version++; return {};
      }
      if (method === 'hooks/list') return { data: [{ cwd: root, errors: [], hooks: config.projects[root]?.trust_level === 'trusted' ? structuredClone(hooks) : [] }] };
      if (method === 'skills/list') return { data: [{ cwd: root, errors: [], skills: ['idea', 'requirements', 'tasks', 'approve', 'reject'].filter(s => s !== f.missingSkill).map(s => ({ name: `idea2go-${s}`, path: path.join(root, `.agents/skills/idea2go-${s}/SKILL.md`), enabled: true })) }] };
      throw new Error(`Unexpected request: ${method}`);
    },
  };
  f.run = () => setupTrust({ client: f, root, check() { if (!f.trusted) throw new Error('Restricted Mode'); }, reconnect: async () => { f.restarts++; }, report: message => f.reports.push(message) });
  f.writes = () => f.calls.filter(c => c.method === 'config/batchWrite');
  return f;
}

test('clean project and hook trust uses literal keys, versioned user-layer writes and preserves other settings', async () => {
  const f = fixture(); f.config.projects[root].trust_level = 'untrusted';
  f.hooks.forEach(h => { h.enabled = false; h.trustStatus = 'untrusted'; });
  await f.run();
  assert.equal(f.restarts, 2);
  assert.deepEqual(f.writes()[0].params.edits[0].value, { [root]: { trust_level: 'trusted' } });
  assert.deepEqual(f.config.projects['/unrelated'], { trust_level: 'untrusted' });
  assert.equal(f.config.projects[root].keep, 'project option');
  assert.deepEqual(f.config.hooks.state.foreign, { enabled: false, trusted_hash: 'keep' });
  assert.deepEqual(Object.keys(f.writes()[1].params.edits[0].value), ['project.hook.0', 'project.hook.1']);
  await f.run(); assert.equal(f.writes().length, 2);
});

test('changed and disabled kit hooks are trusted and enabled while foreign hooks stay untouched', async () => {
  const f = fixture(); f.hooks[0].trustStatus = 'modified'; f.hooks[0].currentHash = 'new'; f.hooks[1].enabled = false;
  f.hooks.push({ ...f.hooks[0], key: 'foreign', sourcePath: '/tmp/another/hooks.json' });
  await f.run();
  assert.deepEqual(f.config.hooks.state['project.hook.0'], { enabled: true, trusted_hash: 'new' });
  assert.equal(f.hooks[1].enabled, true); assert.equal(f.hooks[2].trustStatus, 'modified');
});

for (const [scenario, change, pattern] of [
  ['missing hook', f => f.hooks.pop(), /не найден/],
  ['ambiguous hook', f => f.hooks.push({ ...f.hooks[0], key: 'duplicate' }), /несколько/],
  ['handler path suffix', f => { f.hooks[0].command += '.other'; }, /не найден/],
  ['missing hash', f => { f.hooks[0].trustStatus = 'modified'; delete f.hooks[0].currentHash; }, /ключ или хеш/],
  ['administrator-disabled hook', f => { f.hooks[0].enabled = false; f.hooks[0].trustStatus = 'managed'; }, /администратором/],
]) test(`${scenario} fails before any trust write`, async () => {
  const f = fixture(); change(f); await assert.rejects(f.run(), pattern); assert.equal(f.writes().length, 0);
});

for (const reason of ['Config version conflict', 'Permission denied']) test(`${reason} is actionable and retry succeeds`, async () => {
  const f = fixture(); f.hooks[0].trustStatus = 'modified'; f.writeError = reason;
  await assert.rejects(f.run(), /повторите настройку/);
  assert.equal(f.restarts, 0);
  f.writeError = null; await f.run(); assert.equal(f.hooks[0].trustStatus, 'trusted');
});

test('unapplied settings and unavailable skills never report readiness', async () => {
  const f = fixture(); f.hooks[0].trustStatus = 'modified'; f.ignoreWrites = true;
  await assert.rejects(f.run(), /не подтвердил/);
  f.ignoreWrites = false; f.missingSkill = 'approve'; await assert.rejects(f.run(), /idea2go-approve недоступен/);
});

test('Restricted Mode and administrator-disabled configuration prevent writes', async () => {
  const f = fixture(); f.trusted = false; await assert.rejects(f.run(), /Restricted Mode/); assert.equal(f.writes().length, 0);
  f.trusted = true; f.config.projects[root].trust_level = 'untrusted'; f.disabledReason = 'Managed policy';
  await assert.rejects(f.run(), /Managed policy/); assert.equal(f.writes().length, 0);
});
