/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { Idea2GoError } from "../errors.mjs";
import { assertRegistryIntegrity } from "../traceability/identity-registry.mjs";
import { assertSchema } from "../validation/schema-validator.mjs";

// The runtime tree is installed at <project>/.agents/idea2go/core/storage/.
export const PLUGIN_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

async function readJson(filePath, parseCode, raw) {
  try {
    raw ??= await readFile(filePath, "utf8");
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
  const workflowPath = path.join(pluginRoot, "core", "workflow", "workflow.json");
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

  if (stageIds.join(",") !== "idea,requirements,tasks" || prefixes.join(",") !== "EXP,REQ,TASK" ||
      new Set(workflow.stages.map(stage => stage.artifact)).size !== stageIds.length ||
      workflow.states.length !== 3 || !["approved", "draft", "locked"].every(state => workflow.states.includes(state))) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Invalid workflow order, prefixes, states or artifact paths.");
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
  if (!Number.isSafeInteger(status.revision)) {
    throw new Idea2GoError("IDEA2GO-STATE-003", "Invalid STATUS.json revision.");
  }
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
  if (status.revision < currentIndex + Number(currentState === "approved")) {
    throw new Idea2GoError("IDEA2GO-STATE-003", "Revision is below the number of approved stages.");
  }

  if (currentState !== "draft" && !(finalStage && currentState === "approved")) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-003",
      `Invalid current stage state: ${status.currentStage}.${currentState}`
    );
  }
}

export async function readStatus(statusPath, { pluginRoot = PLUGIN_ROOT, workflow, raw } = {}) {
  const [status, schema, resolvedWorkflow] = await Promise.all([
    readJson(statusPath, "IDEA2GO-STATE-003", raw),
    loadStatusSchema(pluginRoot),
    workflow ? Promise.resolve(workflow) : loadWorkflow(pluginRoot)
  ]);

  assertSchema(status, schema, "IDEA2GO-STATE-003");
  assertStatusMatchesWorkflow(status, resolvedWorkflow);
  return status;
}

// Reads and validates <project>/.agents/config.json. The original two keys
// (locale, webSearch) remain required; activeAgent and agents are optional so
// every existing installed project keeps working unchanged.
export async function readProjectConfig(projectRoot) {
  const config = await readJson(path.join(projectRoot, ".agents", "config.json"), "IDEA2GO-INTERNAL-003");

  if (!config || typeof config !== "object" || Array.isArray(config) ||
      !["en", "ru"].includes(config.locale) ||
      !["idea", "requirements", "tasks"].every(stage => typeof config.webSearch?.[stage] === "boolean")) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Unsupported .agents/config.json.");
  }
  const allowedKeys = new Set(["locale", "webSearch", "activeAgent", "agents"]);
  for (const key of Object.keys(config)) {
    if (!allowedKeys.has(key)) {
      throw new Idea2GoError("IDEA2GO-INTERNAL-003", `Unknown key in .agents/config.json: ${key}`);
    }
  }
  if (config.activeAgent !== undefined &&
      (typeof config.activeAgent !== "string" || !/^[a-z][a-z0-9-]*$/u.test(config.activeAgent))) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Invalid activeAgent in .agents/config.json.");
  }
  if (config.agents !== undefined) {
    if (typeof config.agents !== "object" || config.agents === null || Array.isArray(config.agents) ||
        Object.values(config.agents).some(section =>
          typeof section !== "object" || section === null || Array.isArray(section))) {
      throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Invalid agents section in .agents/config.json.");
    }
    // Migration: contextWindowTokens sized the restored dialogue before the
    // agent took over its own context window. The key is obsolete; strip it
    // so an older configuration keeps validating (adapters reject unknown
    // keys) and stays valid until the next config write persists the change.
    for (const section of Object.values(config.agents)) {
      delete section.contextWindowTokens;
    }
  }
  return config;
}

export async function loadRuntimeMessages(projectRoot, pluginRoot = PLUGIN_ROOT) {
  const [config, messages] = await Promise.all([
    readProjectConfig(projectRoot),
    readJson(path.join(pluginRoot, "messages", "messages.json"), "IDEA2GO-INTERNAL-003")
  ]);

  if (!messages?.locale) {
    throw new Idea2GoError("IDEA2GO-STATE-003", "Missing locale in messages.json.");
  }
  if (messages.locale !== config.locale ||
      !["requirementsTable", "tasksTable", "taskExpectations"].every(key => typeof messages[key] === "string" && messages[key])) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", "Unsupported .agents/config.json.");
  }

  return messages;
}
