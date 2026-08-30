import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

import { parseIdea, parseRequirements, parseTasks } from "./artifact-parser.mjs";
import { Idea2GoError } from "./errors.mjs";
import { resolveProjectPath } from "./project-root.mjs";
import { assertSchema } from "./schema-validator.mjs";
import {
  buildTraceabilityGraph,
  buildTraceabilityLinks,
  validateTraceability
} from "./traceability.mjs";

async function readArtifact(projectRoot, relativePath) {
  let artifactPath;

  try {
    artifactPath = await resolveProjectPath(projectRoot, relativePath, { mustExist: true });
    return await readFile(artifactPath, "utf8");
  } catch (error) {
    if (error instanceof Idea2GoError) {
      throw error;
    }

    if (error?.code === "ENOENT") {
      throw new Idea2GoError(
        "IDEA2GO-VALIDATION-001",
        `Required artifact does not exist: ${relativePath}`
      );
    }

    throw error;
  }
}

async function readPluginText(pluginRoot, relativePath) {
  const absolute = path.resolve(pluginRoot, relativePath);
  const relative = path.relative(pluginRoot, absolute);

  if (relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-004", `Plugin path escapes its root: ${relativePath}`);
  }

  return readFile(absolute, "utf8");
}

async function parseStage({ projectRoot, pluginRoot, workflow, stageId }) {
  const stage = workflow.stages.find(item => item.id === stageId);

  if (!stage) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-004", `No validator for unknown stage ${stageId}.`);
  }

  const [content, template, schemaRaw] = await Promise.all([
    readArtifact(projectRoot, stage.artifact),
    readPluginText(pluginRoot, stage.template),
    readPluginText(pluginRoot, stage.schema)
  ]);

  let schema;
  try {
    schema = JSON.parse(schemaRaw);
  } catch (error) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-004", `Malformed artifact schema: ${error.message}`);
  }

  let model;
  switch (stage.entityPrefix) {
    case "EXP":
      model = parseIdea(content, template);
      break;
    case "REQ":
      model = parseRequirements(content, template);
      break;
    case "TASK":
      model = parseTasks(content, template);
      break;
    default:
      throw new Idea2GoError(
        "IDEA2GO-INTERNAL-004",
        `No artifact parser for entity prefix ${stage.entityPrefix}.`
      );
  }

  assertSchema(model, schema, "IDEA2GO-VALIDATION-002");
  return {
    model,
    digest: createHash("sha256").update(content, "utf8").digest("hex")
  };
}

export async function validateArtifact({ projectRoot, pluginRoot, workflow, stageId }) {
  const stageIndex = workflow.stages.findIndex(stage => stage.id === stageId);
  if (stageIndex === -1) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-004", `Unknown stage: ${stageId}`);
  }

  const models = {};
  const digests = {};
  const entityIds = {};
  for (let index = 0; index <= stageIndex; index += 1) {
    const id = workflow.stages[index].id;
    const parsed = await parseStage({ projectRoot, pluginRoot, workflow, stageId: id });
    models[id] = parsed.model;
    digests[id] = parsed.digest;
    const entities = Object.values(parsed.model).find(Array.isArray) ?? [];
    entityIds[id] = entities.map(entity => entity.id);
  }

  if (models.idea && !models.requirements) {
    validateTraceability({
      idea: models.idea,
      requirements: { requirements: [] }
    });
  }

  if (models.requirements) {
    validateTraceability({
      idea: models.idea,
      requirements: models.requirements,
      tasks: models.tasks ?? null
    });
  }

  return {
    models,
    digests,
    entityIds,
    links: buildTraceabilityLinks({
      requirements: models.requirements ?? null,
      tasks: models.tasks ?? null
    }),
    graph: models.tasks
      ? buildTraceabilityGraph({
          idea: models.idea,
          requirements: models.requirements,
          tasks: models.tasks
        })
      : null
  };
}
