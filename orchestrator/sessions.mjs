/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "../core/errors.mjs";
import { digest, resolveProjectPath } from "../core/storage/project-root.mjs";
import { LockConflictError, withDirectoryLock, withProjectLock } from "../core/storage/transaction.mjs";

// Orchestrator state. Independent of decision data: STATUS, TRACE and the
// transaction journal are never derived from or written through this file.
export const SESSIONS_FILE = ".agents/sessions.json";
export const RUNS_DIRECTORY = ".agents/runs";

// A run id names the run directory inside .agents/runs, so it must be a
// single safe path component; anything else could steer the workspace
// path out of the project.
const RUN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;

// Validates the stored shape of a run. Exported for the orchestrator's
// locked mutators, which re-read and re-check the run before changing it.
export function assertRun(run, stageId) {
  if (!run || typeof run !== "object" || !Array.isArray(run.transcript) ||
      !Number.isSafeInteger(run.transcript.length) || typeof run.agentId !== "string" ||
      typeof run.runId !== "string" || !RUN_ID_PATTERN.test(run.runId) ||
      !(run.nativeSessionId === null || typeof run.nativeSessionId === "string") ||
      typeof run.workspace !== "string") {
    throw new Idea2GoError("IDEA2GO-AGENT-004", `Invalid saved session for stage ${stageId}.`);
  }
  return run;
}

export async function readSessions(projectRoot) {
  let text;
  try {
    const file = await resolveProjectPath(projectRoot, SESSIONS_FILE, { mustExist: true });
    const handle = await open(file);
    try {
      text = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, runs: {} };
    throw error;
  }
  let sessions;
  try {
    sessions = JSON.parse(text);
  } catch (error) {
    throw new Idea2GoError("IDEA2GO-AGENT-004", `Malformed ${SESSIONS_FILE}: ${error.message}`);
  }
  if (!sessions || typeof sessions !== "object" || Array.isArray(sessions) ||
      sessions.version !== 1 || !sessions.runs || typeof sessions.runs !== "object" ||
      Array.isArray(sessions.runs)) {
    throw new Idea2GoError("IDEA2GO-AGENT-004", `Invalid ${SESSIONS_FILE} structure.`);
  }
  for (const [stageId, run] of Object.entries(sessions.runs)) {
    run.workspace = path.join(projectRoot, RUNS_DIRECTORY, run.runId, "workspace");
    assertRun(run, stageId);
  }
  return sessions;
}

/**
 * The only production write path for the session state. The read, the
 * modification, and the atomic write happen inside one exclusive project
 * lock, so concurrent processes serialize instead of overwriting each
 * other: a mutator always sees the state the last writer committed, and a
 * stale snapshot can never be written back. Brief contention with another
 * process is retried for a short bounded time; a persistent conflict
 * still reaches the caller as the IDEA2GO-STATE-004 diagnostic.
 *
 * Must not be called while this process already holds the project lock:
 * flock is per descriptor, so the nested call would always conflict.
 */
export async function updateSessions(projectRoot, mutate) {
  let conflict = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      return await withProjectLock(projectRoot, async () => {
        const sessions = await readSessions(projectRoot);
        const result = await mutate(sessions);
        await saveSessions(projectRoot, sessions);
        return result;
      });
    } catch (error) {
      if (!(error instanceof LockConflictError)) throw error;
      conflict = error;
      await new Promise(resolve => setTimeout(resolve, 10 + Math.floor(Math.random() * 15)));
    }
  }
  throw conflict;
}

/**
 * One turn at a time may use a stage workspace. Concurrent turns of the
 * same stage contend on this lock instead of interleaving workspace
 * writes and history updates of the same run. The lock is held for the
 * whole turn including the agent request (the global project lock never
 * is), and the kernel releases it when the owning process exits or dies,
 * so a crash never blocks the next turn.
 */
export async function withRunTurnLock(projectRoot, runId, operation) {
  const directory = await resolveProjectPath(projectRoot, path.join(RUNS_DIRECTORY, runId));
  await mkdir(directory, { recursive: true });
  return await withDirectoryLock(directory, operation, {
    code: "IDEA2GO-STATE-005",
    conflictMessage: `Another agent turn is already using the workspace ${path.join(directory, "workspace")}. ` +
      "Wait for that turn to finish, or stop the other Idea2Go process."
  });
}

export async function saveSessions(projectRoot, sessions) {
  const target = await resolveProjectPath(projectRoot, SESSIONS_FILE);
  const temporary = `${target}.tmp`;
  // A crash between the temporary write and the rename leaves a stale file
  // that would fail every later save; remove it first.
  await unlink(temporary).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(sessions, null, 2) + "\n", "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, target);
  const directory = await open(path.dirname(target), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

// Returns the run for the stage, creating a fresh one when absent.
export function getOrCreateRun(sessions, { stageId, agentId, projectRoot }) {
  if (sessions.runs[stageId]) return assertRun(sessions.runs[stageId], stageId);
  const runId = randomUUID().slice(0, 8);
  const run = {
    runId,
    agentId,
    nativeSessionId: null,
    workspace: path.join(projectRoot, RUNS_DIRECTORY, runId, "workspace"),
    // Digest of the project draft as of the last seed or save. The workspace
    // draft is re-seeded from the project whenever this no longer matches.
    projectDraftDigest: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    transcript: []
  };
  sessions.runs[stageId] = run;
  return run;
}

// Agent switch keeps the workspace and transcript; the native session is
// discarded because it belongs to the previous agent.
export function switchAgent(run, agentId) {
  run.agentId = agentId;
  run.nativeSessionId = null;
  run.updatedAt = new Date().toISOString();
  return true;
}

// Appends a dialogue entry. The history is never truncated. A user message
// that repeats the previous unanswered user message replaces it instead of
// appending: a retry of one input must not duplicate the history.
export function recordTurn(run, role, text) {
  const last = run.transcript.at(-1);
  const at = new Date().toISOString();
  if (role === "user" && last?.role === "user" && last.text === text) {
    last.at = at;
  } else {
    run.transcript.push({ role, text, at });
  }
  run.updatedAt = at;
}

export function draftDigest(content) {
  return digest(content ?? "");
}
