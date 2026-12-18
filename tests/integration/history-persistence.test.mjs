/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// The interview history survives process death: the user input is durable
// before the agent runs, the reply is durable right after it arrives, and
// the message order survives a restart. The mock agent stands in for the
// LLM; no paid API is contacted.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { createRegistry } from "../../adapters/registry.mjs";
import { projectContext } from "../../core/validation/validator.mjs";
import { Orchestrator } from "../../orchestrator/orchestrator.mjs";
import { SESSIONS_FILE, readSessions } from "../../orchestrator/sessions.mjs";
import { createInstalledProject, removeProject } from "../helpers.mjs";

async function projectFixture() {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  const config = JSON.parse(await readFile(path.join(project.root, ".agents", "config.json"), "utf8"));
  const registry = await createRegistry({
    adaptersRoot: path.join(project.resourceRoot, "adapters"),
    config
  });
  const { pluginRoot, workflow, messages } = await projectContext(project.root);
  const orchestrator = new Orchestrator({
    projectRoot: project.root, pluginRoot, workflow, messages, config, registry
  });
  return { project, orchestrator, config, registry, pluginRoot, workflow, messages };
}

test("a termination during the agent request does not lose the user input", async () => {
  const { project, orchestrator } = await projectFixture();

  // The agent hangs; the timeout kills the turn the way a termination would.
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:HANG", timeoutMs: 1500 }),
    error => error.code === "IDEA2GO-AGENT-005");

  // The raw file on disk proves the input was persisted before the request.
  const onDisk = JSON.parse(await readFile(path.join(project.root, SESSIONS_FILE), "utf8"));
  const unanswered = onDisk.runs.idea.transcript;
  assert.equal(unanswered.length, 1, "the unanswered input is durable on disk");
  assert.equal(unanswered[0].role, "user");
  assert.equal(unanswered[0].text, "MOCK:HANG");

  // A retry with new input keeps the earlier attempt and appends the reply.
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY recovered" });
  assert.equal(outcome.result.type, "message");
  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.deepEqual(transcript.map(entry => [entry.role, entry.text]), [
    ["user", "MOCK:HANG"],
    ["user", "MOCK:REPLY recovered"],
    ["agent", "recovered"]
  ], "the failed attempt, the retry and the reply keep their order");
});

test("the history continues in order after a restart", async () => {
  const fixture = await projectFixture();
  const { project, config } = fixture;
  await fixture.orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first" });

  // A fresh orchestrator is an application restart: it reads the same history.
  const restarted = new Orchestrator({
    projectRoot: project.root, pluginRoot: fixture.pluginRoot, workflow: fixture.workflow,
    messages: fixture.messages, config, registry: fixture.registry
  });
  await restarted.turn({ agentId: "mock", userMessage: "MOCK:REPLY second" });

  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.deepEqual(transcript.map(entry => [entry.role, entry.text]), [
    ["user", "MOCK:REPLY first"],
    ["agent", "first"],
    ["user", "MOCK:REPLY second"],
    ["agent", "second"]
  ]);
});
