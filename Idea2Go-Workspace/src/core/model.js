// Read-only projection of the installed SDD kit into the original UI graph.
const { createHash } = require('node:crypto');
const { runtime, schema } = require('../util/runtime');
const { safePath, readText, readJson } = require('../util/files');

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
      expectations: prefix === 'REQ' ? refs(0) : prefix === 'TASK' ? refs(1) : [],
      requirements: prefix === 'TASK' ? refs(0) : [] };
  });
}

async function loadModel({ root }) {
  const status = await readJson(root, '.agents/STATUS.json', true);
  if (!status) return null;
  const kitRel = '.agents/idea2go';
  const workflow = await readJson(root, `${kitRel}/workflow/workflow.json`);
  const { assertSchema } = await runtime('schema-validator');
  assertSchema(workflow, await schema('workflow'));
  assertSchema(status, await schema('status'));
  const { assertRegistryIntegrity, assertApprovedArtifactUnchanged, recordApprovalIdentifiers } = await runtime('identity-registry');
  const { readTrace, assertStoredTraceMatches } = await runtime('trace-store');
  const { validateArtifact } = await runtime('validator');
  const kitRoot = await safePath(root, kitRel);
  const stageIds = workflow.stages.map(s => s.id);
  const prefixes = workflow.stages.map(s => s.entityPrefix);
  if (new Set(stageIds).size !== stageIds.length || new Set(prefixes).size !== prefixes.length ||
      stageIds.length !== Object.keys(status.stages).length || !stageIds.includes(status.currentStage)) throw new Error('STATUS and workflow stages do not match.');
  const currentIndex = stageIds.indexOf(status.currentStage);
  for (const [index, def] of workflow.stages.entries()) {
    const state = status.stages[def.id];
    if (!state || state.artifact !== def.artifact || def.nextStage !== (stageIds[index + 1] || null)) throw new Error('Invalid SDD workflow order or artifact path.');
    assertRegistryIntegrity(state, def);
    if ((index < currentIndex && state.state !== 'approved') || (index > currentIndex && state.state !== 'locked') ||
        (index === currentIndex && state.state !== 'draft' && !(index === stageIds.length - 1 && state.state === 'approved'))) throw new Error('Invalid SDD stage states.');
    for (const relative of [def.artifact, `${kitRel}/${def.template}`, `${kitRel}/${def.schema}`]) await safePath(root, relative);
  }
  const errors = [];
  const errorAt = (file, error) => ({ file, path: '$', message: error.message });
  let trace = { schemaVersion: 1, links: [] };
  try {
    await safePath(root, `${kitRel}/schemas/trace.schema.json`);
    trace = await readTrace(await safePath(root, '.agents/TRACE.json'), { pluginRoot: kitRoot, workflow });
  }
  catch (error) { errors.push(errorAt('.agents/TRACE.json', error)); }
  const stages = [], entities = {};
  let approvedLinks = [];
  for (const def of workflow.stages) {
    const st = status.stages[def.id];
    const text = await readText(root, def.artifact, true);
    const blocks = parseArtifact(text || '', def.entityPrefix);
    const stageErrors = [];
    const digest = text === null ? null : createHash('sha256').update(text).digest('hex');
    if (text !== null || st.state !== 'locked') {
      try {
        const result = await validateArtifact({ projectRoot: root, pluginRoot: kitRoot, workflow, stageId: def.id });
        if (st.state === 'approved') {
          assertApprovedArtifactUnchanged({ status, workflowStage: def, entityIds: result.entityIds[def.id], digest });
          approvedLinks = result.links;
        } else if (st.state === 'draft') {
          recordApprovalIdentifiers({ previousStatus: status, nextStatus: structuredClone(status), workflowStage: def, entityIds: result.entityIds[def.id], digest });
        }
      } catch (error) { stageErrors.push(errorAt(def.artifact, error)); }
    }
    errors.push(...stageErrors);
    const ids = [];
    for (const block of blocks) {
      if (entities[block.id]) continue;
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
  try { assertStoredTraceMatches(trace, approvedLinks); } catch (error) { errors.push(errorAt('.agents/TRACE.json', error)); }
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
  for (const link of trace.links) addEdge(link.source, link.target, 'TRACE.json');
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
  return { root, status, trace, currentStage: status.currentStage, revision: status.revision, stages, entities, edges, gaps, errors };
}

module.exports = { loadModel, parseArtifact, prefixOf };
