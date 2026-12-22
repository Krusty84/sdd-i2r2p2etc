/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { executeControlCommand } from "../../core/workflow/controller.mjs";
import { digest } from "../../core/storage/project-root.mjs";
import { readValidationSnapshot } from "../../core/validation/standalone-validator.mjs";
import {
  createInstalledProject,
  removeProject,
  VALID_IDEA_EN,
  VALID_IDEA_WITH_TWO_EXPECTATIONS_EN,
  VALID_REQUIREMENTS_EN,
  VALID_TASKS_EN,
  VALID_IDEA_RU,
  VALID_REQUIREMENTS_RU,
  VALID_TASKS_RU,
  readJson,
  writeArtifact
} from "../helpers.mjs";

const approve = cwd => executeControlCommand({ cwd, command: { action: "approve" } });

test("VAL-01 checks every approved file once and keeps precise diagnostics", async () => {
  const project = await createInstalledProject();
  const { root } = project;
  onTestFinished(() => removeProject(root));
  const names = ["IDEA.md", "REQUIREMENTS.md", "TASKS.md"];
  const approved = [];
  for (const [i, draft] of [VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN].entries()) {
    await writeArtifact(root, names[i], draft);
    await approve(root);
    approved.push(await readFile(path.join(root, "docs", names[i]), "utf8"));
  }
  const errors = async () => (await readValidationSnapshot({ cwd: root })).issues.map(({ code, file }) => [code, file]);
  const changed = names.map(name => ["IDEA2GO-TRACE-008", "docs/" + name]);
  await writeArtifact(root, names[0], approved[0].replace("Teams lose", "Teams track"));
  await writeArtifact(root, names[1], approved[1].replace("shall change", "shall record"));
  const check = await runValidator(project, { args: ["check"] });
  assert.equal(check.code, 1);
  assert.equal(check.stdout, "");
  assert.match(check.stderr, /IDEA2GO-TRACE-008[\s\S]*docs\/IDEA.md: .*changed after approval[\s\S]*docs\/REQUIREMENTS.md: .*changed after approval/u);
  assert.deepEqual(await errors(), changed.slice(0, 2));
  await writeArtifact(root, names[2], approved[2].replace("Controller runtime", "Controller module"));
  assert.deepEqual(await errors(), changed);
  await writeArtifact(root, names[2], approved[2].replace("- REQ-001", "- REQ-001\n- REQ-099"));
  assert.deepEqual(await errors(), [...changed.slice(0, 2), ["IDEA2GO-TRACE-003", "docs/TASKS.md"]]);
  await writeArtifact(root, names[0], approved[0]);
  await writeArtifact(root, names[1], approved[1].replace("| REQ-001 | EXP-001 |", "| REQ-001 | EXP-099 |"));
  await writeArtifact(root, names[2], approved[2]);
  assert.deepEqual(await errors(), [["IDEA2GO-TRACE-005", "docs/REQUIREMENTS.md"]]);
});

test("VAL-02 locates fields and references in the correct occurrence of a repeated ID", async () => {
  const { root } = await createInstalledProject();
  onTestFinished(() => removeProject(root));
  for (const [file, draft, from, to, target] of [
    ["IDEA.md", VALID_IDEA_EN, "**Actor:**", "**Actors:**", "### EXP-001"],
    ["IDEA.md", VALID_IDEA_EN, "Reviewer", "<!-- empty -->", "**Actor:**"],
    ["REQUIREMENTS.md", VALID_REQUIREMENTS_EN, "- EXP-001", "- EXP-X", "- EXP-X"],
    ["TASKS.md", VALID_TASKS_EN, "- REQ-001", "- REQ-X", "- REQ-X"]
  ]) {
    const text = draft.replace(/^### [\s\S]*?(?=^## )/mu, block => block + block.replace(from, to));
    await writeArtifact(root, file, text);
    const { issues } = await readValidationSnapshot({ cwd: root });
    const issue = issues.find(item => item.file === "docs/" + file);
    assert.equal(issue.code, "IDEA2GO-VALIDATION-002");
    assert.equal(issue.line, text.split("\n").findLastIndex(line => line.startsWith(target)) + 1);
    if (target.startsWith("###")) {
      await writeArtifact(root, file, text.replace(from, to));
      const first = await readValidationSnapshot({ cwd: root });
      assert.equal(first.issues[0].line, text.split("\n").findIndex(line => line.startsWith(target)) + 1);
    }
    await writeArtifact(root, file, draft);
  }
});

for (const locale of ["en", "ru"]) {
  test(`${locale} builds and clears only generated Markdown in numeric ID order`, async () => {
    const project = await createInstalledProject(locale);
    onTestFinished(() => removeProject(project.root));
    const [idea, req, tasks] = locale === "en"
      ? [VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN]
      : [VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU];
    function twoRecords(content, prefix) {
      return content.replace(/^### [\s\S]*?(?=^## )/mu, record =>
        record.replace(`${prefix}-001`, `${prefix}-1000`) + record.replace(`${prefix}-001`, `${prefix}-999`)
      );
    }
    const drafts = {
      "IDEA.md": twoRecords(idea, "EXP"),
      "REQUIREMENTS.md": twoRecords(req, "REQ").replace("- EXP-001", "- EXP-1000\n- EXP-999").replace("- EXP-001", "- EXP-999"),
      "TASKS.md": twoRecords(tasks, "TASK").replace("- REQ-001", "- REQ-1000\n- REQ-999").replace("- REQ-001", "- REQ-999")
    };
    for (const [file, text] of Object.entries(drafts)) {
      drafts[file] = text.replaceAll("\n", "\r\n");
      await writeArtifact(project.root, file, drafts[file]);
      await approve(project.root);
    }
    const doc = file => readFile(path.join(project.root, "docs", file), "utf8");
    const rendered = await doc("TASKS.md");
    assert.ok(rendered.includes(locale === "en" ? "**Satisfies User Expectations:**" : "**Удовлетворяет ожидания пользователей:**"));
    assert.ok(rendered.includes("- EXP-999\r\n- EXP-1000\r\n<!-- IDEA2GO:EXPECTATIONS:END -->"));
    assert.ok(rendered.includes("| TASK-999 | REQ-999 | EXP-999 |\r\n| TASK-1000 | REQ-999, REQ-1000 | EXP-999, EXP-1000 |"));
    assert.ok((await doc("REQUIREMENTS.md")).includes("| REQ-999 | EXP-999 |\r\n| REQ-1000 | EXP-999, EXP-1000 |"));
    assert.equal((await runValidator(project)).code, 0);
    await executeControlCommand({ cwd: project.root, command: { action: "reopen", stageId: "requirements" } });
    for (const [file, text] of Object.entries(drafts)) assert.equal(await doc(file), text);
    await approve(project.root);
    await approve(project.root);
    assert.equal(await doc("TASKS.md"), rendered);
  });
}

test("manual, missing, duplicate and misplaced generated content cannot enter approval", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await approve(project.root);
  const file = path.join(project.root, "docs/REQUIREMENTS.md");
  const start = "<!-- IDEA2GO:TRACE:START -->";
  for (const value of ["", " " + start, start + "\n" + start, start + "\n| REQ-001 | EXP-001 |"]) {
    const content = VALID_REQUIREMENTS_EN.replace(start, value);
    await writeArtifact(project.root, "REQUIREMENTS.md", content);
    assert.equal((await runValidator(project)).code, 1);
    await assert.rejects(approve(project.root), { code: "IDEA2GO-VALIDATION-002" });
    assert.equal(await readFile(file, "utf8"), content);
  }
  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await approve(project.root);
  const block = VALID_TASKS_EN.match(/<!-- IDEA2GO:EXPECTATIONS:START -->\n<!-- IDEA2GO:EXPECTATIONS:END -->/u)[0];
  for (const content of [
    VALID_TASKS_EN.replace(block, "").replace("## Traceability", block + "\n## Traceability"),
    VALID_TASKS_EN.replace(block, block + " "),
    VALID_TASKS_EN.replace(block, block.replace("\n", "\n- EXP-001\n"))
  ]) {
    await writeArtifact(project.root, "TASKS.md", content);
    assert.equal((await runValidator(project)).code, 1);
    await assert.rejects(approve(project.root), { code: "IDEA2GO-VALIDATION-002" });
  }
});

test("validator and all decisions detect corruption even when draft validation is skipped", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const { root } = project;
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  await approve(root);
  await writeArtifact(root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await approve(root);
  await writeArtifact(root, "TASKS.md", VALID_TASKS_EN);
  const names = [".agents/STATUS.json", ".agents/TRACE.json", "docs/IDEA.md", "docs/REQUIREMENTS.md", "docs/TASKS.md"];
  const files = names.map(name => path.join(root, name));
  const snapshot = () => Promise.all(files.map(file => readFile(file, "utf8").catch(e => e.code)));
  const original = await snapshot();
  for (const [pattern, corrupt] of [
    [/unknown property extra/, status => { status.extra = true; }],
    [/unknown property extra/, (_, trace) => { trace.extra = true; }],
    [/revision/, (_, trace) => { trace.revision--; }],
    [/TRACE.json does not match/, (_, trace) => { trace.links.length = 0; }],
    [/draft but has/, status => { status.stages.tasks.registry.approvalDigest = "0".repeat(64); }],
    [/changed after approval/, status => { status.stages.idea.registry.activeIds = []; }],
    [/changed after approval/, status => { status.stages.requirements.registry.approvalDigest = "0".repeat(64); }],
    [/generated content/, (status, _, docs) => {
      docs[1] = docs[1].replace("| REQ-001 | EXP-001 |", "| REQ-001 | EXP-999 |");
      status.stages.requirements.registry.approvalDigest = digest(docs[1]);
    }],
    [/does not exist/, (_, __, docs) => { docs[1] = null; }]
  ]) {
    const [status, trace] = original.slice(0, 2).map(text => JSON.parse(text));
    const docs = original.slice(2);
    corrupt(status, trace, docs);
    await Promise.all([JSON.stringify(status), JSON.stringify(trace), ...docs].map((text, i) =>
      text === null ? unlink(files[i]) : writeFile(files[i], text)
    ));
    const before = await snapshot();
    const check = await runValidator(project);
    assert.equal(check.code, 1);
    assert.match(check.stderr, pattern);
    for (const action of ["approve", "reject", "reopen"]) {
      // Only reopen names a stage: approve and reject decide on the current one.
      const command = action === "reopen" ? { action, stageId: "idea" } : { action };
      await assert.rejects(executeControlCommand({ cwd: root, command }), pattern);
    }
    assert.deepEqual(await snapshot(), before);
  }
});

function runValidator(project, { args = [], cwd = project.root } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(project.validatorPath, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code, stdout, stderr }));
  });
}

test("validates existing artifacts from a project subdirectory", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  const nested = path.join(project.root, "src", "feature");
  await mkdir(nested, { recursive: true });
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);

  const result = await runValidator(project, { cwd: nested });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Idea2Go-Validator: validation succeeded/u);
  assert.match(result.stdout, /idea: docs\/IDEA\.md/u);
  assert.match(result.stdout, /requirements: docs\/REQUIREMENTS\.md/u);
  assert.doesNotMatch(result.stdout, /tasks: docs\/TASKS\.md/u);
});

test("validates the complete artifact chain", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  await writeArtifact(project.root, "TASKS.md", VALID_TASKS_EN);
  const statusBefore = await readJson(path.join(project.root, ".agents", "STATUS.json"));
  const traceBefore = await readJson(path.join(project.root, ".agents", "TRACE.json"));

  const result = await runValidator(project);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /tasks: docs\/TASKS\.md/u);
  assert.deepEqual(
    await readJson(path.join(project.root, ".agents", "STATUS.json")),
    statusBefore
  );
  assert.deepEqual(
    await readJson(path.join(project.root, ".agents", "TRACE.json")),
    traceBefore
  );
});

test("validates IDEA alone but rejects uncovered expectations in later stages", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  const tracePath = path.join(project.root, ".agents", "TRACE.json");
  const statusBefore = await readFile(statusPath);
  const traceBefore = await readFile(tracePath);
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_WITH_TWO_EXPECTATIONS_EN);

  const ideaOnly = await runValidator(project);
  assert.equal(ideaOnly.code, 0, ideaOnly.stderr);
  assert.match(ideaOnly.stdout, /idea: docs\/IDEA\.md/u);

  for (const [filename, content] of [
    ["REQUIREMENTS.md", VALID_REQUIREMENTS_EN],
    ["TASKS.md", VALID_TASKS_EN]
  ]) {
    await writeArtifact(project.root, filename, content);
    const result = await runValidator(project);

    assert.equal(result.code, 1, filename);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /IDEA2GO-TRACE-011/u);
    assert.match(result.stderr, /Expectations without a covering requirement: EXP-002\./u);
    assert.deepEqual(await readFile(statusPath), statusBefore);
    assert.deepEqual(await readFile(tracePath), traceBefore);
  }
});

test("rejects an artifact chain with a missing earlier stage", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);

  const result = await runValidator(project);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /IDEA2GO-VALIDATION-001/u);
  assert.match(result.stderr, /docs\/IDEA\.md/u);
});

test("rejects invalid artifacts, an empty docs set, and arguments", async () => {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));

  const empty = await runValidator(project);
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /No Idea2Go artifacts found in docs/u);

  await writeArtifact(
    project.root,
    "IDEA.md",
    VALID_IDEA_EN.replace("### EXP-001 — Human approval", "### EXP-ABC — Human approval")
  );
  const invalid = await runValidator(project);
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /IDEA2GO-VALIDATION-002/u);
  assert.match(invalid.stderr, /Malformed EXP record heading/u);

  for (const args of [["docs/IDEA.md"], ["check", "extra"], ["--tui"], ["--cli"]]) {
    const withArgument = await runValidator(project, { args });
    assert.equal(withArgument.code, 1);
    assert.equal(withArgument.stdout, "");
    assert.match(withArgument.stderr, /IDEA2GO-VALIDATION-003[\s\S]*Idea2Go-Validator \[check \| --help\]/u);
  }
  assert.deepEqual(await runValidator(project, { args: ["check"] }), invalid);
  const help = await runValidator(project, { args: ["--help"] });
  assert.equal(help.code, 0);
  assert.equal(help.stderr, "");
  assert.match(help.stdout, /Idea2Go-Validator \[check \| --help\]/u);
});
