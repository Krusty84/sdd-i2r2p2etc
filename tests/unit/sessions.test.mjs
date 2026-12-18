/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  SESSIONS_FILE, dialogueWindow, getOrCreateRun, readSessions, recordTurn, saveSessions
} from "../../orchestrator/sessions.mjs";
import { estimateTokens } from "../../orchestrator/context.mjs";

// The exact cost the window assigns to one rendered dialogue line.
const line = (role, text) => estimateTokens(`${role}: ${text}\n`);

// A minimal project root: session storage only needs the .agents directory.
async function projectRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-sessions-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".agents"), { recursive: true });
  return root;
}

test("an interview longer than 100 messages keeps its complete history in order", async () => {
  const root = await projectRoot();
  const sessions = { version: 1, runs: {} };
  const run = getOrCreateRun(sessions, { stageId: "idea", agentId: "mock", projectRoot: root });
  for (let index = 0; index < 120; index += 1) {
    recordTurn(run, index % 2 === 0 ? "user" : "agent", `message ${index}`);
  }
  await saveSessions(root, sessions);

  const transcript = (await readSessions(root)).runs.idea.transcript;
  assert.equal(transcript.length, 120, "the history is never truncated");
  assert.deepEqual(transcript.map(entry => [entry.role, entry.text]),
    Array.from({ length: 120 }, (_, index) => [index % 2 === 0 ? "user" : "agent", `message ${index}`]),
    "the message order survives the save and the reload");
});

test("a retry of the same user message replaces the unanswered attempt", () => {
  const run = getOrCreateRun({ version: 1, runs: {} }, {
    stageId: "idea", agentId: "mock", projectRoot: "/tmp"
  });

  recordTurn(run, "user", "describe the idea");
  recordTurn(run, "user", "describe the idea");
  assert.equal(run.transcript.length, 1, "a retry never duplicates the input");
  assert.equal(run.transcript[0].text, "describe the idea");

  recordTurn(run, "agent", "the reply");
  recordTurn(run, "user", "describe the idea");
  assert.equal(run.transcript.length, 3, "a new turn after a reply appends");
  recordTurn(run, "user", "describe the idea");
  assert.equal(run.transcript.length, 3, "a second retry still replaces the attempt");

  recordTurn(run, "user", "another question");
  assert.equal(run.transcript.length, 4, "different input is never dropped");
});

test("sessions written before the change remain readable and complete", async () => {
  const root = await projectRoot();
  const saved = {
    version: 1,
    runs: {
      idea: {
        runId: "old-run",
        agentId: "mock",
        nativeSessionId: "native-1",
        workspace: "overwritten on read",
        projectDraftDigest: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        transcript: Array.from({ length: 40 }, (_, index) => ({
          role: "user", text: `old ${index}`, at: "2026-01-01T00:00:00.000Z"
        }))
      }
    }
  };
  await writeFile(path.join(root, SESSIONS_FILE), JSON.stringify(saved), "utf8");

  const run = (await readSessions(root)).runs.idea;
  assert.equal(run.transcript.length, 40);
  assert.equal(run.transcript[0].text, "old 0");
  assert.equal(run.transcript.at(-1).text, "old 39");
  assert.equal(run.workspace, path.join(root, ".agents", "runs", "old-run", "workspace"));
});

test("a stale temporary file from a crash does not block the next save", async () => {
  const root = await projectRoot();
  const sessions = { version: 1, runs: {} };
  const run = getOrCreateRun(sessions, { stageId: "idea", agentId: "mock", projectRoot: root });
  recordTurn(run, "user", "hello");

  // Simulate a crash between the temporary write and the rename.
  await writeFile(path.join(root, `${SESSIONS_FILE}.tmp`), "leftover bytes", "utf8");
  await saveSessions(root, sessions);

  const transcript = (await readSessions(root)).runs.idea.transcript;
  assert.equal(transcript.length, 1);
  assert.equal(transcript[0].text, "hello");
  assert.equal(await readFile(path.join(root, `${SESSIONS_FILE}.tmp`), "utf8").catch(() => "gone"), "gone",
    "the save consumes the stale temporary file");
});

test("the dialogue window fills newest first within the token budget, not by message count", () => {
  const run = getOrCreateRun({ version: 1, runs: {} }, {
    stageId: "idea", agentId: "mock", projectRoot: "/tmp"
  });
  for (let index = 0; index < 10; index += 1) {
    recordTurn(run, index % 2 === 0 ? "user" : "agent", `message ${index}`);
  }

  // A budget for exactly the three newest entries restores those three.
  const budget = line("agent", "message 9") + line("user", "message 8") + line("agent", "message 7");
  const { dialogue, omitted } = dialogueWindow(run, { budgetTokens: budget });
  assert.deepEqual(dialogue.map(entry => entry.text), ["message 7", "message 8", "message 9"]);
  assert.equal(omitted, 7, "the entries outside the budget are reported, never deleted");

  // A budget that holds everything restores the complete dialogue.
  const full = dialogueWindow(run, { budgetTokens: Number.POSITIVE_INFINITY });
  assert.equal(full.dialogue.length, 10);
  assert.equal(full.omitted, 0);

  // A negative budget (the message alone overflows the window) restores none.
  const none = dialogueWindow(run, { budgetTokens: -1 });
  assert.deepEqual(none.dialogue, []);
  assert.equal(none.omitted, 10);
});

test("an entry larger than the whole budget is skipped, kept in storage and reported", () => {
  const run = getOrCreateRun({ version: 1, runs: {} }, {
    stageId: "idea", agentId: "mock", projectRoot: "/tmp"
  });
  recordTurn(run, "user", "small question");
  recordTurn(run, "agent", "x".repeat(3000));
  recordTurn(run, "user", "small follow-up");

  const budget = line("user", "small question") + line("user", "small follow-up");
  const { dialogue, omitted } = dialogueWindow(run, { budgetTokens: budget });
  assert.deepEqual(dialogue.map(entry => entry.text), ["small question", "small follow-up"],
    "the small entries around the oversized one are still restored");
  assert.equal(omitted, 1, "the oversized entry is counted as omitted");
  assert.equal(run.transcript.length, 3, "the stored transcript is never shortened");
});

test("a retried current message is not replayed as dialogue", () => {
  const run = getOrCreateRun({ version: 1, runs: {} }, {
    stageId: "idea", agentId: "mock", projectRoot: "/tmp"
  });
  recordTurn(run, "user", "retry me");

  const retried = dialogueWindow(run, { currentMessage: "retry me", budgetTokens: 1000 });
  assert.equal(retried.dialogue.length, 0, "the retried input is delivered once, as the user message");
  assert.equal(retried.omitted, 0);

  // A different current message keeps the earlier attempt in the window.
  const kept = dialogueWindow(run, { currentMessage: "another question", budgetTokens: 1000 });
  assert.deepEqual(kept.dialogue.map(entry => entry.text), ["retry me"]);
  assert.equal(kept.omitted, 0);
});
