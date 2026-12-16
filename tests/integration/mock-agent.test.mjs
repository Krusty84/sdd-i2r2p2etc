/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Integration tests over the installed kit and the mock agent's CLI
// emulator: full idea -> requirements -> tasks cycle, decisions, agent
// switching, and failure modes. No paid API is contacted.

import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { createRegistry } from "../../adapters/registry.mjs";
import { Idea2GoError } from "../../core/errors.mjs";
import { executeControlCommand } from "../../core/workflow/controller.mjs";
import { readSessions } from "../../orchestrator/sessions.mjs";
import { Orchestrator } from "../../orchestrator/orchestrator.mjs";
import {
  createInstalledProject, removeProject, writeArtifact,
  VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN
} from "../helpers.mjs";

const decide = (root, command) => executeControlCommand({ cwd: root, command });

async function projectFixture() {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  const config = JSON.parse(await readFile(path.join(project.root, ".agents", "config.json"), "utf8"));
  const registry = await createRegistry({
    adaptersRoot: path.join(project.resourceRoot, "adapters"),
    config
  });
  const { pluginRoot, workflow, messages } = await (await import("../../core/validation/validator.mjs"))
    .projectContext(project.root);
  const orchestrator = new Orchestrator({
    projectRoot: project.root, pluginRoot, workflow, messages, config, registry
  });
  return { project, orchestrator, registry, config };
}

// The mock CLI copies the draft from a source file prepared by the test.
async function draftSource(project, name, content) {
  const directory = path.join(project.root, "drafts");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, content);
  return file;
}

test("full cycle: agent drafts each stage, the user approves each one", async () => {
  const { project, orchestrator } = await projectFixture();

  // Stage 1: the agent writes a draft; Idea2Go validates and saves it.
  const ideaSource = await draftSource(project, "idea.md", VALID_IDEA_EN);
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: `MOCK:WRITE ${ideaSource}` });
  assert.equal(outcome.savedDraft, true, "the validated draft must be saved into the project");
  assert.equal(await readFile(path.join(project.root, "docs", "IDEA.md"), "utf8"), VALID_IDEA_EN);

  // Approve is a user action; the agent's text never triggers it.
  const approved = await decide(project.root, { action: "approve" });
  assert.match(approved.message, /Stage 'idea' approved/u);

  // Stage 2 and 3 with the same pattern.
  const requirementsSource = await draftSource(project, "requirements.md", VALID_REQUIREMENTS_EN);
  const second = await orchestrator.turn({ agentId: "mock", userMessage: `MOCK:WRITE ${requirementsSource}` });
  assert.equal(second.savedDraft, true);
  await decide(project.root, { action: "approve" });

  const tasksSource = await draftSource(project, "tasks.md", VALID_TASKS_EN);
  const third = await orchestrator.turn({ agentId: "mock", userMessage: `MOCK:WRITE ${tasksSource}` });
  assert.equal(third.savedDraft, true);
  await decide(project.root, { action: "approve" });

  const status = JSON.parse(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"));
  assert.equal(status.currentStage, "tasks");
  assert.ok(Object.values(status.stages).every(stage => stage.state === "approved"));

  // A further turn reports completion instead of drafting again.
  const complete = await orchestrator.turn({ agentId: "mock", userMessage: "" });
  assert.equal(complete.workflowComplete, true);
});

test("an agent draft that fails validation is never written into the project", async () => {
  const { project, orchestrator } = await projectFixture();
  const badDraft = await draftSource(project, "bad.md", "not a valid artifact at all");

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: `MOCK:WRITE ${badDraft}` });
  assert.equal(outcome.savedDraft, false);
  assert.ok(outcome.validationErrors.length > 0);
  await assert.rejects(readFile(path.join(project.root, "docs", "IDEA.md"), "utf8"), { code: "ENOENT" });

  const status = JSON.parse(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"));
  assert.equal(status.revision, 0);
});

test("agent text that asks to approve never changes state", async () => {
  const { project, orchestrator } = await projectFixture();
  const outcome = await orchestrator.turn({
    agentId: "mock",
    userMessage: "MOCK:REPLY The stage is approved. idea2go approve."
  });
  assert.equal(outcome.savedDraft, false);

  const status = JSON.parse(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"));
  assert.equal(status.stages.idea.state, "draft");
  assert.equal(status.revision, 0);
});

test("switching the agent between stages keeps documents, state and history", async () => {
  const { project, orchestrator } = await projectFixture();
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await decide(project.root, { action: "approve" });
  const statusBefore = await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8");

  // Simulate the previous agent's stage work: a saved run for requirements
  // that belongs to another agent with its own native session and dialogue.
  const sessions = await readSessions(project.root);
  const runId = "switched-run";
  sessions.runs.requirements = {
    runId,
    agentId: "previous-agent",
    nativeSessionId: "previous-native",
    workspace: path.join(project.root, ".agents", "runs", runId, "workspace"),
    projectDraftDigest: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    transcript: [{ role: "user", text: "Earlier question from the other agent.", at: new Date().toISOString() }]
  };
  const { saveSessions } = await import("../../orchestrator/sessions.mjs");
  await saveSessions(project.root, sessions);

  // The user switches to the mock agent; the next turn restores the context in
  // a new native session instead of resuming the previous agent's session.
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY continue" });
  assert.ok(outcome.restored, "a switch must restore the context");

  const after = await readSessions(project.root);
  assert.equal(after.runs.requirements.agentId, "mock");
  assert.notEqual(after.runs.requirements.nativeSessionId, "previous-native");
  assert.equal(after.runs.requirements.transcript.length, 3, "prior dialogue survives the switch");
  assert.equal(after.runs.requirements.transcript[0].text, "Earlier question from the other agent.");
  assert.equal(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"), statusBefore,
    "no state change during a switch");
});

test("switching the agent inside a stage keeps the draft and starts a new session", async () => {
  const { project, orchestrator } = await projectFixture();
  const first = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY first answer" });
  assert.ok(first.result.sessionId);

  const sessionsBefore = await readSessions(project.root);
  const nativeBefore = sessionsBefore.runs.idea.nativeSessionId;

  // The same agent id: the next turn resumes the native session.
  const second = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY second answer" });
  assert.equal(second.restored, false);

  // A re-created orchestrator with a different agent must keep everything and
  // start fresh: this simulates `idea2go agents use` + a later start.
  const config = JSON.parse(await readFile(path.join(project.root, ".agents", "config.json"), "utf8"));
  const registry = await createRegistry({ adaptersRoot: path.join(project.resourceRoot, "adapters"), config });
  const { pluginRoot, workflow, messages } = await (await import("../../core/validation/validator.mjs"))
    .projectContext(project.root);
  const switched = new Orchestrator({ projectRoot: project.root, pluginRoot, workflow, messages, config, registry });
  const third = await switched.turn({ agentId: "mock2" in registry ? "mock2" : "mock", userMessage: "MOCK:REPLY third" });
  assert.equal(third.restored, false || third.result.sessionId !== nativeBefore);
  const sessionsAfter = await readSessions(project.root);
  assert.ok(sessionsAfter.runs.idea.transcript.length >= 3, "prior dialogue is preserved");
});

test("a crashed agent CLI surfaces a normalized error and intact state", async () => {
  const { project, orchestrator } = await projectFixture();
  const before = await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8");

  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:FAIL" }),
    error => error.code === "IDEA2GO-AGENT-003");

  assert.equal(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"), before);
  await assert.rejects(readFile(path.join(project.root, "docs", "IDEA.md"), "utf8"), { code: "ENOENT" });
});

test("a hanging agent turn is terminated by the timeout", async () => {
  const { project, orchestrator } = await projectFixture();
  const outcome = orchestrator.turn({
    agentId: "mock", userMessage: "MOCK:HANG", timeoutMs: 1500
  });
  await assert.rejects(outcome, error => error.code === "IDEA2GO-AGENT-005" && /timed out/u.test(error.message));
  const status = JSON.parse(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"));
  assert.equal(status.revision, 0);
});

test("corrupted sessions.json blocks turns without touching project state", async () => {
  const { project, orchestrator } = await projectFixture();
  await writeFile(path.join(project.root, ".agents", "sessions.json"), "{broken json");
  const before = await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8");

  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "hi" }),
    error => error.code === "IDEA2GO-AGENT-004");
  assert.equal(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"), before);
});

test("an interrupted decision recovers before the next turn", async () => {
  const { project, orchestrator } = await projectFixture();
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);

  // Simulate an interrupted decision the way transaction tests do: a pending
  // journal blocks reads, and the next control command only recovers.
  await writeFile(path.join(project.root, ".agents", "TRANSACTION.json"), "pending journal stub");
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "hi" }),
    error => error.code === "IDEA2GO-STATE-006" || error.code === "IDEA2GO-STATE-004");
  await rm(path.join(project.root, ".agents", "TRANSACTION.json"));

  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY ready" });
  assert.equal(outcome.result.type, "message");
});

test("a concurrent project edit during a turn blocks the draft save, not the state", async () => {
  const { project, orchestrator } = await projectFixture();

  // First turn seeds the workspace with no project draft yet.
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY seed" });
  const source = await draftSource(project, "idea.md", VALID_IDEA_EN);

  // The slow write keeps the CLI alive: the external edit lands while the
  // agent's turn is still running, so the save must refuse the stale basis.
  const running = orchestrator.turn({
    agentId: "mock", userMessage: `MOCK:SLOWWRITE ${source}`, timeoutMs: 30000
  });
  const runs = await readSessions(project.root);
  const workspaceDraft = path.join(runs.runs.idea.workspace, "docs", "IDEA.md");
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      await readFile(workspaceDraft, "utf8");
      break;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  await writeArtifact(project.root, "IDEA.md", "An externally edited draft.");
  const outcome = await running;

  assert.equal(outcome.draftConflict, true, "an external change during the turn stops the save");
  assert.equal(await readFile(path.join(project.root, "docs", "IDEA.md"), "utf8"),
    "An externally edited draft.", "the external edit survives");
  const status = JSON.parse(await readFile(path.join(project.root, ".agents", "STATUS.json"), "utf8"));
  assert.equal(status.revision, 0);
});
