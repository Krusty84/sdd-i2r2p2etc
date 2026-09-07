import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { executeControlCommand } from "../common/plugin/runtime/controller.mjs";
import {
  loadWorkflow,
  readStatus,
  writeStatusAtomic
} from "../common/plugin/runtime/status-store.mjs";
import { createInstalledProject, removeProject } from "./helpers.mjs";

test("reads existing v1 registries and sparse registries without rewriting STATUS", async () => {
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

test("rejects unknown schema versions and missing stages", async () => {
  for (const mutation of [
    value => { value.schemaVersion = 2; },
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

test("writes STATUS.json atomically and increments revision exactly once", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  const workflow = await loadWorkflow(project.pluginRoot);
  const current = await readStatus(statusPath, { pluginRoot: project.pluginRoot, workflow });
  const next = structuredClone(current);
  next.revision += 1;

  await writeStatusAtomic(statusPath, next, {
    expectedRevision: current.revision,
    pluginRoot: project.pluginRoot,
    workflow
  });

  const saved = await readStatus(statusPath, { pluginRoot: project.pluginRoot, workflow });
  assert.equal(saved.revision, 1);
  assert.equal(saved.stages.idea.state, "draft");
  await assert.rejects(readFile(`${statusPath}.tmp`, "utf8"), { code: "ENOENT" });

  const invalid = structuredClone(saved);
  invalid.revision += 2;
  const before = await readFile(statusPath, "utf8");

  await assert.rejects(
    writeStatusAtomic(statusPath, invalid, {
      expectedRevision: saved.revision,
      pluginRoot: project.pluginRoot,
      workflow
    }),
    error => error.code === "IDEA2GO-STATE-004"
  );
  assert.equal(await readFile(statusPath, "utf8"), before);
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
