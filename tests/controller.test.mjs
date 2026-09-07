import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

const stages = [
  { id: "idea", prefix: "EXP", content: VALID_IDEA_EN },
  { id: "requirements", prefix: "REQ", content: VALID_REQUIREMENTS_EN },
  { id: "tasks", prefix: "TASK", content: VALID_TASKS_EN }
];

function artifactWithIds(stage, ids, approvedIds = {}) {
  let content = stage.content;
  for (const [prefix, references] of Object.entries(approvedIds)) {
    content = content
      .replaceAll(`- ${prefix}-001`, references.map(id => `- ${id}`).join("\n"))
      .replaceAll(`| ${prefix}-001 |`, `| ${references.join(", ")} |`);
  }
  const record = content.match(/^### [\s\S]*?(?=^## )/mu)[0];
  content = content.replace(record, ids.map(id =>
    record.replaceAll(`${stage.prefix}-001`, id)
  ).join(""));
  const row = content.match(new RegExp(`^\\| ${stage.prefix}-001 \\|.*$`, "mu"))?.[0];
  if (row) {
    content = content.replace(row, ids.map(id => row.replace(`${stage.prefix}-001`, id)).join("\n"));
  }
  return content;
}

for (const target of stages) {
  for (const [removed, original, remaining] of [
    ["first", ["001", "002"], ["002"]],
    ["middle", ["001", "002", "003"], ["001", "003"]]
  ]) {
    for (const reject of [false, true]) {
      test(`${target.prefix}: approves deletion of the ${removed} draft record ${reject ? "after reject" : "without reject"}`, async () => {
        const project = await createInstalledProject();
        onTestFinished(() => removeProject(project.root));
        const statusPath = path.join(project.root, ".agents", "STATUS.json");
        const tracePath = path.join(project.root, ".agents", "TRACE.json");
        const approvedIds = {};
        const documents = {};
        const links = [];

        for (const stage of stages) {
          const filename = `${stage.id.toUpperCase()}.md`;
          const ids = (stage === target ? remaining : ["001", "002"])
            .map(number => `${stage.prefix}-${number}`);
          if (stage === target) {
            await writeArtifact(project.root, filename, artifactWithIds(
              stage, original.map(number => `${stage.prefix}-${number}`), approvedIds
            ));
            if (reject) {
              const before = await readJson(statusPath);
              const traceBefore = await readFile(tracePath);
              await command(project, "reject");
              const after = await readJson(statusPath);
              assert.equal(after.revision, before.revision + 1);
              assert.deepEqual(after.stages, before.stages);
              assert.deepEqual(await readFile(tracePath), traceBefore);
            }
          }

          documents[filename] = artifactWithIds(stage, ids, approvedIds);
          await writeArtifact(project.root, filename, documents[filename]);
          const before = await readJson(statusPath);
          await command(project, "approve");
          const after = await readStatus(statusPath, { pluginRoot: project.pluginRoot });
          assert.equal(after.schemaVersion, 1);
          assert.equal(after.revision, before.revision + 1);
          assert.equal(after.stages[stage.id].state, "approved");
          assert.deepEqual(after.stages[stage.id].registry, {
            maxIssued: Number(ids.at(-1).split("-")[1]),
            activeIds: ids,
            retiredIds: [],
            approvalDigest: createHash("sha256").update(documents[filename]).digest("hex")
          });
          for (const [name, content] of Object.entries(documents)) {
            assert.equal(await readFile(path.join(project.root, "docs", name), "utf8"), content);
          }

          const sources = stage.id === "requirements" ? approvedIds.EXP
            : stage.id === "tasks" ? approvedIds.REQ : [];
          for (const source of sources) {
            for (const id of ids) links.push({ source, target: id });
          }
          links.sort((left, right) => left.source.localeCompare(right.source) || left.target.localeCompare(right.target));
          assert.deepEqual(await readJson(tracePath), { schemaVersion: 1, links });
          approvedIds[stage.prefix] = ids;
        }
      });
    }
  }
}

for (const target of stages) {
  for (const [name, suffixes, registry, code] of [
    ["duplicate IDs", ["001", "001"], null, "IDEA2GO-TRACE-001"],
    ["numeric duplicate IDs", ["001", "0001"], null, "IDEA2GO-STATE-003"],
    ["malformed ID", ["01"], null, "IDEA2GO-VALIDATION-002"],
    ["zero ID", ["000"], null, "IDEA2GO-TRACE-007"],
    ["unsafe ID", ["9007199254740992"], null, "IDEA2GO-STATE-003"],
    ["retired ID reuse", ["001", "002"], { maxIssued: 2, activeIds: ["002"], retiredIds: ["001"] }, "IDEA2GO-TRACE-006"],
    ["filling a registry gap", ["002", "003"], { maxIssued: 4, activeIds: ["002"], retiredIds: ["001", "004"] }, "IDEA2GO-TRACE-007"]
  ]) {
    test(`${target.prefix}: ${name} leaves STATUS and TRACE byte-identical`, async () => {
      const project = await createInstalledProject();
      onTestFinished(() => removeProject(project.root));
      const statusPath = path.join(project.root, ".agents", "STATUS.json");
      const tracePath = path.join(project.root, ".agents", "TRACE.json");
      const approvedIds = {};
      for (const stage of stages) {
        const ids = (stage === target ? suffixes : ["001", "002"])
          .map(number => `${stage.prefix}-${number}`);
        await writeArtifact(project.root, `${stage.id.toUpperCase()}.md`, artifactWithIds(stage, ids, approvedIds));
        if (stage === target) break;
        await command(project, "approve");
        approvedIds[stage.prefix] = ids;
      }
      const saved = await readJson(statusPath);
      if (registry) {
        saved.stages[target.id].registry = {
          maxIssued: registry.maxIssued,
          activeIds: registry.activeIds.map(number => `${target.prefix}-${number}`),
          retiredIds: registry.retiredIds.map(number => `${target.prefix}-${number}`),
          approvalDigest: "a".repeat(64)
        };
      }
      // Noncanonical whitespace detects a rollback that rewrites identical JSON data.
      await writeFile(statusPath, JSON.stringify(saved) + "\n\n");
      await writeFile(tracePath, JSON.stringify(await readJson(tracePath)) + "\n\n");
      const statusBefore = await readFile(statusPath);
      const traceBefore = await readFile(tracePath);
      await assert.rejects(command(project, "approve"), error => error.code === code);
      assert.deepEqual(await readFile(statusPath), statusBefore);
      assert.deepEqual(await readFile(tracePath), traceBefore);
    });
  }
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
  const statusBefore = await readFile(statusPath);
  const tracePath = path.join(project.root, ".agents", "TRACE.json");
  const traceBefore = await readFile(tracePath);
  await assert.rejects(command(project, "approve"), error =>
    error.code === "IDEA2GO-TRACE-008"
  );

  assert.deepEqual(await readFile(statusPath), statusBefore);
  assert.deepEqual(await readFile(tracePath), traceBefore);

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
