/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { executeControlCommand } from "../../core/workflow/controller.mjs";
import { readStatus } from "../../core/storage/status-store.mjs";
import { clearGenerated } from "../../core/traceability/traceability.mjs";
import { validateExistingArtifacts } from "../../core/validation/standalone-validator.mjs";
import { readProject } from "../../core/validation/validator.mjs";
import {
  createInstalledProject,
  removeProject,
  VALID_IDEA_EN,
  VALID_IDEA_RU,
  VALID_IDEA_WITH_TWO_EXPECTATIONS_EN,
  VALID_REQUIREMENTS_EN,
  VALID_REQUIREMENTS_RU,
  VALID_TASKS_EN,
  VALID_TASKS_RU,
  readJson,
  writeArtifact
} from "../helpers.mjs";

async function command(project, action, stageId) {
  return executeControlCommand({
    cwd: project.root,
    command: { action, stageId },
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
      .replaceAll(`- ${prefix}-001`, references.map(id => `- ${id}`).join("\n"));
  }
  const record = content.match(/^### [\s\S]*?(?=^## )/mu)[0];
  content = content.replace(record, ids.map(id =>
    record.replaceAll(`${stage.prefix}-001`, id)
  ).join(""));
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
              const traceBefore = await readJson(tracePath);
              await command(project, "reject");
              const after = await readJson(statusPath);
              assert.equal(after.revision, before.revision + 1);
              assert.deepEqual(after.stages, before.stages);
              assert.deepEqual(await readJson(tracePath), { ...traceBefore, revision: after.revision });
            }
          }

          documents[filename] = artifactWithIds(stage, ids, approvedIds);
          await writeArtifact(project.root, filename, documents[filename]);
          const before = await readJson(statusPath);
          await command(project, "approve");
          const after = await readStatus(statusPath, { pluginRoot: project.pluginRoot });
          const rendered = await readFile(path.join(project.root, "docs", filename), "utf8");
          assert.equal(clearGenerated(rendered), documents[filename]);
          documents[filename] = rendered;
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
          assert.deepEqual(await readJson(tracePath), { revision: after.revision, links });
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
          approvalDigest: null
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
    { revision: 1, links: [] }
  );
  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await command(project, "approve");
  assert.deepEqual(
    await readJson(path.join(project.root, ".agents", "TRACE.json")),
    {
      revision: 2,
      links: [{ source: "EXP-001", target: "REQ-001" }]
    }
  );
  await writeArtifact(project.root, "TASKS.md", VALID_TASKS_EN);
  await command(project, "approve");
  assert.deepEqual(
    await readJson(path.join(project.root, ".agents", "TRACE.json")),
    {
      revision: 3,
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
  );
  await command(project, "approve");
  await writeArtifact(project.root, "TASKS.md", VALID_TASKS_EN);
  await command(project, "approve");

  const status = await readStatus(statusPath, { pluginRoot: project.pluginRoot });
  assert.equal(status.revision, 3);
  assert.deepEqual(
    Object.fromEntries(Object.entries(status.stages).map(([id, value]) => [id, value.state])),
    { idea: "approved", requirements: "approved", tasks: "approved" }
  );
  assert.deepEqual(await readJson(tracePath), {
    revision: 3,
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
  assert.match(reject.message, /idea2go start/u);
  assert.match(reject.message, /docs\/IDEA\.md/u);
  assert.match(reject.message, /idea2go approve/u);
  assert.match(reject.message, /idea2go reject/u);

  const approve = await command(project, "approve");
  assert.match(approve.message, /idea2go start/u);
  assert.match(approve.message, /docs\/REQUIREMENTS\.md/u);
  assert.match(approve.message, /idea2go approve/u);
  assert.match(approve.message, /idea2go reject/u);
});

test("guides the user through approval decisions in Russian", async () => {
  const project = await createInstalledProject("ru");
  onTestFinished(() => removeProject(project.root));

  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_RU);
  const reject = await command(project, "reject");
  assert.match(reject.message, /Изучите результат/u);
  assert.match(reject.message, /idea2go approve/u);
  assert.match(reject.message, /idea2go reject/u);
});

test("parses and validates a localized Russian artifact without localized IDs", async () => {
  const project = await createInstalledProject("ru");
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_RU);
  const result = await readProject(project.root);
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
    VALID_IDEA_EN.replace("Developers and reviewers.", "Developers, reviewers, and auditors.")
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

  assert.deepEqual(await readJson(tracePath), { revision: 2, links: [] });

  await command(project, "approve");
  await writeArtifact(project.root, "TASKS.md", VALID_TASKS_EN);
  await command(project, "reject");

  assert.deepEqual(await readJson(tracePath), {
    revision: 4,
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
      revision: 1,
      links: [{ source: "EXP-001", target: "REQ-001" }]
    }, null, 2)}\n`,
    "utf8"
  );

  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await assert.rejects(command(project, "approve"), error =>
    error.code === "IDEA2GO-TRACE-010"
  );
});

async function approvedProject(count = 3, locale = "en") {
  const project = await createInstalledProject(locale);
  onTestFinished(() => removeProject(project.root));
  const contents = locale === "en"
    ? [VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN]
    : [VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU];
  for (const [index, stage] of stages.entries()) {
    await writeArtifact(project.root, `${stage.id.toUpperCase()}.md`, contents[index]);
    if (index < count) await command(project, "approve");
  }
  return project;
}

async function snapshot(project) {
  const files = [".agents/STATUS.json", ".agents/TRACE.json", ...stages.map(stage => `docs/${stage.id.toUpperCase()}.md`)];
  return Object.fromEntries(await Promise.all(files.map(async file => [
    file, await readFile(path.join(project.root, file))
  ])));
}

async function assertCommandUnchanged(project, action, stageId, code) {
  const before = await snapshot(project);
  await assert.rejects(command(project, action, stageId), error => error.code === code);
  assert.deepEqual(await snapshot(project), before);
  await assert.rejects(access(path.join(project.root, ".agents/TRANSACTION.json")), { code: "ENOENT" });
}

for (const count of [1, 2, 3]) {
  for (const [targetIndex, target] of stages.slice(0, count).entries()) {
    test(`reopens approved ${target.id} after ${count} approvals and completes again`, async () => {
      const project = await approvedProject(count);
      const before = await snapshot(project);
      const saved = JSON.parse(before[".agents/STATUS.json"]);
      const originalTrace = JSON.parse(before[".agents/TRACE.json"]);
      const result = await executeControlCommand({
        cwd: project.root, pluginRoot: project.pluginRoot,
        command: { action: "reopen", stageId: target.id }
      });
      const next = await readStatus(path.join(project.root, ".agents/STATUS.json"), { pluginRoot: project.pluginRoot });
      assert.equal(next.currentStage, target.id);
      assert.equal(next.revision, saved.revision + 1);
      assert.match(result.message, new RegExp(`Stage '${target.id}' reopened`));
      assert.match(result.message, /idea2go start/u);
      assert.match(result.message, new RegExp(`docs/${target.id.toUpperCase()}\\.md`, "u"));
      assert.match(result.message, /Author text preserved/);
      for (const stage of stages.slice(targetIndex + 1)) assert.ok(result.message.includes(stage.id));
      if (target.id === "tasks") assert.match(result.message, /no subsequent stages/);
      const after = await snapshot(project);
      for (const [index, stage] of stages.entries()) {
        const file = `docs/${stage.id.toUpperCase()}.md`;
        assert.deepEqual(after[file], index < targetIndex ? before[file] : Buffer.from(stage.content));
        assert.deepEqual(next.stages[stage.id], index < targetIndex ? saved.stages[stage.id] : {
          ...saved.stages[stage.id], state: index === targetIndex ? "draft" : "locked",
          registry: { ...saved.stages[stage.id].registry, approvalDigest: null }
        });
      }
      const keptPrefixes = stages.slice(0, targetIndex).map(stage => `${stage.prefix}-`);
      assert.deepEqual(JSON.parse(after[".agents/TRACE.json"]).links, originalTrace.links.filter(link =>
        [link.source, link.target].every(id => keptPrefixes.some(prefix => id.startsWith(prefix)))
      ));
      // Write protection moved from hook checks to the orchestrator's save
      // path: only the reopened stage's artifact may be saved by an agent.
      // The mock-agent integration tests verify the guard end to end.
      for (const stage of stages.slice(targetIndex)) await command(project, "approve");
      const completed = await readStatus(path.join(project.root, ".agents/STATUS.json"), { pluginRoot: project.pluginRoot });
      assert.equal(completed.revision, count + 1 + stages.length - targetIndex);
      assert.ok(stages.every(stage => completed.stages[stage.id].state === "approved"));
      assert.deepEqual((await readJson(path.join(project.root, ".agents/TRACE.json"))).links, [
        { source: "EXP-001", target: "REQ-001" }, { source: "REQ-001", target: "TASK-001" }
      ]);
    });
  }
}

test("reapproval retires removed IDs, rejects stale tasks, and preserves history on earlier reopening", async () => {
  const project = await approvedProject();
  await command(project, "reopen", "requirements");
  // Add REQ-003 while preserving REQ-001; filling skipped numbers later stays forbidden.
  await writeArtifact(project.root, "REQUIREMENTS.md", artifactWithIds(stages[1], ["REQ-001", "REQ-003"]));
  await command(project, "approve");
  await writeArtifact(project.root, "TASKS.md", artifactWithIds(stages[2], ["TASK-001", "TASK-003"], { REQ: ["REQ-001", "REQ-003"] }));
  await command(project, "approve");
  await command(project, "reopen", "requirements");
  await writeArtifact(project.root, "REQUIREMENTS.md", artifactWithIds(stages[1], ["REQ-003", "REQ-005"]));
  const beforeEditing = await readJson(path.join(project.root, ".agents/STATUS.json"));
  await command(project, "reject");
  assert.deepEqual((await readJson(path.join(project.root, ".agents/STATUS.json"))).stages.requirements.registry,
    beforeEditing.stages.requirements.registry, "draft edits and plain reject do not register IDs");
  const warning = await command(project, "approve");
  assert.match(warning.message, /Warning.*TASKS.md.*REQ-001/u);
  const approved = await readJson(path.join(project.root, ".agents/STATUS.json"));
  assert.deepEqual(approved.stages.requirements.registry.activeIds, ["REQ-003", "REQ-005"]);
  assert.deepEqual(approved.stages.requirements.registry.retiredIds, ["REQ-001"]);
  assert.equal(approved.stages.requirements.registry.maxIssued, 5);
  const beforeStandalone = await snapshot(project);
  await assert.rejects(validateExistingArtifacts({ cwd: project.root, pluginRoot: project.pluginRoot }),
    error => error.code === "IDEA2GO-TRACE-003");
  assert.deepEqual(await snapshot(project), beforeStandalone);
  await assertCommandUnchanged(project, "approve", undefined, "IDEA2GO-TRACE-003");
  await writeArtifact(project.root, "TASKS.md", artifactWithIds(stages[2], ["TASK-003", "TASK-005"], { REQ: ["REQ-003", "REQ-005"] }));
  await command(project, "approve");
  const complete = await snapshot(project);
  const history = JSON.parse(complete[".agents/STATUS.json"]);
  assert.deepEqual(history.stages.tasks.registry.retiredIds, ["TASK-001"]);
  await command(project, "reopen", "requirements");
  for (const [ids, code] of [
    [["REQ-001", "REQ-003", "REQ-005"], "IDEA2GO-TRACE-006"],
    [["REQ-002", "REQ-003", "REQ-005"], "IDEA2GO-TRACE-007"]
  ]) {
    await writeArtifact(project.root, "REQUIREMENTS.md", artifactWithIds(stages[1], ids));
    await assertCommandUnchanged(project, "approve", undefined, code);
  }
  await writeArtifact(project.root, "REQUIREMENTS.md", "unfinished requirements");
  await command(project, "reopen", "idea");
  const earlier = await readStatus(path.join(project.root, ".agents/STATUS.json"), { pluginRoot: project.pluginRoot });
  for (const stage of stages) {
    assert.deepEqual(earlier.stages[stage.id].registry, { ...history.stages[stage.id].registry, approvalDigest: null });
  }
  assert.equal(earlier.currentStage, "idea");
  assert.deepEqual((await readJson(path.join(project.root, ".agents/TRACE.json"))).links, []);
  await command(project, "approve");
  await writeArtifact(project.root, "REQUIREMENTS.md", clearGenerated(complete["docs/REQUIREMENTS.md"].toString()));
  await command(project, "approve");
  await writeArtifact(project.root, "TASKS.md", artifactWithIds(stages[2], ["TASK-001", "TASK-003", "TASK-005"], { REQ: ["REQ-003", "REQ-005"] }));
  await assertCommandUnchanged(project, "approve", undefined, "IDEA2GO-TRACE-006");
  await writeArtifact(project.root, "TASKS.md", clearGenerated(complete["docs/TASKS.md"].toString()));
  await command(project, "approve");
  assert.deepEqual((await readJson(path.join(project.root, ".agents/TRACE.json"))).links, JSON.parse(complete[".agents/TRACE.json"]).links);
});

test("a missing end marker cannot erase text in the next task", () => {
  const start = "<!-- IDEA2GO:EXPECTATIONS:START -->\n";
  const text = start + "author text\n### TASK-002 — Next\n" + start + "<!-- IDEA2GO:EXPECTATIONS:END -->";
  assert.equal(clearGenerated(text), text);
});

test("reopening also clears paired blocks in saved draft and locked documents", async () => {
  const project = await approvedProject(1);
  const original = await snapshot(project);
  for (const file of ["REQUIREMENTS.md", "TASKS.md"]) {
    const text = original[`docs/${file}`].toString().replaceAll(":START -->\n", ":START -->\nstale\n");
    await writeArtifact(project.root, file, text);
  }
  const before = await snapshot(project);
  await command(project, "reject");
  const rejected = await snapshot(project);
  await command(project, "reopen", "idea");
  const reopened = await snapshot(project);
  for (const file of ["docs/REQUIREMENTS.md", "docs/TASKS.md"]) {
    assert.deepEqual(rejected[file], before[file]);
    assert.deepEqual(reopened[file], original[file]);
  }
});

for (const count of [1, 2]) {
  test(`reopening ignores unfinished draft and locked artifacts after ${count} approvals`, async () => {
    const project = await approvedProject(count);
    for (const stage of stages.slice(count)) await writeArtifact(project.root, `${stage.id.toUpperCase()}.md`, "unfinished <placeholder>\r\n");
    const before = await snapshot(project);
    await command(project, "reopen", "idea");
    const after = await snapshot(project);
    for (const stage of stages) {
      const file = `docs/${stage.id.toUpperCase()}.md`;
      assert.equal(after[file].toString(), clearGenerated(before[file].toString()));
    }
    assert.equal(JSON.parse(after[".agents/STATUS.json"]).currentStage, "idea");
  });
}

for (const target of stages) {
  for (const changed of stages) {
    test(`reopening ${target.id} refuses externally changed approved ${changed.id}`, async () => {
      const project = await approvedProject();
      await appendFile(path.join(project.root, "docs", `${changed.id.toUpperCase()}.md`), "\n");
      await assertCommandUnchanged(project, "reopen", target.id, "IDEA2GO-TRACE-008");
    });
  }
}

for (const [name, mutate, code] of [
  ["invalid approved content", async project => writeArtifact(project.root, "TASKS.md", "unfinished"), "IDEA2GO-VALIDATION-002"],
  ["missing trace links", async project => writeFile(path.join(project.root, ".agents/TRACE.json"), '{"revision":3,"links":[]}\n\n'), "IDEA2GO-TRACE-010"],
  ["extra trace links", async project => {
    const file = path.join(project.root, ".agents/TRACE.json");
    const trace = await readJson(file);
    trace.links.push({ source: "EXP-001", target: "REQ-999" });
    await writeFile(file, JSON.stringify(trace));
  }, "IDEA2GO-TRACE-010"]
]) {
  test(`reopening refuses ${name} without changing files`, async () => {
    const project = await approvedProject();
    await mutate(project);
    await assertCommandUnchanged(project, "reopen", "idea", code);
  });
}

for (const count of [0, 1, 2, 3]) {
  test(`reopening rejects non-approved and unknown stages after ${count} approvals`, async () => {
    const project = await approvedProject(count);
    for (const stageId of [...stages.slice(count).map(stage => stage.id), "architecture", "IDEA"]) {
      await assertCommandUnchanged(project, "reopen", stageId, "IDEA2GO-STATE-001");
    }
  });
}

test("bypass mode denies reopen before writing", async () => {
  const project = await approvedProject();
  const before = await snapshot(project);
  await assert.rejects(executeControlCommand({
    cwd: project.root, pluginRoot: project.pluginRoot,
    command: { action: "reopen", stageId: "requirements" }, permissionMode: "bypassPermissions"
  }), { code: "IDEA2GO-SECURITY-001" });
  assert.deepEqual(await snapshot(project), before);
});

test("reopening gives Russian guidance and names all subsequent approvals", async () => {
  const project = await approvedProject(3, "ru");
  const result = await command(project, "reopen", "idea");
  assert.match(result.message, /Этап 'idea' открыт для пересмотра/);
  assert.match(result.message, /повторного утверждения: requirements, tasks/);
  assert.match(result.message, /Авторский текст сохранён/);
  assert.match(result.message, /idea2go start/u);
});

// `idea2go <stage> approve|reject`: the named stage binds the decision.
for (const stageId of ["requirements", "tasks"]) {
  for (const action of ["approve", "reject"]) {
    test(`a named ${action} of the locked ${stageId} changes nothing`, async () => {
      const project = await approvedProject(0);
      await assertCommandUnchanged(project, action, stageId, "IDEA2GO-STATE-001");
    });
  }
}

test("a named approve decides only on the named stage and keeps every check", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await command(project, "approve");
  const statusPath = path.join(project.root, ".agents", "STATUS.json");

  // requirements is the draft stage. Its missing artifact still fails the validation.
  const files = [".agents/STATUS.json", ".agents/TRACE.json", "docs/IDEA.md"];
  const snapshot = () => Promise.all(files.map(file => readFile(path.join(project.root, file))));
  for (const [stageId, code] of [
    ["requirements", "IDEA2GO-VALIDATION-001"], ["idea", "IDEA2GO-STATE-001"], ["tasks", "IDEA2GO-STATE-001"]
  ]) {
    const before = await snapshot();
    await assert.rejects(command(project, "approve", stageId), error => error.code === code);
    assert.deepEqual(await snapshot(), before);
  }
  await assert.rejects(executeControlCommand({
    cwd: project.root, pluginRoot: project.pluginRoot, permissionMode: "bypassPermissions",
    command: { action: "approve", stageId: "requirements" }
  }), { code: "IDEA2GO-SECURITY-001" });

  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  const result = await command(project, "approve", "requirements");
  assert.match(result.message, /Stage 'requirements' approved/u);
  const status = await readStatus(statusPath, { pluginRoot: project.pluginRoot });
  assert.equal(status.revision, 2);
  assert.equal(status.currentStage, "tasks");
});

test("a named reject keeps a draft stage in draft", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const result = await command(project, "reject", "idea");
  assert.match(result.message, /Stage 'idea' remains in draft/u);
  const status = await readStatus(path.join(project.root, ".agents", "STATUS.json"), { pluginRoot: project.pluginRoot });
  assert.equal(status.revision, 1);
  assert.equal(status.stages.idea.state, "draft");
  assert.equal(status.currentStage, "idea");
});

for (const count of [1, 2, 3]) {
  for (const target of stages.slice(0, count)) {
    test(`a named reject reopens the approved ${target.id} like \`reject ${target.id}\``, async () => {
      const named = await approvedProject(count);
      const legacy = await approvedProject(count);
      const byName = await command(named, "reject", target.id);
      const byArgument = await command(legacy, "reopen", target.id);
      assert.match(byName.message, new RegExp(`Stage '${target.id}' reopened`));
      assert.equal(byName.message, byArgument.message);
      assert.deepEqual(await snapshot(named), await snapshot(legacy));
    });
  }
}

test("after the last approval a plain reject is still refused and a named one reopens", async () => {
  const project = await approvedProject();
  await assertCommandUnchanged(project, "reject", undefined, "IDEA2GO-STATE-001");
  const result = await command(project, "reject", "tasks");
  assert.match(result.message, /Stage 'tasks' reopened/u);
  const status = await readStatus(path.join(project.root, ".agents", "STATUS.json"), { pluginRoot: project.pluginRoot });
  assert.equal(status.currentStage, "tasks");
  assert.equal(status.stages.tasks.state, "draft");
});
