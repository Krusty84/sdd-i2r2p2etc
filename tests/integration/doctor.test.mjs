/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { createInstalledProject, readJson, removeProject } from "../helpers.mjs";

async function fixture(activeAgent, agents = {}) {
  const { root, resourceRoot } = await createInstalledProject();
  onTestFinished(() => removeProject(root));
  const config = path.join(root, ".agents", "config.json");
  await writeFile(config, JSON.stringify({ ...await readJson(config), activeAgent, agents }));
  await writeFile(path.join(root, "codex"), "#!/bin/sh\necho \"$@\" >> calls\necho 0.120.0\n", { mode: 0o755 });
  // Prevent a fallback to the macOS ZCode bundle.
  await writeFile(path.join(root, "zcode"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

  function run(status, ...args) {
    const result = spawnSync(process.execPath, [path.join(resourceRoot, "cli", "idea2go.mjs"), ...args], {
      cwd: root, encoding: "utf8", env: { ...process.env, PATH: root }
    });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout;
  }
  return { root, run };
}

function checkDoctor(run, status, check, label, detail) {
  const output = run(status, "doctor");
  const report = JSON.parse(run(status, "doctor", "--json"));
  assert.equal(report.bun, process.versions.bun);
  assert.equal(report.ok, status === 0);
  const finding = report.findings.find(item => item.check === check);
  assert.equal(finding.ok, label === "ok");
  assert.equal(finding.warning, label === "WARN" ? true : undefined);
  assert.match(finding.detail, detail);
  assert.ok(output.includes(`${label.padEnd(6)}${check}: ${finding.detail}`), output);
  if (check.startsWith("agent:")) {
    assert.equal(report.findings.find(item => item.check === "activeAgent").ok, status === 0);
  }
}

test("doctor checks the active agent once and warns about missing alternatives", async () => {
  const { root, run } = await fixture("codex");
  checkDoctor(run, 0, "activeAgent", "ok", /^codex: available$/u);
  assert.equal(await readFile(path.join(root, "calls"), "utf8"), "--version\n--version\n");
  checkDoctor(run, 0, "agent:opencode", "WARN", /not found/u);
  assert.match(run(0, "doctor", "--json", "false"), /^ok +project:/u);
  assert.equal(JSON.parse(run(0, "doctor", "--json", "true")).ok, true);
});

for (const [activeAgent, agents, status, check, label, detail] of [
  ["mock", { codex: { model: 42 } }, 0, "agent:codex", "WARN", /model/u],
  ["codex", { codex: { model: 42 } }, 1, "agent:codex", "FAIL", /model/u],
  ["opencode", {}, 1, "agent:opencode", "FAIL", /not found/u],
  ["unknown", {}, 1, "activeAgent", "FAIL", /Unknown agent: unknown/u],
  [undefined, {}, 0, "activeAgent", "WARN", /not selected/u]
]) {
  test(`doctor reports ${label} for ${check} with active agent ${activeAgent}`, async () => {
    const { run } = await fixture(activeAgent, agents);
    checkDoctor(run, status, check, label, detail);
  });
}

for (const file of ["config.json", "sessions.json"]) {
  test(`doctor fails on malformed ${file}`, async () => {
    const { root, run } = await fixture("mock");
    await writeFile(path.join(root, ".agents", file), "{");
    checkDoctor(run, 1, "project", "FAIL", /Malformed/u);
  });
}

test("agents use preserves configuration on validation failure", async () => {
  const { root, run } = await fixture("mock", {
    codex: { model: 42 }
  });

  const file = path.join(root, ".agents", "config.json");
  const before = await readFile(file);

  const output = run(1, "agents", "use", "codex");

  assert.match(output, /model/u);
  assert.deepEqual(await readFile(file), before);
  assert.equal((await readJson(file)).activeAgent, "mock");
});

test("CLI rejects invalid doctor arguments and prints JSON for both agent commands", async () => {
  const { run } = await fixture("mock");
  for (const args of [["--json", "garbage"], ["--json", "--json"], ["extra"]]) {
    run(2, "doctor", ...args);
  }
  for (const command of ["list", "detect"]) {
    const agents = JSON.parse(run(0, "agents", command, "--json"));
    assert.equal(agents.find(agent => agent.id === "codex").available, true);
  }
});
