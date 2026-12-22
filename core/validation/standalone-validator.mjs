/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";
import { findProjectRoot } from "../storage/project-root.mjs";
import { withProjectLock } from "../storage/transaction.mjs";
import { readProject } from "./validator.mjs";

function diagnostics(project) {
  const { workflow, locations, files } = project;
  return project.problems.flatMap(problem => {
    const { error, stage, section = stage ?? "structure", source = stage, index } = problem;
    const file = workflow.stages.find(item => item.id === source)?.artifact ?? problem.file;
    const records = locations[source];
    const reference = problem.reference ?? error.reference;
    return (problem.uncovered ?? [problem.record ?? error.record]).map(record => {
      const location = records?.[index] ?? records?.find(item => item.id === record);
      let line = reference ? location?.references.get(reference) : location?.line;
      if (error.field) line = location?.fields.get(error.field);
      if (error.heading) line = files.get(file).split(/\r?\n/u).indexOf(error.heading) + 1 || undefined;
      return { section, file, line, record, reference,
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
