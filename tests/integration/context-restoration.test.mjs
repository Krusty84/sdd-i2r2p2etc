/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Context restoration: interview continuity never depends on the native
// session of the agent, and the restored dialogue is sized by the context
// budget of the selected model, not by a fixed message count. Every scenario
// below breaks the native session or the budget in a different way and checks
// the message the agent received, the workspace archive and the stored
// transcript. The mock agent stands in for the LLM; no paid API is contacted.

import assert from "node:assert/strict";
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { createRegistry } from "../../adapters/registry.mjs";
import { projectContext } from "../../core/validation/validator.mjs";
import { Orchestrator } from "../../orchestrator/orchestrator.mjs";
import { DIALOGUE_ARCHIVE } from "../../orchestrator/context.mjs";
import { readSessions, saveSessions } from "../../orchestrator/sessions.mjs";
import { createInstalledProject, removeProject } from "../helpers.mjs";

// `agents` overrides the agent configuration before the registry is created,
// the way `idea2go agents use` persists a change.
async function projectFixture(agents = {}) {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  const configFile = path.join(project.root, ".agents", "config.json");
  const config = JSON.parse(await readFile(configFile, "utf8"));
  config.agents = { ...config.agents, ...agents };
  await writeFile(configFile, JSON.stringify(config, null, 2) + "\n", "utf8");
  const registry = await createRegistry({
    adaptersRoot: path.join(project.resourceRoot, "adapters"),
    config
  });
  const { pluginRoot, workflow, messages } = await projectContext(project.root);
  const orchestrator = new Orchestrator({
    projectRoot: project.root, pluginRoot, workflow, messages, config, registry
  });
  return { project, orchestrator };
}

// The message the agent received in its last turn (the mock adapter records
// it in the workspace before it runs).
async function lastAgentMessage(project) {
  const run = (await readSessions(project.root)).runs.idea;
  return readFile(path.join(run.workspace, ".idea2go-mock", "input.md"), "utf8");
}

// A long stored interview, the way an earlier session leaves it. `agentId`
// "previous-agent" makes the next turn an agent switch as well.
async function seedDialogue(project, entries, agentId = "mock") {
  const sessions = await readSessions(project.root);
  const runId = "seeded-run";
  sessions.runs.idea = {
    runId,
    agentId,
    nativeSessionId: null,
    workspace: path.join(project.root, ".agents", "runs", runId, "workspace"),
    projectDraftDigest: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    transcript: entries
  };
  await saveSessions(project.root, sessions);
  return sessions.runs.idea.workspace;
}

const at = () => new Date().toISOString();
// Long messages (about 430 characters) so a seeded interview measurably
// outweighs a small test context window.
const longMessage = index => `turn ${String(index).padStart(2, "0")}: ${"detail ".repeat(60)}`;
const longTranscript = count => Array.from({ length: count }, (_, index) => ({
  role: index % 2 === 0 ? "user" : "agent", text: longMessage(index), at: at()
}));

// A fake Codex CLI that records the prompt it receives on stdin and replies
// in a fixed native thread, the way tests/fixtures do for Qwen Code.
async function fakeCodex() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "idea2go-codex-budget-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "codex");
  await writeFile(executable, [
    "#!/bin/sh",
    "if [ \"$1\" = \"--version\" ]; then printf '%s\\n' 'codex-cli test'; exit 0; fi",
    "cat > \"$(dirname \"$0\")/recorded-message.txt\"",
    "printf '%s\\n' '{\"type\":\"thread.started\",\"thread_id\":\"0199-fixture\"}'",
    "printf '%s\\n' '{\"type\":\"item.completed\",\"item\":{\"id\":\"item_1\",\"type\":\"agent_message\",\"text\":\"Codex reply.\"}}'",
    "printf '%s\\n' '{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}'",
    ""
  ].join("\n"), "utf8");
  await chmod(executable, 0o755);
  return { executable, recorded: path.join(directory, "recorded-message.txt") };
}

test("a restart without a valid native session restores the dialogue", async () => {
  const { project, orchestrator } = await projectFixture();
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first" });

  // Simulate a restart after the native session became invalid.
  const sessions = await readSessions(project.root);
  sessions.runs.idea.nativeSessionId = null;
  await saveSessions(project.root, sessions);

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY second" });
  assert.equal(outcome.restored, true);
  const message = await lastAgentMessage(project);
  assert.match(message, /This turn starts a new session\./u);
  assert.ok(message.includes("user: MOCK:REPLY first"));
  assert.ok(message.includes("agent: first"));
  assert.ok(message.includes("[User message]\nMOCK:REPLY second"));
});

test("a failed native session resumption does not lose the context", async () => {
  const { project, orchestrator } = await projectFixture();
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first" });

  // The agent's own session storage is gone, so resumption must fail.
  const run = (await readSessions(project.root)).runs.idea;
  await rm(path.join(run.workspace, ".idea2go-mock", "state.json"));

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY second" });
  assert.equal(outcome.restored, true);
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("user: MOCK:REPLY first"));
  assert.ok(message.includes("agent: first"));
  assert.ok(message.includes("[User message]\nMOCK:REPLY second"));
});

test("an adapter without native sessions receives the dialogue on every turn", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first" });

  const second = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY second" });
  assert.equal(second.restored, true, "every turn of a sessionless agent is a restoration");
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("user: MOCK:REPLY first"));
  assert.ok(message.includes("agent: first"));
  assert.ok(message.includes("[User message]\nMOCK:REPLY second"));
});

test("a retried message is restored once, never duplicated", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY setup" });

  // The turn fails after the input was persisted; the retry sends it again.
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:FAIL" }));
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:FAIL" }));

  const message = await lastAgentMessage(project);
  assert.equal(message.split("MOCK:FAIL").length - 1, 1, "the retried input appears once");
  assert.ok(message.includes("user: MOCK:REPLY setup"));
  assert.ok(message.includes("agent: setup"));
});

test("the complete dialogue is restored when it fits the context budget", async () => {
  const { project, orchestrator } = await projectFixture();
  const workspace = await seedDialogue(project, Array.from({ length: 40 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "agent", text: `turn ${String(index).padStart(2, "0")}`, at: at()
  })));

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY continue" });
  assert.equal(outcome.restored, true);
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("user: turn 00"),
    "more than twenty messages are restored: the budget, not the count, decides");
  assert.ok(message.includes("agent: turn 39"));
  assert.ok(!message.includes("earlier messages are stored"), "nothing was omitted");
  await assert.rejects(access(path.join(workspace, DIALOGUE_ARCHIVE)), { code: "ENOENT" },
    "no archive is written when the complete dialogue is delivered");
});

test("dialogue that exceeds the budget is windowed, reported and archived", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { contextWindowTokens: 8000 } });
  const workspace = await seedDialogue(project, longTranscript(30));

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY continue" });
  assert.equal(outcome.restored, true);
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("turn 29"), "the newest entries are replayed");
  assert.ok(!message.includes("turn 00"), "the oldest entries are not replayed");
  const omitted = Number(message.match(/\((\d+) earlier messages/u)?.[1]);
  const replayed = (message.match(/turn \d\d/gu) ?? []).length;
  assert.ok(omitted > 0);
  assert.equal(omitted + replayed, 30, "the report accounts for every stored message");
  assert.match(message, new RegExp(`complete dialogue is in ${DIALOGUE_ARCHIVE}`, "u"),
    "the message points the agent at the archive");

  const archive = await readFile(path.join(workspace, DIALOGUE_ARCHIVE), "utf8");
  assert.ok(archive.includes(longMessage(0)) && archive.includes(longMessage(29)),
    "the archive holds the complete transcript");
  assert.equal((await readSessions(project.root)).runs.idea.transcript.length, 32,
    "the stored history keeps everything and gains only this turn");
});

test("the adapter's known model window sizes the restoration", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { model: "mock-narrow" } });
  const workspace = await seedDialogue(project, longTranscript(30));

  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY continue" });
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("turn 29"), "the newest entries are replayed");
  assert.ok(!message.includes("turn 00"), "the oldest entries are not replayed");
  assert.match(message, /\(\d+ earlier messages/u, "the reduction is reported");
  await access(path.join(workspace, DIALOGUE_ARCHIVE));
});

test("an explicit contextWindowTokens override beats the adapter's known window", async () => {
  const { project, orchestrator } = await projectFixture({
    mock: { model: "mock-narrow", contextWindowTokens: 131072 }
  });
  await seedDialogue(project, longTranscript(30));

  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY continue" });
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("turn 00"), "the override window restores the complete dialogue");
  assert.ok(!message.includes("earlier messages are stored"));
});

test("an oversized user message is refused with a controlled error and kept in the history", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY setup" });

  const huge = "x".repeat(200000);
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: huge }), error =>
    error.name === "AgentError" && error.code === "IDEA2GO-AGENT-007" &&
    /does not fit the model context window/u.test(error.message));

  // The refused input is durable and never reached the agent.
  const stored = (await readSessions(project.root)).runs.idea.transcript;
  assert.ok(stored.some(entry => entry.text === huge));
  assert.ok(!(await lastAgentMessage(project)).includes("x".repeat(1000)),
    "the oversized message never reached the agent");

  // The next turn succeeds: the oversized entry is skipped, reported and
  // stays accessible in the archive.
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY recovered" });
  assert.equal(outcome.result.type, "message");
  const message = await lastAgentMessage(project);
  assert.ok(!message.includes("x".repeat(1000)), "an entry larger than the budget is never replayed");
  assert.match(message, /\(1 earlier message/u, "the skipped entry is reported");
  const workspace = (await readSessions(project.root)).runs.idea.workspace;
  const archive = await readFile(path.join(workspace, DIALOGUE_ARCHIVE), "utf8");
  assert.ok(archive.includes(huge), "the oversized message stays accessible in the archive");
});

test("the context budget is agent-independent: a codex turn gets the same windowed restoration", async () => {
  const fake = await fakeCodex();
  const { project, orchestrator } = await projectFixture({
    codex: { executable: fake.executable, contextWindowTokens: 8000 }
  });
  const workspace = await seedDialogue(project, longTranscript(30), "previous-agent");

  const outcome = await orchestrator.turn({ agentId: "codex", userMessage: "continue" });
  assert.equal(outcome.restored, true);
  assert.equal(outcome.result.sessionId, "0199-fixture");
  const message = await readFile(fake.recorded, "utf8");
  assert.ok(message.includes("turn 29"), "the newest entries are replayed");
  assert.ok(!message.includes("turn 00"), "the oldest entries are not replayed");
  assert.match(message, new RegExp(`\\(\\d+ earlier messages .*${DIALOGUE_ARCHIVE}`, "u"),
    "the reduction is reported and points at the archive");
  const archive = await readFile(path.join(workspace, DIALOGUE_ARCHIVE), "utf8");
  assert.ok(archive.includes(longMessage(0)) && archive.includes(longMessage(29)));
});
