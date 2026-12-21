/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  createInstalledProject, readJson, removeProject, writeArtifact,
  VALID_IDEA_EN, VALID_IDEA_WITH_TWO_EXPECTATIONS_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN,
  VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU
} from "../helpers.mjs";

const EN = { IDEA: VALID_IDEA_EN, REQUIREMENTS: VALID_REQUIREMENTS_EN, TASKS: VALID_TASKS_EN };
const RU = { IDEA: VALID_IDEA_RU, REQUIREMENTS: VALID_REQUIREMENTS_RU, TASKS: VALID_TASKS_RU };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const node = Bun.which("node");

function run(cwd, executable, args, expected) {
  const { status, stdout, stderr, error } = spawnSync(executable, args, {
    cwd, encoding: "utf8", env: { PATH: "" }
  });
  assert.ifError(error);
  assert.equal(status, expected, `${args.join(" ")}\n${stdout}${stderr}`);
  return stdout + stderr;
}

async function installed(locale = "en") {
  const { root } = await createInstalledProject(locale);
  onTestFinished(() => removeProject(root));
  return root;
}

async function approve(root, documents) {
  for (const [name, content] of Object.entries(documents)) {
    await writeArtifact(root, name + ".md", content);
    run(root, "./idea2go", ["approve"], 0);
  }
}

async function transfer(documents = EN, locale = "en") {
  const root = await installed(locale);
  await approve(root, documents);
  const state = [".agents/STATUS.json", ".agents/TRACE.json", ".agents/config.json",
    "docs/IDEA.md", "docs/REQUIREMENTS.md", "docs/TASKS.md"];
  const snapshot = () => Promise.all(state.map(file => readFile(path.join(root, file))));
  const before = await snapshot();
  const original = path.join(root, "docs", "copy");
  const target = locale === "ru" ? original : "./copy";
  const output = run(path.join(root, "docs"), "../idea2go", ["export", target], 0);
  assert.ok(output.includes(original));
  assert.deepEqual(await snapshot(), before);
  const cwd = await mkdtemp(path.join(os.tmpdir(), "idea2go-transfer-"));
  onTestFinished(() => removeProject(cwd));
  const spec = path.join(cwd, "spec");
  await rename(original, spec);
  await removeProject(root);
  const validate = (expected, ...args) => run(cwd, node, ["spec/validate.mjs", ...args], expected);
  return { spec, cwd, before, root, validate, output };
}

for (const [locale, documents] of [["en", EN], ["ru", RU]]) {
  test(`installed ${locale} export preserves bytes and runs in Node without the source project or PATH`, async () => {
    assert.equal(run(os.tmpdir(), node, ["-p", "Boolean(process.versions.bun)"], 0).trim(), "false");
    const { spec, before, root, validate, output } = await transfer(documents, locale);
    const names = ["IDEA.md", "REQUIREMENTS.md", "TASKS.md", "AGENTS.md", "TRACE.json", "validate.mjs"];
    assert.deepEqual((await readdir(spec)).sort(), [...names, "MANIFEST.json"].sort());
    const manifest = await readJson(path.join(spec, "MANIFEST.json"));
    const revision = JSON.parse(before[0]).revision;
    assert.ok(output.includes(String(revision)));
    const files = {};
    for (const name of names) {
      const bytes = await readFile(path.join(spec, name));
      files[name] = hash(bytes);
      assert.ok(!bytes.includes(root));
      if (name === "TRACE.json") assert.deepEqual(bytes, before[1]);
      if (names.indexOf(name) < 3) assert.deepEqual(bytes, before[3 + names.indexOf(name)]);
      if (name === "AGENTS.md") {
        assert.match(bytes.toString(), locale === "ru" ? /Прочитай/u : /Read/u);
        assert.ok(bytes.includes("--implementation . --strict"));
      }
      if (name === "validate.mjs") {
        assert.ok((await lstat(path.join(spec, name))).mode & 0o111);
        assert.doesNotMatch(bytes.toString(), /bun:ffi|\bBun\.|approvalDigest|STATUS\.json|config\.json/u);
      }
    }
    assert.deepEqual(manifest, { revision, locale, algorithm: "sha256", files });
    assert.match(validate(0), /OK/u);
  });
}

test("export rejects invalid arguments, incomplete or changed state and occupied paths without publishing", async () => {
  const root = await installed();
  const cli = (expected, ...args) => run(root, "./idea2go", ["export", ...args], expected);
  for (const args of [[], [""], ["  "], ["--unknown"], ["spec", "extra"], ["spec", "--json"]]) {
    assert.match(cli(2, ...args), /Usage: idea2go export/u);
  }
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  cli(1, "spec");
  await approve(root, EN);
  const file = path.join(root, "file");
  await writeFile(file, "keep");
  await mkdir(path.join(root, "empty"));
  await symlink("missing", path.join(root, "link"));
  const before = await readdir(root);
  for (const name of ["file", "empty", "link"]) cli(1, name);
  assert.equal(await readFile(file, "utf8"), "keep");
  assert.deepEqual(await readdir(path.join(root, "empty")), []);
  assert.ok((await lstat(path.join(root, "link"))).isSymbolicLink());

  const journal = path.join(root, ".agents/TRANSACTION.json");
  await writeFile(journal, "keep");
  assert.match(cli(1, "spec"), /transaction/u);
  assert.equal(await readFile(journal, "utf8"), "keep");
  await unlink(journal);
  const graph = path.join(root, ".agents/TRACE.json");
  const bytes = await readFile(graph);
  for (const change of ["{", '{"revision":3,"links":[]}', JSON.stringify({ ...JSON.parse(bytes), revision: 99 })]) {
    await writeFile(graph, change);
    assert.match(cli(1, "spec"), /TRACE.json/u);
  }
  await writeFile(graph, bytes);
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN.replace("Teams", "Authors"));
  assert.match(cli(1, "spec"), /IDEA.md/u);
  await unlink(path.join(root, "docs/IDEA.md"));
  assert.match(cli(1, "spec"), /IDEA.md/u);
  assert.deepEqual((await readdir(root)).sort(), before.sort());
});

test("Markdown mismatches persist and structural errors block implementation reports", async () => {
  const { spec, validate } = await transfer();
  const requirements = path.join(spec, "REQUIREMENTS.md");
  const original = await readFile(requirements, "utf8");
  const manifest = path.join(spec, "MANIFEST.json");
  const before = await readFile(manifest);
  await writeFile(requirements, original.replace("The system", "The controller"));
  await appendFile(path.join(spec, "AGENTS.md"), "\n");
  for (let i = 0; i < 2; i++) {
    const report = validate(0);
    assert.match(report, /WARN  REQUIREMENTS.md  checksum mismatch/u);
    assert.match(report, /WARN  AGENTS.md  checksum mismatch/u);
  }
  assert.deepEqual(await readFile(manifest), before);
  for (const change of [
    original.replace("- EXP-001", "- EXP-999"),
    original.replace("| REQ-001 |", "| REQ-999 |"),
    original.replace("## Requirements", "## Other")
  ]) {
    await writeFile(requirements, change);
    const report = validate(1, "--implementation", ".");
    assert.match(report, /WARN  REQUIREMENTS.md/u);
    assert.match(report, /ERROR REQUIREMENTS.md/u);
    assert.doesNotMatch(report, /Tasks 1|OK    /u);
  }
});

test("manifest, graph, validator and regular file checks use only the fixed package names", async () => {
  const { spec, validate } = await transfer();
  const file = name => path.join(spec, name);
  const manifest = await readJson(file("MANIFEST.json"));
  const save = value => writeFile(file("MANIFEST.json"), JSON.stringify(value));
  await writeFile(file("MANIFEST.json"), "{");
  assert.match(validate(1), /ERROR MANIFEST.json/u);
  for (const change of [
    { revision: -1 }, { locale: "ru" }, { algorithm: "sha1" }, { files: {} },
    { files: { ...manifest.files, "../external": hash("") } },
    { files: { ...manifest.files, "TASKS.md": "A".repeat(64) } }
  ]) {
    await save({ ...manifest, ...change });
    assert.match(validate(1), /ERROR MANIFEST.json/u);
  }
  await save({ ...manifest, revision: 99 });
  assert.match(validate(1), /ERROR TRACE.json.*revision/u);
  await save(manifest);
  const trace = await readJson(file("TRACE.json"));
  await appendFile(file("TRACE.json"), "\n");
  assert.match(validate(1), /ERROR TRACE.json.*checksum/u);
  for (const [links, status] of [
    [[...trace.links].reverse(), 0], [[], 1], [[...trace.links, trace.links[0]], 1]
  ]) {
    const text = JSON.stringify({ ...trace, links });
    await writeFile(file("TRACE.json"), text);
    await save({ ...manifest, files: { ...manifest.files, "TRACE.json": hash(text) } });
    validate(status);
  }
  await save(manifest);
  await writeFile(file("TRACE.json"), JSON.stringify(trace, null, 2) + "\n");
  await unlink(file("IDEA.md"));
  assert.match(validate(1), /ERROR IDEA.md/u);
  await writeFile(file("other"), VALID_IDEA_EN);
  await symlink("other", file("IDEA.md"));
  assert.match(validate(1), /ERROR IDEA.md/u);
  await unlink(file("IDEA.md"));
  await rename(file("other"), file("IDEA.md"));
  await appendFile(file("validate.mjs"), "\n// change\n");
  assert.match(validate(1), /ERROR validate.mjs.*checksum/u);
});

test("code and test gaps are independent, strict promotes only gaps and bad IDs always fail", async () => {
  const { spec, cwd, validate } = await transfer();
  const check = (status, ...args) => validate(status, "--implementation", ".", ...args);
  const code = path.join(cwd, "main.mjs");
  const marker = "// @implements TASK-001\n";
  const testMarker = "// @verifies TASK-001\n";
  for (const dir of ["spec", ".agents", ".git", "node_modules", "vendor", ".venv", "dist", "build", ".build", "target", "coverage"]) {
    await mkdir(path.join(cwd, dir), { recursive: true });
    await writeFile(path.join(cwd, dir, "ignored.js"), marker + testMarker);
  }
  await writeFile(path.join(cwd, "README.md"), marker + testMarker);
  await writeFile(path.join(cwd, "binary.js"), marker + testMarker + "\0");
  await writeFile(path.join(cwd, "bytes.js"), Buffer.concat([Buffer.from(marker), Buffer.from([255, 254])]));
  await symlink("spec/ignored.js", path.join(cwd, "symlink.js"));
  await symlink(".", path.join(cwd, "loop"));
  assert.match(check(0), /Tasks 1 \| Code 0\/1 \| Tests 0\/1 \| Both 0\/1/u);
  await mkdir(path.join(spec, "src"));
  await writeFile(path.join(spec, "src", "example.js"), marker + testMarker);
  assert.match(validate(0, "--implementation", "spec/src"), /Both 0\/1/u);
  await writeFile(code, marker + 'throw new Error("never execute");');
  assert.match(check(0), /OK    @implements  main.mjs:1\nWARN  TASK-001  missing @verifies\nTasks 1 \| Code 1\/1 \| Tests 0\/1 \| Both 0\/1/u);
  assert.match(check(1, "--strict"), /ERROR TASK-001  missing @verifies/u);
  await writeFile(code, testMarker);
  assert.match(check(0), /WARN  TASK-001  missing @implements/u);
  assert.match(check(1, "--strict"), /ERROR TASK-001  missing @implements/u);
  for (const bad of ["@implements TASK-999", "@verifies TASK-999", "@verifies TASK-1", "@implements"]) {
    await writeFile(code, marker + testMarker + "// " + bad);
    for (const flags of [[], ["--strict"]]) assert.match(check(1, ...flags), /ERROR main.mjs:3/u);
  }
  await writeFile(code, marker + testMarker);
  await appendFile(path.join(spec, "IDEA.md"), "\n");
  assert.match(check(0, "--strict"), /WARN  IDEA.md  checksum mismatch/u);
  assert.match(validate(1, "--implementation", "missing"), /ERROR/u);
  assert.match(validate(1, "--implementation", "main.mjs"), /ERROR/u);
  for (const args of [
    ["--strict"], ["--implementation"], ["--implementation", ""], ["--implementation", "--strict"],
    ["--unknown"], ["."], ["--implementation", ".", "--strict", "--strict"],
    ["--implementation", ".", "--implementation", "."]
  ]) assert.match(validate(2, ...args), /Usage:/u);
});

function addRecord(text, record) {
  return text.replace("## Traceability", record + "## Traceability");
}

test("all parent chains and sorted sites count each task once, even with shared code", async () => {
  const secondReq = VALID_REQUIREMENTS_EN.match(/### REQ-001[\s\S]*?(?=## Traceability)/u)[0]
    .replace("REQ-001", "REQ-002").replace("- EXP-001", "- EXP-001\n- EXP-002");
  const secondTask = VALID_TASKS_EN.match(/### TASK-001[\s\S]*?(?=## Traceability)/u)[0]
    .replace("TASK-001", "TASK-002").replace("- REQ-001", "- REQ-002");
  const { spec, cwd, validate } = await transfer({
    IDEA: VALID_IDEA_WITH_TWO_EXPECTATIONS_EN,
    REQUIREMENTS: addRecord(VALID_REQUIREMENTS_EN, secondReq),
    TASKS: addRecord(VALID_TASKS_EN.replace("- REQ-001", "- REQ-002\n- REQ-001"), secondTask)
  });
  const dir = path.join(cwd, "src");
  await mkdir(dir);
  await writeFile(path.join(dir, "a.ts"), "// @implements TASK-002 TASK-001\n".repeat(2));
  await writeFile(path.join(dir, "b.py"), "# @implements TASK-001\n# @verifies TASK-002 TASK-001");
  const report = validate(0, "--strict", "--implementation", ".");
  assert.deepEqual(report.split("\n").filter(line => line.startsWith("EXP-")), [
    "EXP-001 → REQ-001 → TASK-001", "EXP-001 → REQ-002 → TASK-001", "EXP-001 → REQ-002 → TASK-002",
    "EXP-002 → REQ-002 → TASK-001", "EXP-002 → REQ-002 → TASK-002"
  ]);
  assert.match(report, /src\/a.ts:1[\s\S]*src\/a.ts:2[\s\S]*src\/b.py:1/u);
  assert.match(report, /Tasks 2 \| Code 2\/2 \| Tests 2\/2 \| Both 2\/2/u);

  const file = path.join(spec, "REQUIREMENTS.md");
  const original = await readFile(file, "utf8");
  await writeFile(file, original.replace("- EXP-001", "- EXP-002").replace("| REQ-001 | EXP-001 |", "| REQ-001 | EXP-002 |"));
  const changed = validate(1, "--implementation", ".");
  assert.match(changed, /WARN  REQUIREMENTS.md/u);
  assert.match(changed, /ERROR TRACE.json/u);
  assert.doesNotMatch(changed, /Tasks 2/u);
  await writeFile(file, original.replace("- EXP-002\n", ""));
  assert.match(validate(1), /without a covering requirement/u);
  await writeFile(file, original.replace("### REQ-002", "### REQ-001"));
  assert.match(validate(1), /Duplicate requirement/u);
  await writeFile(file, original);
  const tasks = path.join(spec, "TASKS.md");
  await writeFile(tasks, (await readFile(tasks, "utf8")).replace("- REQ-001\n", ""));
  assert.match(validate(1), /without an implementing task/u);
});
