/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";
import { clearGenerated, renderGenerated, validateTraceability } from "../traceability/traceability.mjs";
import { parseIdea, parseRequirements, parseTasks } from "./artifact-parser.mjs";
import { assertSchema } from "./schema-validator.mjs";

export function validateDocument({ models, messages, problems }, stage, content, template, schema, generated) {
  const draft = generated && stage.id !== "idea" ? clearGenerated(content) : content;
  const parse = { idea: parseIdea, requirements: parseRequirements, tasks: parseTasks }[stage.id];
  const model = parse(draft, template);
  assertSchema(model, schema, "IDEA2GO-VALIDATION-002");
  models[stage.id] = model;
  // Still check local structure after an earlier failure, but never derive from a broken chain.
  if (problems?.length) return;
  const expectations = validateTraceability({ requirements: null, ...models });
  const rendered = stage.id === "idea" ? draft : renderGenerated(draft, model, expectations, messages);
  if (stage.id !== "idea" && clearGenerated(rendered) !== draft) {
    throw new Idea2GoError("IDEA2GO-VALIDATION-002", `Invalid generated markers in ${stage.artifact}.`);
  }
  if (generated && rendered !== content) {
    throw new Idea2GoError("IDEA2GO-TRACE-005", `${stage.artifact} generated content does not match primary references.`);
  }
  return { draft, rendered, expectations, template, schema };
}
