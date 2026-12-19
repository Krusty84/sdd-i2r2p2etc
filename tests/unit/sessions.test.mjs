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
  SESSIONS_FILE, getOrCreateRun, readSessions, recordTurn, saveSessions, updateSessions
} from "../../orchestrator/sessions.mjs";
import { withProjectLock } from "../../core/storage/transaction.mjs";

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

test("a run id that could steer the workspace out of the project is rejected on read", async () => {
  const root = await projectRoot();
  const saved = {
    version: 1,
    runs: {
      idea: {
        runId: "../../escape",
        agentId: "mock",
        nativeSessionId: null,
        workspace: "overwritten on read",
        projectDraftDigest: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        transcript: []
      }
    }
  };
  await writeFile(path.join(root, SESSIONS_FILE), JSON.stringify(saved), "utf8");
  await assert.rejects(readSessions(root), error => error.code === "IDEA2GO-AGENT-004");

  for (const runId of ["nested/path", ".", "..", "", " leads-with-space"]) {
    const sessions = { version: 1, runs: { idea: { ...saved.runs.idea, runId } } };
    await writeFile(path.join(root, SESSIONS_FILE), JSON.stringify(sessions), "utf8");
    await assert.rejects(readSessions(root), error => error.code === "IDEA2GO-AGENT-004",
      `runId ${JSON.stringify(runId)} must be rejected`);
  }
});

test("updateSessions applies its mutation to the committed state, never to a stale snapshot", async () => {
  const root = await projectRoot();

  // One process (this one) creates and commits a run.
  await updateSessions(root, sessions => {
    getOrCreateRun(sessions, { stageId: "idea", agentId: "mock", projectRoot: root });
  });

  // Another writer commits a change after a snapshot of the first was taken:
  // the locked update must see that change and preserve it, instead of
  // writing the older snapshot back over it.
  const stale = await readSessions(root);
  const other = await readSessions(root);
  const otherRun = getOrCreateRun(other, { stageId: "tasks", agentId: "mock", projectRoot: root });
  recordTurn(otherRun, "user", "committed by the other writer");
  await saveSessions(root, other);

  await updateSessions(root, sessions => {
    const run = assertDefined(sessions.runs.tasks, "the committed entry of the other writer is visible");
    recordTurn(run, "agent", "seen by the mutator");
    assert.equal(sessions.runs.idea.runId, stale.runs.idea.runId, "the earlier state is still there");
  });

  const stored = await readSessions(root);
  assert.deepEqual(stored.runs.tasks.transcript.map(entry => [entry.role, entry.text]), [
    ["user", "committed by the other writer"],
    ["agent", "seen by the mutator"]
  ], "no committed entry is lost to a stale snapshot");
});

test("a failing mutator leaves the saved state byte-identical", async () => {
  const root = await projectRoot();
  await updateSessions(root, sessions => {
    const run = getOrCreateRun(sessions, { stageId: "idea", agentId: "mock", projectRoot: root });
    recordTurn(run, "user", "durable");
  });
  const before = await readFile(path.join(root, SESSIONS_FILE), "utf8");

  await assert.rejects(updateSessions(root, () => {
    throw new Error("mutation rejected");
  }), /mutation rejected/u);
  assert.equal(await readFile(path.join(root, SESSIONS_FILE), "utf8"), before,
    "a rejected mutation writes nothing");
});

test("updateSessions reports a conflict when the project lock is already held", async () => {
  const root = await projectRoot();
  // The same process already holding the lock is the deterministic form of
  // a competing writer; the bounded retry cannot win and must surface the
  // unambiguous conflict diagnostic.
  await withProjectLock(root, async () => {
    await assert.rejects(updateSessions(root, () => {}), error => error.code === "IDEA2GO-STATE-004");
  });
});

function assertDefined(value, message) {
  assert.ok(value, message);
  return value;
}
