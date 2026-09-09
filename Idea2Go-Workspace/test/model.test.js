const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { project } = require('./helpers');
const { loadModel } = require('../src/core/model');
const { safePath } = require('../src/util/files');
const { stagePrompt, approvalBlockers } = require('../src/core/actions');

for (const locale of ['en', 'ru']) test(`installed ${locale} kit: canonical validation, graph and exact control prompts`, async t => {
  const root = await project(t, locale, 'tasks');
  const before = await fs.readFile(path.join(root, '.agents/STATUS.json'), 'utf8');
  const traceBefore = await fs.readFile(path.join(root, '.agents/TRACE.json'), 'utf8');
  const model = await loadModel({ root });
  assert.equal(model.currentStage, 'tasks');
  assert.deepEqual(model.errors, []);
  assert.deepEqual(model.gaps, []);
  assert.deepEqual(Object.keys(model.entities), ['EXP-001', 'REQ-001', 'TASK-001']);
  assert.deepEqual(model.edges.map(e => [e.source, e.target]), [['EXP-001', 'REQ-001'], ['REQ-001', 'TASK-001']]);
  assert.deepEqual(model.entities['TASK-001'].expectations, ['EXP-001']);
  assert.match((await fs.readFile(path.join(root, 'docs/IDEA.md'), 'utf8')).split('\n')[model.entities['EXP-001'].line], /^### EXP-001 — /);
  assert.deepEqual(approvalBlockers(model, 'tasks'), []);
  assert.equal(stagePrompt('approve', model), '$idea2go-approve');
  assert.equal(stagePrompt('reject', model), '$idea2go-reject');
  assert.equal(stagePrompt('reopen', model, 'idea'), '$idea2go-reject idea');
  assert.equal(stagePrompt('draft', model), '$idea2go-tasks');
  assert.equal(await fs.readFile(path.join(root, '.agents/STATUS.json'), 'utf8'), before);
  assert.equal(await fs.readFile(path.join(root, '.agents/TRACE.json'), 'utf8'), traceBefore);
});

test('frozen artifact changes block approval', async t => {
  const root = await project(t, 'en', 'tasks');
  await fs.appendFile(path.join(root, 'docs/IDEA.md'), '\nChanged after approval.\n');
  const model = await loadModel({ root });
  assert.equal(model.stages[0].digestMatches, false);
  assert.match(approvalBlockers(model, 'tasks').join('\n'), /changed after approval/);
  assert.throws(() => stagePrompt('approve', model), /changed after approval/);
});

test('invalid transitive links and malformed drafts stay visible but block approval', async t => {
  const root = await project(t, 'en', 'tasks');
  const file = path.join(root, 'docs/TASKS.md');
  await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('- EXP-001', '- EXP-999'));
  let model = await loadModel({ root });
  assert.match(model.errors.map(e => e.message).join('\n'), /transitive expectations/);
  assert.ok(model.entities['TASK-001']);
  await fs.writeFile(file, '### TASK-002 — Incomplete\n\n**Implements:**\n- REQ-001\n');
  model = await loadModel({ root });
  assert.ok(model.entities['TASK-002']);
  assert.ok(approvalBlockers(model, 'tasks').length);
});

test('missing workspace, missing artifact, invalid status and trace are distinguished', async t => {
  const root = await project(t);
  await fs.unlink(path.join(root, 'docs/IDEA.md'));
  assert.match(approvalBlockers(await loadModel({ root }), 'idea').join('\n'), /does not exist/);
  await fs.writeFile(path.join(root, '.agents/TRACE.json'), 'bad json');
  assert.match((await loadModel({ root })).errors.map(e => e.message).join('\n'), /Malformed JSON/);
  await fs.writeFile(path.join(root, '.agents/STATUS.json'), '{}');
  await assert.rejects(loadModel({ root }), /missing required property/);
  await fs.unlink(path.join(root, '.agents/STATUS.json'));
  assert.equal(await loadModel({ root }), null);
});

test('workspace paths reject traversal and symlinks', async t => {
  const root = await project(t);
  await assert.rejects(safePath(root, '../outside'), /escapes/);
  await assert.rejects(safePath(root, '/etc/passwd'), /relative/);
  await fs.symlink('/private/tmp', path.join(root, 'outside'));
  await assert.rejects(safePath(root, 'outside/file'), /Symbolic links/);
});

test('TRACE tampering and reused retired ids cannot be approved', async t => {
  const root = await project(t, 'en', 'tasks');
  await fs.writeFile(path.join(root, '.agents/TRACE.json'), '{"schemaVersion":1,"links":[]}');
  assert.match(approvalBlockers(await loadModel({ root }), 'tasks').join('\n'), /TRACE.json does not match/);
  const statusFile = path.join(root, '.agents/STATUS.json');
  const status = JSON.parse(await fs.readFile(statusFile));
  status.stages.tasks.registry = { maxIssued: 1, activeIds: [], retiredIds: ['TASK-001'], approvalDigest: null };
  await fs.writeFile(statusFile, JSON.stringify(status));
  assert.match(approvalBlockers(await loadModel({ root }), 'tasks').join('\n'), /retired/);
});
