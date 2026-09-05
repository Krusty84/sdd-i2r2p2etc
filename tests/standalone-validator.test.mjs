import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  createInstalledProject,
  removeProject,
  VALID_IDEA_EN,
  VALID_IDEA_WITH_TWO_EXPECTATIONS_EN,
  VALID_REQUIREMENTS_EN,
  VALID_TASKS_EN,
  readJson,
  writeArtifact
} from "./helpers.mjs";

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

  const withArgument = await runValidator(project, { args: ["docs/IDEA.md"] });
  assert.equal(withArgument.code, 1);
  assert.match(withArgument.stderr, /does not accept arguments/u);
});
