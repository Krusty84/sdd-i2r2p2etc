/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Context restoration: interview continuity never depends on the native
// session of the agent. Every scenario below breaks the native session in a
// different way and checks that the next turn still receives the stage
// instructions, the current artifact data and the prior dialogue. The mock
// agent stands in for the LLM; no paid API is contacted.

import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { createRegistry } from "../../adapters/registry.mjs";
import { projectContext } from "../../core/validation/validator.mjs";
import { Orchestrator } from "../../orchestrator/orchestrator.mjs";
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

test("a restored dialogue is bounded and reports the omitted history", async () => {
  const { project, orchestrator } = await projectFixture();

  // A long stored interview, the way an earlier session leaves it.
  const sessions = await readSessions(project.root);
  const runId = "long-run";
  sessions.runs.idea = {
    runId,
    agentId: "mock",
    nativeSessionId: null,
    workspace: path.join(project.root, ".agents", "runs", runId, "workspace"),
    projectDraftDigest: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    transcript: Array.from({ length: 30 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "agent",
      text: `turn ${index}`, at: new Date().toISOString()
    }))
  };
  await saveSessions(project.root, sessions);

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY continue" });
  assert.equal(outcome.restored, true);
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("(10 earlier messages are stored in the Idea2Go history and are omitted here.)"),
    "the truncation is visible");
  assert.ok(message.includes("user: turn 10"), "the newest window entry is replayed");
  assert.ok(message.includes("agent: turn 29"));
  assert.ok(!message.includes("turn 3"), "entries outside the window are not replayed");

  // The stored history itself stays complete.
  assert.equal((await readSessions(project.root)).runs.idea.transcript.length, 32);
});
