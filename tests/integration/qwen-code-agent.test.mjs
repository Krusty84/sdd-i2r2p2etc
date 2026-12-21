/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// The qwen-code adapter through the installed kit: the draft save path, the
// installer, the CLI commands, the full workflow, and agent switching. The
// fake CLI (tests/fixtures/fake-qwen.mjs) stands in for Qwen Code; no paid
// API is contacted.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { onTestFinished, test } from "bun:test";

import { createRegistry } from "../../adapters/registry.mjs";
import { executeControlCommand } from "../../core/workflow/controller.mjs";
import { projectContext } from "../../core/validation/validator.mjs";
import { installToProject } from "../../installer-lib.mjs";
import { Orchestrator } from "../../orchestrator/orchestrator.mjs";
import { readSessions } from "../../orchestrator/sessions.mjs";
import {
  argument, createFakeQwen, createInstalledProject, readJson, removeProject, SOURCE_ROOT,
  VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN, writeArtifact
} from "../helpers.mjs";

const QWEN_SESSION = "0199f0c1-2a3b-4c5d-8e6f-708192a3b4c5";
const CODEX_THREAD = "0199-fixture";
const decide = (root, command) => executeControlCommand({ cwd: root, command });
const statusFile = project => path.join(project.root, ".agents", "STATUS.json");

// A fake Codex CLI: one reply in a fixed native thread.
async function fakeCodex(directory) {
  const executable = path.join(directory, "codex");
  await writeFile(executable, [
    "#!/bin/sh",
    "if [ \"$1\" = \"--version\" ]; then printf '%s\\n' 'codex-cli test'; exit 0; fi",
    "cat > /dev/null",
    `printf '%s\\n' '{"type":"thread.started","thread_id":"${CODEX_THREAD}"}'`,
    `printf '%s\\n' '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Codex reply."}}'`,
    "printf '%s\\n' '{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}'",
    ""
  ].join("\n"), "utf8");
  await chmod(executable, 0o755);
  return executable;
}

// An installed project that uses the fake CLI as Qwen Code. `agents` holds
// the configuration of the other agents of the test: every adapter must get
// its fake executable before the registry is created, or it finds the real
// CLI of the machine on PATH.
async function projectFixture(fake, agents = {}) {
  const project = await createInstalledProject("en", { agentId: "qwen-code" });
  onTestFinished(async () => {
    await removeProject(project.root);
    await rm(fake.root, { recursive: true, force: true });
  });
  const configFile = path.join(project.root, ".agents", "config.json");
  const config = await readJson(configFile);
  config.agents = { ...config.agents, "qwen-code": { executable: fake.executable }, ...agents };
  await writeFile(configFile, JSON.stringify(config, null, 2) + "\n", "utf8");
  const registry = await createRegistry({ adaptersRoot: path.join(project.resourceRoot, "adapters"), config });
  const { pluginRoot, workflow, messages } = await projectContext(project.root);
  const orchestrator = new Orchestrator({ projectRoot: project.root, pluginRoot, workflow, messages, config, registry });
  return { fake, project, orchestrator, config };
}

// The installed kit has its own copy of the contract module: the check is
// structural, like the registry itself.
const agentError = (code, pattern) => error =>
  error?.name === "AgentError" && error.code === code && (!pattern || pattern.test(error.message));

async function qwenProject() {
  const fake = await createFakeQwen();
  onTestFinished(() => rm(fake.root, { recursive: true, force: true }));
  return projectFixture(fake);
}

test("QWEN-TST-013: a draft is not imported after an unsuccessful turn", async () => {
  const { fake, project, orchestrator } = await qwenProject();
  const before = await readFile(statusFile(project), "utf8");
  const draft = { file: "docs/IDEA.md", content: VALID_IDEA_EN };

  for (const [scenario, code] of [
    [{ write: draft, result: null, exitCode: 1 }, "IDEA2GO-AGENT-003"],
    [{ write: draft, result: null }, "IDEA2GO-AGENT-003"],
    [{ write: draft, result: { is_error: true, terminal_reason: "api_error", error: { message: "[API Error: 503]" } }, exitCode: 1 }, "IDEA2GO-AGENT-003"],
    [{ write: draft, result: { terminal_reason: "max_tokens" } }, "IDEA2GO-AGENT-003"],
    // Malformed terminal output: a missing or non-boolean is_error.
    [{ write: draft, noIsError: true }, "IDEA2GO-AGENT-003"],
    [{ write: draft, result: { is_error: "false" } }, "IDEA2GO-AGENT-003"],
    [{ write: draft, init: { permission_mode: "yolo" }, hangMs: 1500 }, "IDEA2GO-SECURITY-001"],
    [{ write: draft, hangMs: 60000 }, "IDEA2GO-AGENT-005"]
  ]) {
    await fake.scenario(scenario);
    await assert.rejects(orchestrator.turn({ agentId: "qwen-code", userMessage: "describe the idea", timeoutMs: 2000 }),
      agentError(code));
    assert.equal(await readFile(statusFile(project), "utf8"), before, "the project state is unchanged");
    await assert.rejects(access(path.join(project.root, "docs", "IDEA.md")), { code: "ENOENT" }, "no draft was imported");
  }
});

test("QWEN-TST-016: the complete IDEA -> REQUIREMENTS -> TASKS workflow", async () => {
  const { fake, project, orchestrator } = await qwenProject();
  const source = async (name, content) => {
    const file = path.join(fake.root, name);
    await writeFile(file, content, "utf8");
    return file;
  };
  const idea = await source("idea.md", VALID_IDEA_EN);
  const first = await orchestrator.turn({ agentId: "qwen-code", userMessage: `FAKE:WRITE ${idea}` });
  assert.equal(first.savedDraft, true, "the validated draft is saved into the project");
  assert.equal(first.resumed, false);
  assert.equal(await readFile(path.join(project.root, "docs", "IDEA.md"), "utf8"), VALID_IDEA_EN);
  assert.equal((await readSessions(project.root)).runs.idea.nativeSessionId, QWEN_SESSION);

  // The next turn of the stage resumes the native session.
  const question = await orchestrator.turn({ agentId: "qwen-code", userMessage: "please FAKE:ASK" });
  assert.equal(question.resumed, true);
  assert.equal(question.result.type, "question");
  assert.equal(question.savedDraft, false);
  const calls = await fake.calls();
  assert.equal(argument(calls[1].args, "--resume"), QWEN_SESSION);
  assert.equal(calls[1].cwd, calls[0].cwd, "the session is resumed in its workspace");

  assert.match((await decide(project.root, { action: "approve" })).message, /Stage 'idea' approved/u);

  // Stage 2 and stage 3 with the same pattern, each in its own session.
  const requirements = await source("requirements.md", VALID_REQUIREMENTS_EN);
  assert.equal((await orchestrator.turn({ agentId: "qwen-code", userMessage: `FAKE:WRITE ${requirements}` })).savedDraft, true);
  await decide(project.root, { action: "approve" });
  const tasks = await source("tasks.md", VALID_TASKS_EN);
  assert.equal((await orchestrator.turn({ agentId: "qwen-code", userMessage: `FAKE:WRITE ${tasks}` })).savedDraft, true);
  await decide(project.root, { action: "approve" });

  const status = await readJson(statusFile(project));
  assert.equal(status.revision, 3);
  assert.ok(Object.values(status.stages).every(stage => stage.state === "approved"));
  assert.deepEqual(Object.keys((await readSessions(project.root)).runs).sort(), ["idea", "requirements", "tasks"]);
  assert.equal((await orchestrator.turn({ agentId: "qwen-code", userMessage: "" })).workflowComplete, true);
});

test("QWEN-TST-017: switching between Codex and Qwen Code keeps state", async () => {
  const fake = await createFakeQwen();
  onTestFinished(() => rm(fake.root, { recursive: true, force: true }));
  const { project, orchestrator } = await projectFixture(fake, { codex: { executable: await fakeCodex(fake.bin) } });
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await decide(project.root, { action: "approve" });
  const before = await readFile(statusFile(project), "utf8");
  let run;

  // Codex starts the requirements stage in its own native thread.
  const codexTurn = await orchestrator.turn({ agentId: "codex", userMessage: "continue" });
  assert.equal(codexTurn.result.sessionId, CODEX_THREAD);
  run = (await readSessions(project.root)).runs.requirements;
  assert.equal(run.agentId, "codex");

  // The user switches (`idea2go agents use qwen-code`): the context is
  // restored in a new Qwen Code session; nothing else changes.
  const switched = await orchestrator.turn({ agentId: "qwen-code", userMessage: "FAKE:REPLY continue" });
  assert.equal(switched.restored, true);
  assert.equal(switched.resumed, false);
  run = (await readSessions(project.root)).runs.requirements;
  assert.equal(run.agentId, "qwen-code");
  assert.equal(run.nativeSessionId, QWEN_SESSION);
  assert.equal(run.transcript.length, 4, "the dialogue of the other agent survives");
  assert.equal(run.transcript[1].text, "Codex reply.");

  // The next turn resumes the Qwen Code session.
  const resumed = await orchestrator.turn({ agentId: "qwen-code", userMessage: "FAKE:REPLY go on" });
  assert.equal(resumed.resumed, true);
  assert.equal(argument((await fake.calls()).at(-1).args, "--resume"), QWEN_SESSION);

  // Back to Codex: a new thread, the same dialogue and documents.
  const back = await orchestrator.turn({ agentId: "codex", userMessage: "continue" });
  assert.equal(back.restored, true);
  assert.equal(back.resumed, false);
  run = (await readSessions(project.root)).runs.requirements;
  assert.equal(run.agentId, "codex");
  assert.equal(run.nativeSessionId, CODEX_THREAD);
  assert.equal(run.transcript.length, 8);
  assert.equal(await readFile(path.join(project.root, "docs", "IDEA.md"), "utf8"), VALID_IDEA_EN);
  assert.equal(await readFile(statusFile(project), "utf8"), before, "no state change during a switch");
});

test("QWEN-TST-015: the installer detects and selects the adapter", async () => {
  const fake = await createFakeQwen();
  onTestFinished(() => rm(fake.root, { recursive: true, force: true }));
  const withPath = async run => {
    const previous = process.env.PATH;
    process.env.PATH = `${fake.bin}${path.delimiter}${previous}`;
    try {
      return await run();
    } finally {
      process.env.PATH = previous;
    }
  };

  await withPath(async () => {
    const registry = await createRegistry({ adaptersRoot: path.join(SOURCE_ROOT, "adapters") });
    const detection = (await registry.detectAll()).find(item => item.id === "qwen-code");
    assert.deepEqual(detection, {
      id: "qwen-code", name: "Qwen Code", available: true, executable: fake.executable, version: "0.30.3",
      capabilities: await registry.get("qwen-code").getCapabilities()
    });

    // A non-interactive installation.
    const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-qwen-install-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const result = await installToProject({
      targetRoot: root, locale: "en", agentId: "qwen-code",
      agentConfig: { model: "qwen3-coder-plus", timeoutMs: 120000 }, webSearch: false
    });
    assert.equal((await readJson(path.join(root, ".agents", "config.json"))).activeAgent, "qwen-code");
    await access(path.join(result.resourceRoot, "adapters", "qwen-code", "launcher.mjs"));

    // An invalid configuration stops the installation before any write.
    const other = await mkdtemp(path.join(os.tmpdir(), "idea2go-qwen-install-"));
    onTestFinished(() => rm(other, { recursive: true, force: true }));
    await assert.rejects(installToProject({
      targetRoot: other, locale: "en", agentId: "qwen-code", agentConfig: { approvalMode: "yolo" }, webSearch: true
    }), error => error.code === "IDEA2GO-AGENT-004");
    await assert.rejects(access(path.join(other, ".agents")), { code: "ENOENT" });
  });

  // An interactive installation offers agent settings and manual entry.
  const run = (args, input, cwd) => spawnSync(process.execPath, [path.join(SOURCE_ROOT, "install.mjs"), ...args], {
    cwd, env: { ...process.env, PATH: `${fake.bin}${path.delimiter}${process.env.PATH}` }, input, encoding: "utf8"
  });
  const usage = run(["--agent"], "", os.tmpdir());
  assert.match(usage.stderr, /--agent <codex\|opencode\|deepseek-harness\|qwen-code\|zcode\|\.\.\.>/u);
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-qwen-install-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const installed = run(["--locale", "ru"], "5\n1\nn\n", root);
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /1\. Использовать настройки агента/u);
  assert.match(installed.stdout, /2\. Ввести идентификатор вручную/u);
  assert.match(installed.stdout, /- Агент: qwen-code/u);
  assert.match(installed.stdout, /- Модель: \(по умолчанию агента\)/u);
  assert.deepEqual((await readJson(path.join(root, ".agents", "config.json"))).agents, { "qwen-code": {} });
});

test("QWEN-REQ-010: the CLI commands operate without agent-specific logic", async () => {
  const fake = await createFakeQwen();
  // No executable path in the configuration: the CLI finds the fake on PATH.
  const project = await createInstalledProject("en", { agentId: "qwen-code" });
  onTestFinished(async () => {
    await removeProject(project.root);
    await rm(fake.root, { recursive: true, force: true });
  });
  // The argument parser of the CLI takes a value for --json.
  const cli = args => spawnSync(process.execPath, [path.join(project.resourceRoot, "cli", "idea2go.mjs"), ...args], {
    cwd: project.root, encoding: "utf8",
    env: { ...process.env, PATH: `${fake.bin}${path.delimiter}${process.env.PATH}` }
  });

  const listed = JSON.parse(cli(["agents", "list", "--json", "true"]).stdout).find(item => item.id === "qwen-code");
  assert.equal(listed.available, true);
  assert.equal(listed.version, "0.30.3");
  assert.equal(listed.capabilities.toolRestrictions, true);
  assert.match(cli(["agents", "list"]).stdout, /- qwen-code — Qwen Code: available \(0\.30\.3\)/u);
  assert.match(cli(["agents", "detect"]).stdout,
    /qwen-code: headless, structuredOutput, streaming, sessionResume, modelSelection, toolRestrictions/u);

  assert.equal(cli(["agents", "use", "qwen-code"]).status, 0);
  const doctor = JSON.parse(cli(["doctor", "--json", "true"]).stdout);
  assert.deepEqual(doctor.findings.filter(finding => finding.check.includes("qwen-code") || finding.check === "activeAgent"), [
    { check: "agent:qwen-code", ok: true, detail: `${fake.executable} (0.30.3)` },
    { check: "activeAgent", ok: true, detail: "qwen-code: available" }
  ]);
  assert.match(cli(["status"]).stdout, /Active agent: qwen-code/u);

  // One turn from the command line, then the decisions of the user.
  const started = cli(["start", "--message", "FAKE:REPLY hello from the CLI"]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  assert.match(started.stdout, /Agent:\nhello from the CLI/u);
  assert.equal(cli(["reject"]).status, 0);
  const idea = path.join(fake.root, "idea.md");
  await writeFile(idea, VALID_IDEA_EN, "utf8");
  const drafted = cli(["start", "--message", `FAKE:WRITE ${idea}`]);
  assert.equal(drafted.status, 0, drafted.stdout + drafted.stderr);
  assert.match(cli(["approve"]).stdout, /Stage 'idea' approved/u);
  assert.equal(cli(["reject", "idea"]).status, 0);
  assert.equal((await readJson(statusFile(project))).stages.idea.state, "draft");
});
