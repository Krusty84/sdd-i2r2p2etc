/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Read-only projection of the installed SDD kit into the original UI graph.
const { createHash } = require('node:crypto');
const { runtime, schema } = require('../util/runtime');
const { readJson } = require('../util/files');
const { realpath } = require('node:fs/promises');

const prefixOf = id => id.split('-')[0];

// Tolerant indexing keeps incomplete drafts visible. Canonical validation below determines validity.
function parseArtifact(text, prefix) {
  const records = [];
  let current;
  text.split(/\r?\n/).forEach((line, index) => {
    const match = /^###\s+([A-Z][A-Z0-9]*-\d{3,})\s+—\s+(.+)$/.exec(line);
    if (match && prefixOf(match[1]) === prefix) {
      current = { id: match[1], title: match[2], line: index, body: '' };
      records.push(current);
    } else if (/^#{1,3}\s/.test(line)) current = null;
    else if (current) current.body += line + '\n';
  });
  return records.map(record => {
    const fields = [...record.body.matchAll(/^\*\*[^*\n]+:\*\*[ \t]*(.*)$/gm)];
    const refs = fieldIndex => {
      const field = fields[fieldIndex];
      return field ? [...record.body.slice(field.index, fields[fieldIndex + 1]?.index).matchAll(/\b(?:EXP|REQ)-\d{3,}\b/g)].map(m => m[0]) : [];
    };
    return { id: record.id, title: record.title, line: record.line,
      expectations: prefix === 'REQ' ? refs(0) : [],
      requirements: prefix === 'TASK' ? refs(0) : [] };
  });
}

async function loadModel({ root }) {
  root = await realpath(root);
  const initial = await readJson(root, '.agents/STATUS.json', true);
  if (initial === null) {
    if (await readJson(root, '.agents/idea2go/workflow/workflow.json', true)) throw new Error('Missing STATUS.json.');
    return null;
  }
  if (initial.schemaVersion === 1) throw new Error('STATUS.json v1 requires migration to v2.');
  const { readProject } = await runtime('validator');
  const project = await readProject(root);
  const { status, workflow, files, trace, problems, expectationsByTask } = project;
  const { assertSchema } = await runtime('schema-validator');
  assertSchema(workflow, await schema('workflow'));
  assertSchema(status, await schema('status'));
  const errors = problems.map(({ file, error }) => ({ file, path: '$', message: error.message }));
  const stages = [], entities = {};
  for (const def of workflow.stages) {
    const st = status.stages[def.id];
    const text = files.get(def.artifact) ?? null;
    const blocks = parseArtifact(text || '', def.entityPrefix);
    const stageErrors = errors.filter(error => error.file === def.artifact);
    const digest = text === null ? null : createHash('sha256').update(text).digest('hex');
    const ids = [];
    for (const block of blocks) {
      if (entities[block.id]) continue;
      if (def.entityPrefix === 'TASK') block.expectations = expectationsByTask.get(block.id) ?? [];
      entities[block.id] = { ...block, prefix: def.entityPrefix, stage: def.id, retired: st.registry.retiredIds.includes(block.id), parents: [], children: [], errors: stageErrors };
      ids.push(block.id);
    }
    for (const id of st.registry.retiredIds) {
      if (entities[id]) continue;
      entities[id] = { id, title: 'Retired identifier', prefix: def.entityPrefix, stage: def.id, line: null, retired: true, parents: [], children: [], errors: [] };
      ids.push(id);
    }
    stages.push({ id: def.id, skill: def.skill, prefix: def.entityPrefix, artifact: def.artifact, exists: text !== null,
      state: st.state, registry: st.registry, digest, digestMatches: st.registry.approvalDigest ? st.registry.approvalDigest === digest : null,
      errors: stageErrors, ids });
  }
  const edges = [], gaps = [], seen = new Set();
  const addEdge = (source, target, origin) => {
    const key = `${source}>${target}`;
    if (seen.has(key)) return;
    seen.add(key); edges.push({ source, target, origin });
    const a = entities[source], b = entities[target];
    if (!a || !b) { gaps.push({ id: !a ? source : target, kind: 'dangling', message: `${source} → ${target}: missing entity` }); return; }
    if (a.retired || b.retired) gaps.push({ id: a.retired ? source : target, kind: 'retired-ref', message: `${source} → ${target}: retired identifier` });
    a.children.push(target); b.parents.push(source);
  };
  if (trace && !errors.some(e => e.file === '.agents/TRACE.json')) {
    for (const link of trace.links) addEdge(link.source, link.target, 'TRACE.json');
  }
  for (const e of Object.values(entities)) {
    // TASK expectations are transitive; graph edges represent adjacent stages, as in TRACE.json.
    const refs = e.prefix === 'REQ' ? e.expectations : e.requirements;
    for (const ref of refs || []) addEdge(ref, e.id, 'draft');
  }
  stages.forEach((stage, index) => {
    const previous = stages[index - 1], next = stages[index + 1];
    const active = stage.ids.map(id => entities[id]).filter(e => !e.retired);
    for (const e of active) {
      if (previous && !e.parents.some(id => prefixOf(id) === previous.prefix)) gaps.push({ id: e.id, kind: 'unlinked', message: `${e.id} has no ${previous.prefix} parent` });
      if (next && next.state !== 'locked' && !e.children.some(id => prefixOf(id) === next.prefix)) gaps.push({ id: e.id, kind: 'uncovered', message: `${e.id} has no ${next.prefix}` });
    }
    stage.coverage = { total: active.length, covered: active.filter(e => !next || next.state === 'locked' || e.children.some(id => prefixOf(id) === next.prefix)).length };
  });
  if (initial.revision !== status.revision) throw new Error('SDD revision changed. Refresh and retry.');
  return { root, status, trace, currentStage: status.currentStage, revision: status.revision, stages, entities, edges, gaps, errors };
}

module.exports = { loadModel, parseArtifact, prefixOf };
