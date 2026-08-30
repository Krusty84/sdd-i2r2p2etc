import {
  open,
  readFile,
  rename,
  unlink
} from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "./errors.mjs";
import { assertRegistryIntegrity } from "./identity-registry.mjs";
import { assertSchema } from "./schema-validator.mjs";

export const PLUGIN_ROOT = path.dirname(import.meta.dir);

async function readJson(filePath, parseCode) {
  let raw;

  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    throw new Idea2GoError(parseCode, `Cannot read ${filePath}: ${error.message}`);
  }

  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Idea2GoError(parseCode, `Malformed JSON in ${filePath}: ${error.message}`);
  }
}

export async function loadWorkflow(pluginRoot = PLUGIN_ROOT) {
  const workflowPath = path.join(pluginRoot, "workflow", "workflow.json");
  const schemaPath = path.join(pluginRoot, "schemas", "workflow.schema.json");
  const [workflow, schema] = await Promise.all([
    readJson(workflowPath, "IDEA2GO-INTERNAL-003"),
    readJson(schemaPath, "IDEA2GO-INTERNAL-003")
  ]);

  assertSchema(workflow, schema, "IDEA2GO-INTERNAL-003");

  const stageIds = workflow.stages.map(stage => stage.id);
  const prefixes = workflow.stages.map(stage => stage.entityPrefix);

  if (new Set(stageIds).size !== stageIds.length) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Workflow stage IDs must be unique.");
  }

  if (new Set(prefixes).size !== prefixes.length) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Workflow entity prefixes must be unique.");
  }

  workflow.stages.forEach((stage, index) => {
    const expectedNext = workflow.stages[index + 1]?.id ?? null;
    if (stage.nextStage !== expectedNext) {
      throw new Idea2GoError(
        "IDEA2GO-INTERNAL-003",
        `Stage ${stage.id} must point to ${expectedNext ?? "null"}.`
      );
    }
  });

  return workflow;
}

export async function loadStatusSchema(pluginRoot = PLUGIN_ROOT) {
  return readJson(
    path.join(pluginRoot, "schemas", "status.schema.json"),
    "IDEA2GO-INTERNAL-003"
  );
}

export function assertStatusMatchesWorkflow(status, workflow) {
  const workflowIds = workflow.stages.map(stage => stage.id);
  const statusIds = Object.keys(status.stages);

  if (
    workflowIds.length !== statusIds.length ||
    workflowIds.some(stageId => !Object.hasOwn(status.stages, stageId))
  ) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-003",
      "STATUS.json stages do not match the declarative workflow."
    );
  }

  const currentIndex = workflowIds.indexOf(status.currentStage);
  if (currentIndex === -1) {
    throw new Idea2GoError("IDEA2GO-STATE-003", "STATUS.json currentStage is not in the workflow.");
  }

  for (let index = 0; index < workflowIds.length; index += 1) {
    const stageStatus = status.stages[workflowIds[index]];
    const workflowStage = workflow.stages[index];
    const state = stageStatus.state;
    assertRegistryIntegrity(stageStatus, workflowStage);

    if (stageStatus.artifact !== workflowStage.artifact) {
      throw new Idea2GoError(
        "IDEA2GO-STATE-003",
        `${workflowStage.id} artifact must be ${workflowStage.artifact}.`
      );
    }

    if (index < currentIndex && state !== "approved") {
      throw new Idea2GoError("IDEA2GO-STATE-003", "Stages before currentStage must be approved.");
    }

    if (index > currentIndex && state !== "locked") {
      throw new Idea2GoError("IDEA2GO-STATE-003", "Stages after currentStage must be locked.");
    }
  }

  const currentState = status.stages[status.currentStage].state;
  const finalStage = currentIndex === workflowIds.length - 1;

  if (currentState !== "draft" && !(finalStage && currentState === "approved")) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-003",
      `Invalid current stage state: ${status.currentStage}.${currentState}`
    );
  }
}

export async function readStatus(statusPath, { pluginRoot = PLUGIN_ROOT, workflow } = {}) {
  const [status, schema, resolvedWorkflow] = await Promise.all([
    readJson(statusPath, "IDEA2GO-STATE-003"),
    loadStatusSchema(pluginRoot),
    workflow ? Promise.resolve(workflow) : loadWorkflow(pluginRoot)
  ]);

  assertSchema(status, schema, "IDEA2GO-STATE-003");
  assertStatusMatchesWorkflow(status, resolvedWorkflow);
  return status;
}

export async function withStatusLock(statusPath, operation) {
  const lockPath = `${statusPath}.lock`;
  let handle;

  try {
    handle = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new Idea2GoError(
        "IDEA2GO-STATE-004",
        "Another Idea2Go state transition is already in progress."
      );
    }

    throw error;
  }

  try {
    return await operation();
  } finally {
    await handle.close();
    await unlink(lockPath).catch(() => {});
  }
}

export async function writeStatusAtomic(
  statusPath,
  nextStatus,
  { expectedRevision, pluginRoot = PLUGIN_ROOT, workflow } = {}
) {
  const resolvedWorkflow = workflow ?? await loadWorkflow(pluginRoot);
  const schema = await loadStatusSchema(pluginRoot);

  assertSchema(nextStatus, schema, "IDEA2GO-STATE-003");
  assertStatusMatchesWorkflow(nextStatus, resolvedWorkflow);

  const current = await readStatus(statusPath, {
    pluginRoot,
    workflow: resolvedWorkflow
  });

  if (current.revision !== expectedRevision) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-004",
      `STATUS.json revision changed from ${expectedRevision} to ${current.revision}.`
    );
  }

  if (nextStatus.revision !== expectedRevision + 1) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-004",
      "STATUS.json revision must increment exactly once."
    );
  }

  const tempPath = `${statusPath}.tmp`;
  const content = `${JSON.stringify(nextStatus, null, 2)}\n`;
  let tempHandle;

  try {
    tempHandle = await open(tempPath, "wx", 0o600);
    await tempHandle.writeFile(content, "utf8");
    await tempHandle.sync();
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  } finally {
    await tempHandle?.close();
  }

  try {
    await rename(tempPath, statusPath);
    if (process.platform !== "win32") {
      const directoryHandle = await open(path.dirname(statusPath), "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    }
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

export async function loadRuntimeMessages(projectRoot, pluginRoot = PLUGIN_ROOT) {
  const [config, messages] = await Promise.all([
    readJson(path.join(projectRoot, ".agents", "config.json"), "IDEA2GO-INTERNAL-003"),
    readJson(path.join(pluginRoot, "messages", "messages.json"), "IDEA2GO-INTERNAL-003")
  ]);

  if (config.schemaVersion !== 1 || !["en", "ru"].includes(config.locale)) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Unsupported .agents/config.json.");
  }

  return messages;
}
