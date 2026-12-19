/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { executeControlCommand } from "../../core/workflow/controller.mjs";
import {
  readProjectConfig, readStatus
} from "../../core/storage/status-store.mjs";
import { createInstalledProject, removeProject } from "../helpers.mjs";

test("reads contiguous and sparse registries without rewriting STATUS", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  const initial = JSON.parse(await readFile(statusPath, "utf8"));
  for (const [maxIssued, active, retired] of [
    [3, [2, 3], [1]],
    [8, [2, 8], [5]],
    [8, [2], [5]]
  ]) {
    const saved = structuredClone(initial);
    saved.currentStage = "tasks";
    saved.revision = 3;
    for (const [stage, prefix] of [["idea", "EXP"], ["requirements", "REQ"], ["tasks", "TASK"]]) {
      saved.stages[stage].state = "approved";
      saved.stages[stage].registry = {
        maxIssued,
        activeIds: active.map(number => `${prefix}-${String(number).padStart(3, "0")}`),
        retiredIds: retired.map(number => `${prefix}-${String(number).padStart(3, "0")}`),
        approvalDigest: "a".repeat(64)
      };
    }
    const bytes = JSON.stringify(saved) + "\n\n";
    await writeFile(statusPath, bytes);
    assert.deepEqual(await readStatus(statusPath, { pluginRoot: project.pluginRoot }), saved);
    assert.equal(await readFile(statusPath, "utf8"), bytes);
  }
});

test("rejects malformed STATUS.json", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  await writeFile(statusPath, "{not json", "utf8");

  await assert.rejects(
    readStatus(statusPath, { pluginRoot: project.pluginRoot }),
    error => error.code === "IDEA2GO-STATE-003"
  );
});

test("rejects missing revisions and invalid stages", async () => {
  for (const mutation of [
    value => { delete value.revision; },
    value => { delete value.stages.tasks; },
    value => { value.stages.idea.state = "review"; },
    value => { value.stages.idea.artifact = "docs/OTHER.md"; }
  ]) {
    const project = await createInstalledProject();
    onTestFinished(() => removeProject(project.root));
    const statusPath = path.join(project.root, ".agents", "STATUS.json");
    const value = JSON.parse(await readFile(statusPath, "utf8"));
    mutation(value);
    await writeFile(statusPath, JSON.stringify(value), "utf8");

    await assert.rejects(
      readStatus(statusPath, { pluginRoot: project.pluginRoot }),
      error => error.code === "IDEA2GO-STATE-003"
    );
  }
});

test("rejects unexpected fields in configuration and workflow", async () => {
  for (const file of ["config.json", "idea2go/core/workflow/workflow.json"]) {
    const project = await createInstalledProject();
    onTestFinished(() => removeProject(project.root));
    const target = path.join(project.root, ".agents", file);
    const data = JSON.parse(await readFile(target, "utf8"));
    await writeFile(target, JSON.stringify({ ...data, extra: true }));
    await assert.rejects(executeControlCommand({ cwd: project.root, command: { action: "reject" } }),
      { code: "IDEA2GO-INTERNAL-003" });
  }
});

test("reject advances both revisions exactly once without an artifact", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await executeControlCommand({ cwd: project.root, command: { action: "reject" } });
  for (const file of ["STATUS.json", "TRACE.json"]) {
    assert.equal(JSON.parse(await readFile(path.join(project.root, ".agents", file))).revision, 1);
  }
});

test("failed artifact validation leaves STATUS.json unchanged", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  const tracePath = path.join(project.root, ".agents", "TRACE.json");
  const before = await readFile(statusPath, "utf8");
  const traceBefore = await readFile(tracePath, "utf8");

  await assert.rejects(
    executeControlCommand({
      cwd: project.root,
      command: { action: "approve" },
      pluginRoot: project.pluginRoot
    }),
    error => error.code === "IDEA2GO-VALIDATION-001"
  );

  assert.equal(await readFile(statusPath, "utf8"), before);
  assert.equal(await readFile(tracePath, "utf8"), traceBefore);
});

test("unknown actions are rejected before artifact validation", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  await assert.rejects(
    executeControlCommand({
      cwd: project.root,
      command: { action: "unsupported" },
      pluginRoot: project.pluginRoot
    }),
    error => error.code === "IDEA2GO-STATE-001" && error.message.includes("Unknown action")
  );
});

test("an obsolete contextWindowTokens is removed from the configuration on read", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const configFile = path.join(project.root, ".agents", "config.json");
  const config = JSON.parse(await readFile(configFile, "utf8"));
  config.agents = {
    codex: { model: "gpt-5.5", timeoutMs: 600000, contextWindowTokens: 8000 },
    mock: { contextWindowTokens: 131072 }
  };
  await writeFile(configFile, JSON.stringify(config, null, 2) + "\n", "utf8");

  const loaded = await readProjectConfig(project.root);
  assert.equal("contextWindowTokens" in loaded.agents.codex, false,
    "the obsolete key is removed during the configuration migration");
  assert.equal("contextWindowTokens" in loaded.agents.mock, false);
  assert.deepEqual(loaded.agents.codex, { model: "gpt-5.5", timeoutMs: 600000 },
    "the other keys of the section survive");
  assert.equal(loaded.locale, config.locale, "the rest of the configuration is untouched");
});
