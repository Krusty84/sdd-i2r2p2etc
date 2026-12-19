/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Context restoration: interview continuity never depends on the native
// session of the agent. When a new session is created, the complete stored
// dialogue is delivered as a workspace file (prior-dialogue.md) together
// with a brief instruction that points at the available workspace files.
// The request itself never embeds the history, and nothing predicts a
// context overflow: the agent manages its own context window. Every
// scenario below breaks the native session in a different way and checks
// the message the agent received, the workspace archive and the stored
// transcript. The mock agent stands in for the LLM; no paid API is contacted.

import assert from "node:assert/strict";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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

// The dialogue archive of the idea stage run.
async function readArchive(project) {
  const workspace = (await readSessions(project.root)).runs.idea.workspace;
  return readFile(path.join(workspace, DIALOGUE_ARCHIVE), "utf8");
}

const at = () => new Date().toISOString();

test("a first turn without prior dialogue restores nothing", async () => {
  const { project, orchestrator } = await projectFixture();
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first" });
  assert.equal(outcome.restored, false);

  const message = await lastAgentMessage(project);
  assert.ok(!message.includes("Restore the stage context using the available workspace files:"),
    "no restore instruction without prior dialogue");
  const workspace = (await readSessions(project.root)).runs.idea.workspace;
  await assert.rejects(access(path.join(workspace, DIALOGUE_ARCHIVE)), { code: "ENOENT" },
    "no archive is written when the stage holds no prior dialogue");
});

test("a restart without a valid native session restores the dialogue through the archive", async () => {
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
  assert.ok(message.includes("Restore the stage context using the available workspace files:"),
    "a brief instruction replaces the embedded dialogue");
  assert.ok(message.includes(`- ${DIALOGUE_ARCHIVE}`), "the message points at the dialogue archive");
  assert.ok(!message.includes("MOCK:REPLY first"), "no stored dialogue is embedded in the message");
  assert.ok(message.includes("[User message]\nMOCK:REPLY second"), "the current input travels separately");

  const archive = await readArchive(project);
  assert.match(archive, /## user — .*\n\nMOCK:REPLY first$/mu,
    "the archive holds the complete stored dialogue");
  assert.match(archive, /## agent — .*\n\nfirst$/mu);
  assert.ok(!archive.includes("MOCK:REPLY second"), "the current input is not archived history");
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
  assert.ok(!message.includes("MOCK:REPLY first"), "no stored dialogue is embedded in the message");
  assert.ok(message.includes(`- ${DIALOGUE_ARCHIVE}`));
  assert.ok(message.includes("[User message]\nMOCK:REPLY second"));
  const archive = await readArchive(project);
  assert.match(archive, /## user — .*\n\nMOCK:REPLY first$/mu);
});

test("an adapter without native sessions gets the restoration on every turn", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first" });

  const second = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY second" });
  assert.equal(second.restored, true, "every turn of a sessionless agent is a restoration");
  const message = await lastAgentMessage(project);
  assert.ok(message.includes("Restore the stage context using the available workspace files:"));
  assert.ok(!message.includes("MOCK:REPLY first"), "the stored dialogue stays out of the message");
  assert.ok(message.includes("[User message]\nMOCK:REPLY second"));
  const archive = await readArchive(project);
  assert.ok(archive.includes("MOCK:REPLY first"), "the archive holds the dialogue of the earlier turn");
  assert.ok(!archive.includes("MOCK:REPLY second"), "the current input is delivered separately, not archived");
});

test("a retried message is stored once and delivered once", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY setup" });

  // The turn fails after the input was persisted; the retry sends it again.
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:FAIL" }));
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:FAIL" }));

  const message = await lastAgentMessage(project);
  assert.equal(message.split("MOCK:FAIL").length - 1, 1, "the retried input is delivered once");
  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.equal(transcript.filter(entry => entry.text === "MOCK:FAIL").length, 1,
    "a retry never duplicates the stored record");
  const archive = await readArchive(project);
  assert.equal(archive.split("MOCK:FAIL").length - 1, 1, "the archive holds one record of the retry");
  assert.ok(archive.includes("MOCK:REPLY setup"), "the earlier dialogue stays in the archive");
});

test("a thousand-message history is preserved without loss", async () => {
  const { project, orchestrator } = await projectFixture();
  const workspace = await seedDialogue(project, Array.from({ length: 1000 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "agent", text: `turn ${String(index).padStart(4, "0")}`, at: at()
  })));

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY continue" });
  assert.equal(outcome.restored, true);
  assert.equal(outcome.result.type, "message");

  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.equal(transcript.length, 1002, "the stored history keeps everything and gains only this turn");

  const archive = await readFile(path.join(workspace, DIALOGUE_ARCHIVE), "utf8");
  assert.ok(archive.includes("turn 0000") && archive.includes("turn 0999"),
    "the archive holds the complete thousand-message history");

  const message = await lastAgentMessage(project);
  assert.ok(!message.includes("turn 0000") && !message.includes("turn 0999"),
    "no stored message is embedded in the request");
  assert.ok(message.includes(`- ${DIALOGUE_ARCHIVE}`));
});

test("a very large message reaches the agent: no overflow is predicted", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY setup" });

  const huge = "x".repeat(200000);
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: huge });
  assert.equal(outcome.result.type, "message", "no preemptive refusal interrupts the turn");

  const message = await lastAgentMessage(project);
  assert.ok(message.includes(huge), "the complete input is delivered to the agent");
  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.ok(transcript.some(entry => entry.text === huge), "the input is kept in the stored history");
});

test("an agent failure keeps the history and the project intact", async () => {
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY setup" });

  const artifactPath = path.join(project.root, "docs", "IDEA.md");
  const statusPath = path.join(project.root, ".agents", "STATUS.json");
  const artifactBefore = await readFile(artifactPath, "utf8").catch(() => null);
  const statusBefore = await readFile(statusPath, "utf8");

  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:FAIL" }),
    error => error.name === "AgentError" && error.code === "IDEA2GO-AGENT-003");

  const stored = (await readSessions(project.root)).runs.idea.transcript;
  assert.ok(stored.some(entry => entry.text === "MOCK:FAIL"), "the failed input stays in the history");
  assert.equal(await readFile(artifactPath, "utf8").catch(() => null), artifactBefore,
    "the project artifact is untouched");
  assert.equal(await readFile(statusPath, "utf8"), statusBefore,
    "the workflow state is untouched");

  // The next turn recovers; the failed attempt stays in the archive.
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY recovered" });
  assert.equal(outcome.result.type, "message");
  const archive = await readArchive(project);
  assert.ok(archive.includes("MOCK:FAIL"), "the failed attempt stays accessible in the archive");
});

test("the restore instruction lists only the files available in the workspace", async () => {
  const { project, orchestrator } = await projectFixture();
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first" });
  const sessions = await readSessions(project.root);
  sessions.runs.idea.nativeSessionId = null;
  await saveSessions(project.root, sessions);

  // The idea stage has no approved upstream documents and no draft.
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY second" });
  let message = await lastAgentMessage(project);
  assert.ok(message.includes("- AGENTS.md"), "the stage instructions file is listed");
  assert.ok(message.includes(`- ${DIALOGUE_ARCHIVE}`));
  assert.ok(!message.includes("- docs/IDEA.md"), "no upstream document is listed on the first stage");

  // A draft in the workspace becomes an available artifact.
  const workspace = (await readSessions(project.root)).runs.idea.workspace;
  await mkdir(path.join(workspace, "docs"), { recursive: true });
  await writeFile(path.join(workspace, "docs", "IDEA.md"), "# Draft\n", "utf8");
  const after = await readSessions(project.root);
  after.runs.idea.nativeSessionId = null;
  await saveSessions(project.root, after);

  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY third" });
  message = await lastAgentMessage(project);
  assert.ok(message.includes("- docs/IDEA.md"), "the workspace draft is listed as an available artifact");
});
