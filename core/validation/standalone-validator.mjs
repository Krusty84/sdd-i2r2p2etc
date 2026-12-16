/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";
import { findProjectRoot } from "../storage/project-root.mjs";
import { withProjectLock } from "../storage/transaction.mjs";
import { readProject } from "./validator.mjs";

export async function validateExistingArtifacts({ cwd, pluginRoot }) {
  const projectRoot = await findProjectRoot(cwd);
  return withProjectLock(projectRoot, async () => {
    const { workflow, files, problems } = await readProject(projectRoot, pluginRoot);
    if (problems.length) {
      const details = problems.map(({ file, error }) => `${file}: ${error.message}`);
      throw new Idea2GoError(problems[0].error.code ?? "IDEA2GO-VALIDATION-002", details.join("\n"));
    }
    const artifacts = workflow.stages
      .filter(stage => files.has(stage.artifact))
      .map(stage => ({ stage: stage.id, path: stage.artifact }));
    if (!artifacts.length) {
      throw new Idea2GoError("IDEA2GO-VALIDATION-001", "No Idea2Go artifacts found in docs.");
    }
    return { projectRoot, artifacts };
  }, true);
}
