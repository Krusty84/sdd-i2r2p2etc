/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";
import { findProjectRoot } from "../storage/project-root.mjs";
import { withProjectLock } from "../storage/transaction.mjs";
import { readProject } from "./validator.mjs";

function recordLocation(records, id, index) {
  if (!id || !records) return;
  if (index !== undefined) return records[index]?.id === id ? records[index] : undefined;
  const matches = records.filter(record => record.id === id);
  if (matches.length === 1) return matches[0];
}

function diagnostics(project) {
  const { workflow, locations, files } = project;
  return project.problems.flatMap(problem => {
    const { error, stage, section = stage ?? "structure", source = stage } = problem;
    const file = workflow.stages.find(item => item.id === source)?.artifact ?? problem.file;
    const records = locations[source];
    const reference = problem.reference ?? error.reference;
    return (problem.uncovered ?? [problem.record ?? error.record]).map(record => {
      const location = recordLocation(records, record, problem.index ?? error.index);
      let line = reference ? location?.references.get(reference) : location?.line;
      if (!reference && error.field) line = location?.fields.get(error.field);
      if (error.reason === "heading") {
        const lines = files.get(file).split(/\r?\n/u);
        const at = lines.indexOf(error.params.heading);
        if (at >= 0 && at === lines.lastIndexOf(error.params.heading)) line = at + 1;
      }
      return { section, file, line, record, reference, field: error.field, reason: error.reason, params: error.params,
        code: error.code ?? "IDEA2GO-VALIDATION-002", message: error.message };
    });
  });
}

export async function readValidationSnapshot({ cwd, pluginRoot }) {
  const projectRoot = await findProjectRoot(cwd);
  const project = await withProjectLock(projectRoot, () =>
    readProject(projectRoot, pluginRoot, { collectDiagnostics: true }), true);
  const artifacts = project.workflow.stages
    .filter(stage => project.files.has(stage.artifact))
    .map(stage => ({ stage: stage.id, path: stage.artifact }));
  if (!artifacts.length && !project.problems.length) {
    const error = new Idea2GoError("IDEA2GO-VALIDATION-001", "No Idea2Go artifacts found in docs.");
    error.reason = "empty";
    project.problems.push({ error });
  }
  return { ...project, projectRoot, artifacts, issues: diagnostics(project) };
}

export async function validateExistingArtifacts(options) {
  const { projectRoot, artifacts, problems } = await readValidationSnapshot(options);
  if (problems.length) {
    const details = problems.map(({ file, error }) => file ? `${file}: ${error.message}` : error.message);
    throw new Idea2GoError(problems[0].error.code ?? "IDEA2GO-VALIDATION-002", details.join("\n"));
  }
  return { projectRoot, artifacts };
}
