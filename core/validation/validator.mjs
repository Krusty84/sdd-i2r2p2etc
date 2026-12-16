/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

import { parseIdea, parseRequirements, parseTasks } from "./artifact-parser.mjs";
import { Idea2GoError } from "../errors.mjs";
import { assertApprovedArtifactUnchanged, recordApprovalIdentifiers } from "../traceability/identity-registry.mjs";
import {
  assertNoTransaction, digest, readProjectText, resolveProjectPath, STATUS, TRACE
} from "../storage/project-root.mjs";
import { assertSchema } from "./schema-validator.mjs";
import { loadRuntimeMessages, loadWorkflow, readStatus } from "../storage/status-store.mjs";
import { assertStoredTraceMatches, readTrace } from "../storage/trace-store.mjs";
import {
  buildTraceabilityLinks, clearGenerated, renderGenerated, validateTraceability
} from "../traceability/traceability.mjs";

export function approvedLinks(status, models) {
  return buildTraceabilityLinks({
    requirements: status.stages.requirements.state === "approved" ? models.requirements : null,
    tasks: status.stages.tasks.state === "approved" ? models.tasks : null
  });
}

function validateDocument(project, stage, content, template, schema) {
  const { status, models, messages } = project;
  const approved = status.stages[stage.id].state === "approved";
  const draft = approved && stage.id !== "idea" ? clearGenerated(content) : content;
  const parse = { idea: parseIdea, requirements: parseRequirements, tasks: parseTasks }[stage.id];
  const model = parse(draft, template);
  assertSchema(model, schema, "IDEA2GO-VALIDATION-002");
  models[stage.id] = model;
  // Still check local structure after an earlier failure, but never derive from a broken chain.
  if (project.problems.length) return;
  const expectations = validateTraceability({ requirements: null, ...models });
  const rendered = stage.id === "idea" ? draft : renderGenerated(draft, model, expectations, messages);
  if (stage.id !== "idea" && clearGenerated(rendered) !== draft) {
    throw new Idea2GoError("IDEA2GO-VALIDATION-002", `Invalid generated markers in ${stage.artifact}.`);
  }
  const entityIds = (model.expectations ?? model.requirements ?? model.tasks).map(item => item.id);
  const approval = { workflowStage: stage, entityIds, digest: digest(rendered) };
  if (approved) {
    if (rendered !== content) {
      throw new Idea2GoError("IDEA2GO-TRACE-005", `${stage.artifact} generated content does not match primary references.`);
    }
    assertApprovedArtifactUnchanged({ status, ...approval });
  } else {
    recordApprovalIdentifiers({ previousStatus: status, nextStatus: project.proposed, ...approval });
  }
  if (stage.id === "tasks") project.expectationsByTask = expectations;
  return { draft, rendered };
}

// Inspect one set of bytes. Decisions can ignore errors in later, unapproved documents.
// `overrides` substitutes artifact bytes before validation: the orchestrator
// validates an agent draft from the isolated workspace without writing it.
export async function inspectProject({ projectRoot, pluginRoot, workflow, messages, overrides }) {
  const files = new Map();
  const problems = [];
  const substituted = (stage, content) =>
    overrides?.has?.(stage.artifact) ? overrides.get(stage.artifact) : content;
  const statusText = await readProjectText(projectRoot, STATUS);
  files.set(STATUS, statusText);
  const status = await readStatus(STATUS, { pluginRoot, workflow, raw: statusText });
  const project = {
    status, workflow, messages, files, problems, proposed: structuredClone(status),
    documents: {}, models: {}, expectationsByTask: new Map()
  };
  for (const stage of workflow.stages) {
    const content = substituted(stage, await readProjectText(projectRoot, stage.artifact, true));
    if (content !== null) files.set(stage.artifact, content);
  }
  const last = workflow.stages.findLastIndex(stage =>
    files.has(stage.artifact) || status.stages[stage.id].state === "approved" ||
    status.stages[stage.id].registry.activeIds.length > 0
  );
  for (const stage of workflow.stages.slice(0, last + 1)) {
    const content = files.get(stage.artifact);
    try {
      if (content === undefined) {
        throw new Idea2GoError("IDEA2GO-VALIDATION-001", `Required artifact does not exist: ${stage.artifact}`);
      }
      const [template, schema] = await Promise.all([stage.template, stage.schema].map(async relative =>
        readFile(await resolveProjectPath(projectRoot, path.join(pluginRoot, relative)), "utf8")
      ));
      project.documents[stage.id] = validateDocument(project, stage, content, template, JSON.parse(schema));
    } catch (error) {
      problems.push({ file: stage.artifact, stage: stage.id, error });
    }
  }

  try {
    const raw = await readProjectText(projectRoot, TRACE, true);
    if (raw === null) throw new Idea2GoError("IDEA2GO-TRACE-009", "Missing TRACE.json.");
    files.set(TRACE, raw);
    project.trace = await readTrace(TRACE, { pluginRoot, workflow, raw });
    if (project.trace.revision !== status.revision) {
      throw new Idea2GoError("IDEA2GO-TRACE-010", "TRACE.json and STATUS.json revisions differ.");
    }
    assertStoredTraceMatches(project.trace, approvedLinks(status, project.models));
  } catch (error) {
    problems.push({ file: TRACE, error });
  }
  return project;
}

export function assertProjectValid(project, throughStage) {
  for (const { stage, error } of project.problems) {
    if (!stage || project.status.stages[stage].state === "approved" || stage === throughStage) throw error;
  }
}

export async function projectContext(projectRoot, pluginRoot = path.join(projectRoot, ".agents", "idea2go")) {
  for (const relative of ["core/workflow/workflow.json", "messages/messages.json",
    "schemas/workflow.schema.json", "schemas/status.schema.json", "schemas/trace.schema.json"]) {
    await resolveProjectPath(projectRoot, path.join(pluginRoot, relative));
  }
  await resolveProjectPath(projectRoot, ".agents/config.json");
  const workflow = await loadWorkflow(pluginRoot);
  const messages = await loadRuntimeMessages(projectRoot, pluginRoot);
  return { projectRoot, pluginRoot, workflow, messages };
}

// Workspace runs under Node without the Bun lock. Reject reads spanning a commit.
export async function readProject(projectRoot, pluginRoot) {
  await assertNoTransaction(projectRoot);
  const project = await inspectProject(await projectContext(projectRoot, pluginRoot));
  for (const [file, original] of project.files) {
    if (await readProjectText(projectRoot, file) !== original) {
      throw new Idea2GoError("IDEA2GO-STATE-004", `${file} changed during validation. Refresh and retry.`);
    }
  }
  await assertNoTransaction(projectRoot);
  return project;
}
