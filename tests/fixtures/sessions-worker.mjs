#!/usr/bin/env bun
/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// A test-only worker for cross-process session tests. Each mode performs
// exactly one kind of session-state activity against an existing project,
// so a test can drive several independent processes at the same time:
//
//   append <projectRoot> <stageId> <count>
//       Commits `count` locked read-modify-write updates, one transcript
//       entry each.
//   stale-append <projectRoot> <stageId> <readyMarker> <goMarker>
//       Takes a plain snapshot of sessions.json, signals `readyMarker`,
//       waits for `goMarker`, then commits one locked update. The point:
//       the process holds an old snapshot, yet its update must merge into
//       the state committed by others, not overwrite it.
//   hold-run <projectRoot> <runId> <holdingMarker>
//       Takes the turn lock of the run workspace, signals `holdingMarker`,
//       and keeps the lock until the process is killed.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  getOrCreateRun, readSessions, recordTurn, updateSessions, withRunTurnLock
} from "../../orchestrator/sessions.mjs";

const [mode, ...arguments_] = process.argv.slice(2);

const wait = async file => {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      await readFile(file, "utf8");
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  throw new Error(`Timed out waiting for ${file}`);
};

if (mode === "append") {
  const [projectRoot, stageId, count] = arguments_;
  for (let index = 0; index < Number(count); index += 1) {
    await updateSessions(projectRoot, sessions => {
      const run = getOrCreateRun(sessions, { stageId, agentId: "worker", projectRoot });
      recordTurn(run, "user", `worker message ${index}`);
    });
  }
} else if (mode === "stale-append") {
  const [projectRoot, stageId, readyMarker, goMarker] = arguments_;
  await readSessions(projectRoot); // the snapshot the update must not write back
  await writeFile(readyMarker, "ready", "utf8");
  await wait(goMarker);
  await updateSessions(projectRoot, sessions => {
    const run = getOrCreateRun(sessions, { stageId, agentId: "worker", projectRoot });
    recordTurn(run, "agent", "committed by the stale-snapshot holder");
  });
} else if (mode === "hold-run") {
  const [projectRoot, runId, holdingMarker] = arguments_;
  await withRunTurnLock(projectRoot, runId, async () => {
    await writeFile(holdingMarker, "holding", "utf8");
    await new Promise(() => {}); // until the test kills this process
  });
} else {
  process.stderr.write(`Unknown mode: ${mode}\n`);
  process.exitCode = 1;
}
