/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, chmod, lstat, mkdir, mkdtemp, readdir, readFile, rename, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";
import { click, reportDOM } from "../report-dom.mjs";

import {
  createInstalledProject, readJson, removeProject, writeArtifact,
  VALID_IDEA_EN, VALID_IDEA_WITH_TWO_EXPECTATIONS_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN,
  VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU
} from "../helpers.mjs";

const EN = { IDEA: VALID_IDEA_EN, REQUIREMENTS: VALID_REQUIREMENTS_EN, TASKS: VALID_TASKS_EN };
const RU = { IDEA: VALID_IDEA_RU, REQUIREMENTS: VALID_REQUIREMENTS_RU, TASKS: VALID_TASKS_RU };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const node = Bun.which("node");

async function reportData(spec) {
  const html = await readFile(path.join(spec, "traceability.html"), "utf8");
  return JSON.parse(html.match(/<script id="report-data" type="application\/json">(.*?)<\/script>/su)[1]);
}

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
    const snapshot = await Promise.all([...names, "MANIFEST.json"].map(name => readFile(path.join(spec, name))));
    assert.match(validate(0), /OK/u);
    assert.deepEqual((await readdir(spec)).sort(), [...names, "MANIFEST.json", "traceability.html"].sort());
    assert.deepEqual(await Promise.all([...names, "MANIFEST.json"].map(name => readFile(path.join(spec, name)))), snapshot);
    const report = await reportData(spec);
    assert.equal(report.locale, locale);
    assert.equal(report.revision, revision);
    assert.equal(report.implementation.state, "not-checked");
    assert.equal(report.implementation.counts, null);
    assert.equal(report.files.length, 7);
    assert.ok(report.checkedAt.endsWith("Z"));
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

test("example, sample and documentation directories never supply implementation links", async () => {
  const { spec, cwd, validate } = await transfer();
  for (const relative of ["examples/demo.swift", "samples/app.js", "module/docs/snippet.ts"]) {
    const file = path.join(cwd, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "// @implements TASK-001\n// @verifies TASK-001\n// @verifies TASK-999\n");
    for (const strict of [false, true]) {
      const output = validate(strict ? 1 : 0, "--implementation", ".", ...(strict ? ["--strict"] : []));
      const level = strict ? "ERROR" : "WARN";
      assert.match(output, /Tasks 1 \| Code 0\/1 \| Tests 0\/1 \| Both 0\/1/u);
      assert.equal(output.split("\n").filter(line => line.startsWith(level)).length, 2);
      assert.ok(!output.includes(relative));
      assert.ok(!output.includes("TASK-999"));
      const data = await reportData(spec);
      assert.deepEqual(data.implementation.counts, { total: 1, code: 0, tests: 0, both: 0, gaps: 1 });
      assert.deepEqual(data.implementation.sites, { "TASK-001": { "@implements": [], "@verifies": [] } });
      assert.deepEqual(data.diagnostics.map(item => item.level), [level, level]);
      assert.ok(data.diagnostics.every(item => item.code === "MISSING_LINK"));
    }
    await unlink(file);
  }
  await mkdir(path.join(cwd, "src"));
  await mkdir(path.join(cwd, "docs"));
  await writeFile(path.join(cwd, "src/main.swift"), "// @implements TASK-001\n");
  await writeFile(path.join(cwd, "docs/demo.swift"), "// @verifies TASK-001\n");
  assert.match(validate(1, "--implementation", ".", "--strict"), /Code 1\/1 \| Tests 0\/1 \| Both 0\/1/u);
  let data = await reportData(spec);
  assert.deepEqual(data.implementation.counts, { total: 1, code: 1, tests: 0, both: 0, gaps: 1 });
  assert.deepEqual(data.implementation.sites["TASK-001"], {
    "@implements": [{ path: "src/main.swift", line: 1 }], "@verifies": []
  });
  await mkdir(path.join(cwd, "src/examples-helper"));
  await rename(path.join(cwd, "src/main.swift"), path.join(cwd, "src/examples-helper/main.swift"));
  await mkdir(path.join(cwd, "tests"));
  await writeFile(path.join(cwd, "tests/main.swift"), "// @verifies TASK-001\n");
  assert.match(validate(0, "--implementation", ".", "--strict"), /Both 1\/1/u);
  data = await reportData(spec);
  assert.deepEqual(data.diagnostics, []);
  assert.deepEqual(data.implementation.counts, { total: 1, code: 1, tests: 1, both: 1, gaps: 0 });
  assert.deepEqual(data.implementation.sites["TASK-001"], {
    "@implements": [{ path: "src/examples-helper/main.swift", line: 1 }],
    "@verifies": [{ path: "tests/main.swift", line: 1 }]
  });
});

test("file clicks preserve all tasks, locations and tests across exported report views", async () => {
  const record = VALID_TASKS_EN.match(/### TASK-001[\s\S]*?(?=## Traceability)/u)[0];
  const { spec, cwd, validate } = await transfer({ ...EN,
    TASKS: addRecord(VALID_TASKS_EN, record.replace("TASK-001", "TASK-002") + record.replace("TASK-001", "TASK-003"))
  });
  for (const directory of ["src/archive", "tests"]) await mkdir(path.join(cwd, directory), { recursive: true });
  await writeFile(path.join(cwd, "src/controller.mjs"), "// @implements TASK-001\n\n// @implements TASK-002\n");
  await writeFile(path.join(cwd, "tests/controller.mjs"), "// @verifies TASK-001\n\n// @verifies TASK-002\n");
  await writeFile(path.join(cwd, "src/archive/controller.mjs"), "// @implements TASK-003\n// @verifies TASK-003\n");
  validate(0, "--implementation", ".", "--strict");
  const document = reportDOM(await readFile(path.join(spec, "traceability.html"), "utf8"));
  const ids = selector => [...new Set([...document.querySelectorAll(selector)]
    .map(node => node.textContent).filter(text => /^TASK-\d+$/u.test(text)))].sort();
  const taskIds = ["TASK-001", "TASK-002"];
  for (const file of ["src/controller.mjs", "tests/controller.mjs"]) {
    for (const line of [1, 3]) {
      click(document, "#tools button", "Reset");
      click(document, "#tabs button", "Table");
      click(document, "#pane button.file", `${file}:${line}`);
      assert.deepEqual(ids("#side b.id"), taskIds);
      assert.equal(document.querySelector("#side h2").textContent, `${file}:${line}`);
      assert.equal(document.querySelector("#focusbar span").textContent.trim(), `Selected branch: ${file}`);
      click(document, "#side button", "Graph");
      assert.deepEqual(ids("#pane svg g text"), taskIds);
      const titles = [...document.querySelectorAll("#pane svg g title")].map(node => node.textContent);
      for (const location of ["src/controller.mjs:1", "src/controller.mjs:3", "tests/controller.mjs:1", "tests/controller.mjs:3"]) {
        assert.ok(titles.some(title => title.endsWith(location)), location);
      }
      const selected = [...document.querySelectorAll("#pane svg g")]
        .find(node => node.querySelector("title").textContent.endsWith(`${file}:${line}`));
      assert.equal(selected.querySelector("rect").getAttribute("stroke"), "#00766d");
      click(document, "#tabs button", "Table");
      assert.deepEqual(ids("#pane b.id"), taskIds);
      click(document, "#tabs button", "Matrix");
      const pair = document.querySelector("#pair");
      pair.value = "rt";
      pair.dispatchEvent(new document.defaultView.Event("change"));
      assert.deepEqual(ids("#pane b.id"), taskIds);
      assert.equal(document.querySelectorAll("#pane .hit").length, 2);
    }
  }
  click(document, "#tools button", "Reset");
  click(document, "#tabs button", "Table");
  assert.deepEqual(ids("#pane b.id"), [...taskIds, "TASK-003"]);
  click(document, "#pane button.item", "TASK-001Implement controller");
  click(document, "#side button", "Graph");
  assert.deepEqual(ids("#pane svg g text"), ["TASK-001"]);
  click(document, "#tools button", "Reset");
  click(document, "#tabs button", "Table");
  const search = document.querySelector("#search");
  search.value = "TASK-002";
  search.dispatchEvent(new document.defaultView.Event("input"));
  click(document, "#pane button.file", "src/controller.mjs:3");
  click(document, "#side button", "Graph");
  assert.equal(search.value, "TASK-002");
  assert.deepEqual(ids("#pane svg g text"), ["TASK-002"]);
});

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
  const data = await reportData(spec);
  assert.deepEqual(data.implementation.counts, { total: 2, code: 2, tests: 2, both: 2, gaps: 0 });
  assert.equal(data.graph.flatMap(e => e.requirements.flatMap(r => r.tasks)).length, 5);
  assert.equal(data.implementation.sites["TASK-001"]["@implements"].length, 3);
  await writeFile(path.join(dir, "b.py"), "# @implements TASK-001\n");
  const gaps = validate(0, "--implementation", ".");
  assert.equal(gaps.match(/TASK-001  missing @verifies/gu).length, 1);
  assert.equal((await reportData(spec)).diagnostics.filter(d => d.id === "TASK-001" && d.marker === "@verifies").length, 1);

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

test("reports replace current results across modes, marker edits, scan failures and working directories", async () => {
  const { spec, cwd, validate } = await transfer();
  const source = path.join(cwd, "source.js");
  await writeFile(source, "// @implements TASK-001\n// @verifies TASK-001\nthrow Error('DO NOT RUN');");
  validate(0, "--implementation", ".", "--strict");
  let data = await reportData(spec);
  assert.equal(data.status, "OK");
  assert.equal(data.implementation.counts.both, 1);
  assert.deepEqual(data.implementation.sites["TASK-001"]["@verifies"], [{ path: "source.js", line: 2 }]);
  validate(0);
  data = await reportData(spec);
  assert.equal(data.implementation.state, "not-checked");
  assert.equal(data.implementation.counts, null);
  assert.deepEqual(data.implementation.sites, {});
  assert.deepEqual(data.diagnostics, []);
  for (const [marker, absent] of [["implements", "verifies"], ["verifies", "implements"]]) {
    await writeFile(source, `\n// @${marker} TASK-001\n`);
    for (const strict of [false, true]) {
      validate(strict ? 1 : 0, "--implementation", ".", ...(strict ? ["--strict"] : []));
      data = await reportData(spec);
      assert.equal(data.status, strict ? "ERROR" : "WARN");
      assert.equal(data.implementation.counts.gaps, 1);
      assert.equal(data.diagnostics.length, 1);
      assert.equal(data.diagnostics[0].marker, `@${absent}`);
      assert.equal(data.implementation.sites["TASK-001"][`@${marker}`][0].line, 2);
    }
  }
  await writeFile(source, "// @implements TASK-001\n// @verifies TASK-001\n// @verifies TASK-999\n");
  validate(1, "--implementation", ".");
  assert.deepEqual((await reportData(spec)).diagnostics[0], {
    level: "ERROR", code: "MARKER_ID", file: "source.js", line: 3, id: "TASK-999",
    message: "source.js:3  @verifies  unknown task ID TASK-999"
  });
  validate(1, "--implementation", "missing");
  data = await reportData(spec);
  assert.equal(data.implementation.state, "incomplete");
  assert.equal(data.implementation.counts, null);
  assert.equal(data.graph.length, 1);
  assert.ok(!JSON.stringify(data).includes(cwd));
  assert.equal(data.diagnostics.some(d => d.code === "MISSING_LINK"), false);
  const output = run(os.tmpdir(), node, [path.join(spec, "validate.mjs")], 0);
  assert.equal(output.trim().split("\n").at(-1), `Report: ${path.join(spec, "traceability.html")}`);
  const before = await readFile(path.join(spec, "traceability.html"));
  for (const args of [["--strict"], ["--html"], ["--implementation"]]) {
    validate(2, ...args);
    assert.deepEqual(await readFile(path.join(spec, "traceability.html")), before);
  }
  await unlink(path.join(spec, "traceability.html"));
  validate(2, "--unknown");
  assert.equal((await readdir(spec)).includes("traceability.html"), false);
});

test("broken packages replace a successful report with diagnostics and retain earlier warnings", async () => {
  const { spec, cwd, validate } = await transfer();
  await writeFile(path.join(cwd, "source.js"), "// @implements TASK-001\n// @verifies TASK-001\n");
  for (const name of ["TRACE.json", "REQUIREMENTS.md", "MANIFEST.json"]) {
    validate(0, "--implementation", ".", "--strict");
    const file = path.join(spec, name), original = await readFile(file);
    await writeFile(file, "{");
    validate(1, "--implementation", ".");
    const data = await reportData(spec);
    assert.equal(data.status, "ERROR");
    assert.equal(data.models, null);
    assert.deepEqual(data.graph, []);
    assert.deepEqual(data.links, []);
    assert.equal(data.implementation.counts, null);
    assert.equal(data.diagnostics.at(-1).file, name);
    assert.equal(data.files.length, 7);
    if (name === "MANIFEST.json") assert.equal(data.files.filter(file => file.status === "NOT_CHECKED").length, 6);
    if (name.endsWith(".md")) assert.equal(data.diagnostics[0].level, "WARN");
    await writeFile(file, original);
  }
  await appendFile(path.join(spec, "IDEA.md"), "\n");
  validate(0, "--implementation", ".", "--strict");
  const data = await reportData(spec);
  assert.equal(data.status, "WARN");
  assert.equal(data.implementation.counts.both, 1);
});

test("report publication rejects links and directories, preserves old data on write errors and cleans temporary files", async () => {
  const { spec, cwd, validate } = await transfer();
  const target = path.join(spec, "traceability.html");
  const external = path.join(cwd, "external.html");
  await writeFile(external, "keep");
  for (const destination of [external, path.join(cwd, "absent.html")]) {
    await symlink(destination, target);
    const output = validate(1);
    assert.match(output, /Previous report.*stale/u);
    assert.doesNotMatch(output, /Report:/u);
    assert.ok((await lstat(target)).isSymbolicLink());
    assert.equal(await readFile(external, "utf8"), "keep");
    await unlink(target);
  }
  await mkdir(target);
  assert.doesNotMatch(validate(1), /Report:/u);
  await rmdir(target);
  validate(0);
  const before = await readFile(target);
  await chmod(spec, 0o500);
  try {
    const output = validate(1);
    assert.match(output, /Previous report.*stale/u);
    assert.doesNotMatch(output, /Report:/u);
    assert.deepEqual(await readFile(target), before);
  } finally { await chmod(spec, 0o700); }
  assert.equal((await readdir(spec)).some(name => name.startsWith(".traceability-")), false);
});

test("report treats document text, marker IDs and filenames as inert data", async () => {
  const { spec, cwd, validate } = await transfer();
  const payload = '</script><img src=x onerror="globalThis.injected=1"> & "quoted"';
  const file = path.join(spec, "REQUIREMENTS.md");
  await writeFile(file, (await readFile(file, "utf8")).replace("The system", payload));
  await writeFile(path.join(cwd, '=formula & "quote".js'), "// @implements TASK-001\n// @verifies TASK-001\n");
  validate(0, "--implementation", ".", "--strict");
  const html = await readFile(path.join(spec, "traceability.html"), "utf8");
  const data = await reportData(spec);
  assert.ok(data.models.requirements.requirements[0].statement.includes(payload));
  assert.ok(!html.includes(payload));
  assert.ok(html.includes("\\u003c/script\\u003e"));
  assert.equal((html.match(/<script/gu) ?? []).length, 2);
  assert.doesNotMatch(html, /innerHTML|eval\(|fetch\(/u);
  assert.ok(!html.includes(cwd));
});

test("an interrupted scan retains earlier diagnostics without reporting false gaps", async () => {
  const { spec, cwd, validate } = await transfer();
  await appendFile(path.join(spec, "IDEA.md"), "\n");
  await writeFile(path.join(cwd, "a.js"), "// @implements TASK-999\n");
  const unreadable = path.join(cwd, "z.js");
  await writeFile(unreadable, "// @verifies TASK-001\n");
  await chmod(unreadable, 0);
  try {
    validate(1, "--implementation", ".");
    const data = await reportData(spec);
    assert.equal(data.implementation.state, "incomplete");
    assert.equal(data.implementation.counts, null);
    assert.equal(data.graph.length, 1);
    assert.deepEqual(data.diagnostics.map(d => d.code), ["CHECKSUM", "MARKER_ID", "EACCES"]);
    assert.equal(data.diagnostics.at(-1).file, "z.js");
    assert.deepEqual(data.implementation.sites, {});
  } finally { await chmod(unreadable, 0o600); }
});
