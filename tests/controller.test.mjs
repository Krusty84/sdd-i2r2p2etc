import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { executeControlCommand } from "../common/plugin/runtime/controller.mjs";
import { readStatus } from "../common/plugin/runtime/status-store.mjs";
import { validateArtifact } from "../common/plugin/runtime/validator.mjs";
import {
  createInstalledProject,
  removeProject,
  VALID_IDEA_EN,
  VALID_IDEA_RU,
  VALID_IDEA_WITH_TWO_EXPECTATIONS_EN,
  VALID_REQUIREMENTS_EN,
  VALID_TASKS_EN,
  readJson,
  writeArtifact
} from "./helpers.mjs";

async function command(project, action) {
  return executeControlCommand({
    cwd: project.root,
    command: { action },
    pluginRoot: project.pluginRoot
  });
}

test("executes the complete deterministic happy path", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));

  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await command(project, "approve");
  assert.deepEqual(
    await readJson(path.join(project.root, ".agents", "TRACE.json")),
    { schemaVersion: 1, links: [] }
  );
  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await command(project, "approve");
  assert.deepEqual(
    await readJson(path.join(project.root, ".agents", "TRACE.json")),
    {
      schemaVersion: 1,
      links: [{ source: "EXP-001", target: "REQ-001" }]
    }
  );
  await writeArtifact(project.root, "TASKS.md", VALID_TASKS_EN);
  await command(project, "approve");
  assert.deepEqual(
    await readJson(path.join(project.root, ".agents", "TRACE.json")),
    {
      schemaVersion: 1,
      links: [
        { source: "EXP-001", target: "REQ-001" },
        { source: "REQ-001", target: "TASK-001" }
      ]
    }
  );
  const status = await readStatus(path.join(project.root, ".agents", "STATUS.json"), {
    pluginRoot: project.pluginRoot
  });

  assert.equal(status.revision, 3);
  assert.equal(status.currentStage, "tasks");
  assert.deepEqual(
    Object.fromEntries(Object.entries(status.stages).map(([id, value]) => [id, value.state])),
    { idea: "approved", requirements: "approved", tasks: "approved" }
  );
});

test("requires coverage of every expectation before approving requirements", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  const tracePath = path.join(project.root, ".agents", "TRACE.json");

  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_WITH_TWO_EXPECTATIONS_EN);
  await command(project, "approve");
  const ideaApproved = await readJson(statusPath);
  assert.equal(ideaApproved.stages.idea.state, "approved");
  assert.deepEqual(ideaApproved.stages.idea.registry.activeIds, ["EXP-001", "EXP-002"]);

  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  const statusBefore = await readFile(statusPath);
  const traceBefore = await readFile(tracePath);

  await assert.rejects(command(project, "approve"), error =>
    error.code === "IDEA2GO-TRACE-011" && error.message.includes("EXP-002")
  );

  assert.deepEqual(await readFile(statusPath), statusBefore);
  assert.deepEqual(await readFile(tracePath), traceBefore);
  assert.equal((await readJson(statusPath)).revision, ideaApproved.revision);

  await writeArtifact(
    project.root,
    "REQUIREMENTS.md",
    VALID_REQUIREMENTS_EN
      .replace("- EXP-001", "- EXP-001\n- EXP-002")
      .replace("| REQ-001 | EXP-001 |", "| REQ-001 | EXP-001, EXP-002 |")
  );
  await command(project, "approve");
  await writeArtifact(
    project.root,
    "TASKS.md",
    VALID_TASKS_EN
      .replace("- EXP-001", "- EXP-001\n- EXP-002")
      .replace("| TASK-001 | REQ-001 | EXP-001 |", "| TASK-001 | REQ-001 | EXP-001, EXP-002 |")
  );
  await command(project, "approve");

  const status = await readStatus(statusPath, { pluginRoot: project.pluginRoot });
  assert.equal(status.revision, 3);
  assert.deepEqual(
    Object.fromEntries(Object.entries(status.stages).map(([id, value]) => [id, value.state])),
    { idea: "approved", requirements: "approved", tasks: "approved" }
  );
  assert.deepEqual(await readJson(tracePath), {
    schemaVersion: 1,
    links: [
      { source: "EXP-001", target: "REQ-001" },
      { source: "EXP-002", target: "REQ-001" },
      { source: "REQ-001", target: "TASK-001" }
    ]
  });
});

test("guides the user through the next action in English", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));

  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  const reject = await command(project, "reject");
  assert.match(reject.message, /\$idea2go-idea/u);
  assert.match(reject.message, /\$idea2go-approve/u);
  assert.match(reject.message, /\$idea2go-reject/u);

  const approve = await command(project, "approve");
  assert.match(approve.message, /\$idea2go-requirements/u);
  assert.match(approve.message, /\$idea2go-approve/u);
  assert.match(approve.message, /\$idea2go-reject/u);
});

test("guides the user through approval decisions in Russian", async () => {
  const project = await createInstalledProject("ru");
  onTestFinished(() => removeProject(project.root));

  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_RU);
  const reject = await command(project, "reject");
  assert.match(reject.message, /Изучите результат/u);
  assert.match(reject.message, /\$idea2go-approve/u);
  assert.match(reject.message, /\$idea2go-reject/u);
});

test("parses and validates a localized Russian artifact without localized IDs", async () => {
  const project = await createInstalledProject("ru");
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_RU);
  const workflow = JSON.parse(
    await (await import("node:fs/promises")).readFile(
      path.join(project.pluginRoot, "workflow", "workflow.json"),
      "utf8"
    )
  );

  const result = await validateArtifact({
    projectRoot: project.root,
    pluginRoot: project.pluginRoot,
    workflow,
    stageId: "idea"
  });

  assert.equal(result.models.idea.expectations[0].id, "EXP-001");
});

test("state changes fail in bypass-permissions mode", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  await assert.rejects(
    executeControlCommand({
      cwd: project.root,
      command: { action: "approve" },
      permissionMode: "bypassPermissions",
      pluginRoot: project.pluginRoot
    }),
    error => error.code === "IDEA2GO-SECURITY-001"
  );
});

test("the next approval fails if an earlier artifact changes after approval", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await command(project, "approve");

  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  const approved = await readStatus(statusPath, { pluginRoot: project.pluginRoot });
  assert.deepEqual(approved.stages.idea.registry.activeIds, ["EXP-001"]);
  assert.equal(approved.stages.idea.registry.maxIssued, 1);

  await writeArtifact(
    project.root,
    "IDEA.md",
    VALID_IDEA_EN.replace("Keep planning artifacts", "Keep all planning artifacts")
  );

  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await assert.rejects(command(project, "approve"), error =>
    error.code === "IDEA2GO-TRACE-008"
  );

  const after = await readStatus(statusPath, { pluginRoot: project.pluginRoot });
  assert.equal(after.revision, 1);
  assert.equal(after.stages.idea.state, "approved");
  assert.doesNotMatch(await readFile(statusPath, "utf8"), /"review"/);
});

test("reject keeps the stage in draft without changing approved links", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const tracePath = path.join(project.root, ".agents", "TRACE.json");

  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await command(project, "approve");
  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await command(project, "reject");

  assert.deepEqual(await readJson(tracePath), { schemaVersion: 1, links: [] });

  await command(project, "approve");
  await writeArtifact(project.root, "TASKS.md", VALID_TASKS_EN);
  await command(project, "reject");

  assert.deepEqual(await readJson(tracePath), {
    schemaVersion: 1,
    links: [{ source: "EXP-001", target: "REQ-001" }]
  });
});

test("approval rejects a TRACE.json that disagrees with artifacts", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await command(project, "approve");
  await writeFile(
    path.join(project.root, ".agents", "TRACE.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      links: [{ source: "EXP-001", target: "REQ-001" }]
    }, null, 2)}\n`,
    "utf8"
  );

  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await assert.rejects(command(project, "approve"), error =>
    error.code === "IDEA2GO-TRACE-010"
  );
});
