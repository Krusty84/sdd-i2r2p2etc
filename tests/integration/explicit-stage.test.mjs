/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// `idea2go <stage> start|approve|reject`: the named stage binds the command.
// The stage state is checked under the lock of the operation, so a decision
// that lands after the command is parsed never moves the command to another
// stage, and a refused start never reaches the agent. The mock agent runs;
// no paid API is contacted.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { onTestFinished, test } from "bun:test";

import { createRegistry } from "../../adapters/registry.mjs";
import { parseArguments } from "../../cli/args.mjs";
import { executeControlCommand } from "../../core/workflow/controller.mjs";
import { Orchestrator } from "../../orchestrator/orchestrator.mjs";
import { readSessions } from "../../orchestrator/sessions.mjs";
import {
  createInstalledProject, removeProject, writeArtifact,
  VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN
} from "../helpers.mjs";

const decide = (projectRoot, command) => executeControlCommand({ cwd: projectRoot, command });

async function fixture(locale = "en") {
  const project = await createInstalledProject(locale);
  onTestFinished(() => removeProject(project.root));
  const config = JSON.parse(await readFile(path.join(project.root, ".agents", "config.json"), "utf8"));
  const registry = await createRegistry({
    adaptersRoot: path.join(project.resourceRoot, "adapters"), config
  });
  const { pluginRoot, workflow, messages } = await (await import("../../core/validation/validator.mjs"))
    .projectContext(project.root);
  return { project, projectRoot: project.root, pluginRoot, workflow, messages, config, registry };
}

const statusFile = ({ projectRoot }) => path.join(projectRoot, ".agents", "STATUS.json");
const readStatusText = async context => readFile(statusFile(context), "utf8");
const states = status => Object.fromEntries(
  Object.entries(JSON.parse(status).stages).map(([id, value]) => [id, value.state])
);

// The registry with a mock adapter whose method calls are recorded: a refused
// start must not reach the adapter at all.
function recorded(registry) {
  const calls = [];
  const adapter = registry.get("mock");
  return {
    calls,
    get: () => new Proxy(adapter, {
      get(target, property) {
        const value = target[property];
        return typeof value !== "function" ? value : (...arguments_) => {
          calls.push(String(property));
          return value.apply(target, arguments_);
        };
      }
    })
  };
}

async function approveAll(context) {
  for (const [stage, content] of [["idea", VALID_IDEA_EN], ["requirements", VALID_REQUIREMENTS_EN], ["tasks", VALID_TASKS_EN]]) {
    await writeArtifact(context.projectRoot, `${stage.toUpperCase()}.md`, content);
    await decide(context.projectRoot, { action: "approve" });
  }
}

const notDraft = (stageId, state, current) => error => error.code === "IDEA2GO-STATE-001" && error.message ===
  `Stage '${stageId}' is ${state}. A dialogue runs only in a draft stage. The current stage is '${current}'.`;

test("a named start of a locked or approved stage is refused before the adapter is called", async () => {
  const context = await fixture();
  const adapter = recorded(context.registry);
  const orchestrator = new Orchestrator({ ...context, registry: adapter });
  const turn = stageId => orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY hello", stageId });

  await assert.rejects(turn("tasks"), notDraft("tasks", "locked", "idea"));
  assert.deepEqual(adapter.calls, []);

  // idea is approved; requirements is the draft stage now.
  await writeArtifact(context.projectRoot, "IDEA.md", VALID_IDEA_EN);
  await decide(context.projectRoot, { action: "approve" });
  const before = await readStatusText(context);
  await assert.rejects(turn("idea"), notDraft("idea", "approved", "requirements"));
  assert.deepEqual(adapter.calls, []);
  assert.equal(await readStatusText(context), before);
  await assert.rejects(access(path.join(context.projectRoot, ".agents", "sessions.json")), { code: "ENOENT" });
});

test("a named start runs the dialogue on the named draft stage", async () => {
  const context = await fixture();
  const orchestrator = new Orchestrator(context);

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY hello", stageId: "idea" });
  assert.equal(outcome.stage, "idea");
  assert.equal(outcome.result.content, "hello");
  assert.equal((await readSessions(context.projectRoot)).runs.idea.transcript.length, 2);
});

test("after the last approval a plain start reports completion and a named start is refused", async () => {
  const context = await fixture();
  const adapter = recorded(context.registry);
  const orchestrator = new Orchestrator({ ...context, registry: adapter });
  await approveAll(context);

  const complete = await orchestrator.turn({ agentId: "mock", userMessage: "" });
  assert.equal(complete.workflowComplete, true);
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "", stageId: "tasks" }),
    notDraft("tasks", "approved", "tasks"));
  assert.deepEqual(adapter.calls, []);
});

test("a named start of an unknown stage is refused", async () => {
  const context = await fixture();
  const orchestrator = new Orchestrator(context);
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY hello", stageId: "architecture" }),
    notDraft("architecture", "unknown", "idea"));
});

test("a refused named start names the stage in Russian", async () => {
  const context = await fixture("ru");
  const orchestrator = new Orchestrator(context);
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "Опиши идею", stageId: "requirements" }),
    error => error.code === "IDEA2GO-STATE-001" && error.message ===
      "Этап 'requirements' в состоянии locked. Диалог возможен только для этапа в состоянии draft. Текущий этап — 'idea'.");
});

test("a decision that lands after the parsing does not move a named command to another stage", async () => {
  const context = await fixture();
  const { projectRoot } = context;
  await writeArtifact(projectRoot, "IDEA.md", VALID_IDEA_EN);
  await writeArtifact(projectRoot, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  // Parsed while idea is the draft stage.
  const approve = parseArguments(["idea", "approve"]);
  const reject = parseArguments(["idea", "reject"]);
  const start = parseArguments(["idea", "start"]);
  const adapter = recorded(context.registry);
  const orchestrator = new Orchestrator({ ...context, registry: adapter });

  // Another process approves idea before the lock is granted.
  await decide(projectRoot, { action: "approve" });
  const before = await readStatusText(context);

  await assert.rejects(decide(projectRoot, { action: approve.command, stageId: approve.stageId }),
    { code: "IDEA2GO-STATE-001" });
  await assert.rejects(
    orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY hello", stageId: start.stageId }),
    notDraft("idea", "approved", "requirements")
  );
  assert.equal(await readStatusText(context), before, "requirements stays draft");
  assert.deepEqual(adapter.calls, []);

  // The named reject also stays on idea: the approved stage is reopened.
  const reopened = await decide(projectRoot, { action: reject.command, stageId: reject.stageId });
  assert.match(reopened.message, /Stage 'idea' reopened/u);
  assert.deepEqual(states(await readStatusText(context)),
    { idea: "draft", requirements: "locked", tasks: "locked" });
});

test("a command without a stage decides on the current stage", async () => {
  const context = await fixture();
  const { projectRoot } = context;
  await writeArtifact(projectRoot, "IDEA.md", VALID_IDEA_EN);
  await writeArtifact(projectRoot, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  const plain = parseArguments(["approve"]);
  await decide(projectRoot, { action: "approve" });

  const result = await decide(projectRoot, { action: plain.command });
  assert.match(result.message, /Stage 'requirements' approved/u);
});

test("the installed CLI rejects extra arguments without approving a valid idea draft", async () => {
  const { projectRoot } = await fixture();
  await writeArtifact(projectRoot, "IDEA.md", VALID_IDEA_EN);
  const run = argv => spawnSync(path.join(projectRoot, "idea2go"), argv,
    { cwd: projectRoot, encoding: "utf8" });
  const snapshot = () => Promise.all([
    readFile(path.join(projectRoot, ".agents", "STATUS.json")),
    readFile(path.join(projectRoot, ".agents", "TRACE.json")),
    readdir(path.join(projectRoot, "docs")),
    readFile(path.join(projectRoot, "docs", "IDEA.md"))
  ]);
  const before = await snapshot();

  for (const argv of [
    ["approve", "requirements"], ["approve", "anything"], ["approve", "--agent", "codex"],
    ["status", "anything"], ["validate", "anything"]
  ]) {
    const result = run(argv);
    assert.equal(result.status, 2, argv.join(" "));
    assert.match(result.stderr, /IDEA2GO-CLI-001/u);
    assert.deepEqual(await snapshot(), before);
  }
  assert.match(run(["approve"]).stdout, /^Stage 'idea' approved\./u);
});

test("the installed CLI binds a named command to the stage and shows the syntax", async () => {
  const context = await fixture();
  const { projectRoot } = context;
  const run = (argv, options = {}) => spawnSync(path.join(projectRoot, "idea2go"), argv,
    { cwd: projectRoot, encoding: "utf8", ...options });

  const help = run(["help"]);
  assert.equal(help.status, 0);
  for (const line of [
    "idea2go [<stage>] <command> [options]", "[<stage>] start [--agent <id>] [--message <text>] [--timeout <s>]",
    "  [<stage>] approve\n", "  [<stage>] reject ", "reject [idea|requirements|tasks]\n"
  ]) {
    assert.ok(help.stdout.includes(line), line);
  }

  // A refused start exits with code 1 and starts no agent session.
  const refused = run(["tasks", "start", "--message", "MOCK:REPLY hello"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout,
    "IDEA2GO-STATE-001\n\nStage 'tasks' is locked. A dialogue runs only in a draft stage. The current stage is 'idea'.\n");
  // The interactive mode refuses before it prints anything else.
  assert.equal(run(["tasks", "start"], { input: "" }).stdout, refused.stdout);
  await assert.rejects(access(path.join(projectRoot, ".agents", "sessions.json")), { code: "ENOENT" });

  // The start options reach the named stage unchanged.
  const started = run(["idea", "start", "--agent", "mock", "--message", "MOCK:REPLY hello", "--timeout", "30"]);
  assert.equal(started.status, 0, started.stdout + started.stderr);
  assert.match(started.stdout, /Agent:\nhello\n/u);
  const interactive = run(["idea", "start"], { input: "/exit\n" });
  assert.equal(interactive.status, 0, interactive.stdout + interactive.stderr);
  assert.match(interactive.stdout, /^Stage: idea \(draft\)\n/u);

  await writeArtifact(projectRoot, "IDEA.md", VALID_IDEA_EN);
  const locked = run(["requirements", "approve"]);
  assert.equal(locked.status, 1);
  assert.match(locked.stdout,
    /IDEA2GO-STATE-001\n\nTransition is not allowed\.\n\nTransition not allowed:\nrequirements\.locked -> approve/u);
  assert.match(run(["idea", "approve"]).stdout, /^Stage 'idea' approved\./u);
  assert.match(run(["idea", "reject"]).stdout, /^Stage 'idea' reopened in draft for revision\./u);
  assert.equal(states(await readStatusText(context)).idea, "draft");

  for (const argv of [["idea"], ["idea", "status"], ["architecture", "start"], ["tasks", "reject", "idea"]]) {
    const usage = run(argv);
    assert.equal(usage.status, 2, argv.join(" "));
    assert.match(usage.stderr, /IDEA2GO-CLI-001/u);
  }
});

test("the installed CLI reports a refused named command in Russian", async () => {
  const context = await fixture("ru");
  const run = argv => spawnSync(path.join(context.projectRoot, "idea2go"), argv,
    { cwd: context.projectRoot, encoding: "utf8" });

  const refused = run(["tasks", "start", "--message", "Опиши идею"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout,
    "IDEA2GO-STATE-001\n\nЭтап 'tasks' в состоянии locked. Диалог возможен только для этапа в состоянии draft. Текущий этап — 'idea'.\n");
  const locked = run(["requirements", "approve"]);
  assert.equal(locked.status, 1);
  assert.match(locked.stdout, /^IDEA2GO-STATE-001\n\nПереход состояния запрещён\./u);
});
