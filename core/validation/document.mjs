/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";
import { checkStageLinks, clearGenerated, renderGenerated, validateTraceability } from "../traceability/traceability.mjs";
import { parseIdea, parseRequirements, parseTasks, sourceLocations } from "./artifact-parser.mjs";
import { assertSchema } from "./schema-validator.mjs";

export function validateDocument({ models, messages, problems, locations }, stage, content, template, schema, generated) {
  if (locations) locations[stage.id] = sourceLocations(content, stage.entityPrefix);
  const draft = generated && stage.id !== "idea" ? clearGenerated(content) : content;
  const parse = { idea: parseIdea, requirements: parseRequirements, tasks: parseTasks }[stage.id];
  const model = parse(draft, template);
  assertSchema(model, schema, "IDEA2GO-VALIDATION-002");
  models[stage.id] = model;
  let expectations;
  if (locations) {
    expectations = checkStageLinks(stage.id, models, (error, details) => {
      problems.push({ file: stage.artifact, stage: stage.id, error, ...details });
    });
  } else {
    if (problems?.length) return;
    expectations = validateTraceability({ requirements: null, ...models });
  }
  // Never derive generated content from a broken chain.
  if (problems?.length) return;
  const rendered = stage.id === "idea" ? draft : renderGenerated(draft, model, expectations, messages);
  if (stage.id !== "idea" && clearGenerated(rendered) !== draft) {
    throw Object.assign(new Idea2GoError("IDEA2GO-VALIDATION-002",
      `Invalid generated markers in ${stage.artifact}.`), { reason: "generated" });
  }
  if (generated && rendered !== content) {
    throw new Idea2GoError("IDEA2GO-TRACE-005", `${stage.artifact} generated content does not match primary references.`);
  }
  return { draft, rendered, expectations, template, schema };
}
