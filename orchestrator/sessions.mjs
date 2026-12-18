/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "../core/errors.mjs";
import { digest, resolveProjectPath } from "../core/storage/project-root.mjs";
import { estimateTokens } from "./context.mjs";

// Orchestrator state. Independent of decision data: STATUS, TRACE and the
// transaction journal are never derived from or written through this file.
export const SESSIONS_FILE = ".agents/sessions.json";
export const RUNS_DIRECTORY = ".agents/runs";

function assertRun(run, stageId) {
  if (!run || typeof run !== "object" || !Array.isArray(run.transcript) ||
      !Number.isSafeInteger(run.transcript.length) || typeof run.agentId !== "string" ||
      !(run.nativeSessionId === null || typeof run.nativeSessionId === "string") ||
      typeof run.workspace !== "string" || typeof run.runId !== "string") {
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

/**
 * The dialogue window replayed into a restored session, filled newest first
 * until `budgetTokens` is exhausted. The stored transcript is never shortened;
 * `omitted` counts every entry left outside the window, including a single
 * entry too large for the whole budget. `currentMessage` (the text sent as
 * this turn's user message) is excluded from the window when it is already
 * the newest unanswered entry: a retry must not duplicate the input.
 */
export function dialogueWindow(run, { currentMessage, budgetTokens = Number.POSITIVE_INFINITY } = {}) {
  let end = run.transcript.length;
  const last = run.transcript[end - 1];
  if (currentMessage !== undefined && last?.role === "user" && last.text === currentMessage) {
    end -= 1;
  }
  const dialogue = [];
  let remaining = budgetTokens;
  for (let index = end - 1; index >= 0; index -= 1) {
    const entry = run.transcript[index];
    const cost = estimateTokens(`${entry.role}: ${entry.text}\n`);
    if (cost > remaining) continue;
    dialogue.unshift(entry);
    remaining -= cost;
  }
  return { dialogue, omitted: end - dialogue.length };
}
