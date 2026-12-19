/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Concurrent session writes across independent processes. The session state
// must never lose a committed entry: every change is a locked
// read-modify-write, so parallel writers serialize instead of overwriting
// each other with stale snapshots. A process killed while it owns a lock
// must not block later operations: the kernel releases flock on death.
// The workers (fixtures/sessions-worker.mjs) are separate Bun processes;
// no paid API is contacted.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { onTestFinished, test } from "bun:test";

import { createInstalledProject, removeProject } from "../helpers.mjs";
import { readSessions } from "../../orchestrator/sessions.mjs";

const WORKER = path.join(import.meta.dir, "..", "fixtures", "sessions-worker.mjs");

async function projectFixture() {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  return project;
}

function spawnWorker(...arguments_) {
  return Bun.spawn([process.execPath, WORKER, ...arguments_], {
    cwd: path.join(import.meta.dir, "..", ".."), stderr: "inherit"
  });
}

async function waitUntilExists(file, what) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      await readFile(file, "utf8");
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  throw new Error(`Timed out waiting for ${what}`);
}

test("concurrent locked updates from independent processes keep every committed entry", async () => {
  const project = await projectFixture();
  const workers = [1, 2, 3].map(index =>
    spawnWorker("append", project.root, `stage-${index}`, "25"));

  const codes = await Promise.all(workers.map(worker => worker.exited));
  assert.deepEqual(codes, [0, 0, 0], "every worker committed all its updates");

  // The raw file must still be one valid JSON document holding everything.
  const raw = JSON.parse(await readFile(path.join(project.root, ".agents", "sessions.json"), "utf8"));
  for (const index of [1, 2, 3]) {
    const transcript = raw.runs[`stage-${index}`].transcript;
    assert.equal(transcript.length, 25, `stage-${index} lost no entry`);
    assert.deepEqual(transcript.map((entry, position) => entry.text === `worker message ${position}`),
      Array.from({ length: 25 }, () => true), `stage-${index} entries are all present and in order`);
  }
  assert.equal(Object.keys(raw.runs).length, 3, "no duplicate or foreign runs were created");

  // And the standard reader agrees.
  const sessions = await readSessions(project.root);
  assert.equal(sessions.runs["stage-2"].transcript.length, 25);
});

test("an update by a process holding an old snapshot cannot erase committed entries", async () => {
  const project = await projectFixture();
  const ready = path.join(project.root, "worker-ready.marker");
  const go = path.join(project.root, "worker-go.marker");

  // The worker snapshots the current state, then waits.
  const worker = spawnWorker("stale-append", project.root, "idea", ready, go);
  onTestFinished(() => worker.kill("SIGKILL"));
  await waitUntilExists(ready, "the worker to take its snapshot");

  // While the worker is parked on its stale snapshot, this process commits
  // a change the worker's snapshot does not contain.
  await spawnWorker("append", project.root, "idea", "1").exited.then(code =>
    assert.equal(code, 0, "the interleaved writer finished"));

  // The worker's own update must merge into that committed state.
  const { writeFile } = await import("node:fs/promises");
  await writeFile(go, "go", "utf8");
  assert.equal(await worker.exited, 0);

  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.deepEqual(transcript.map(entry => entry.text), [
    "worker message 0",
    "committed by the stale-snapshot holder"
  ], "the committed entry survives the stale snapshot; nothing is lost or duplicated");
});

test("a killed run-lock owner unblocks the next turn and loses no committed history", async () => {
  const project = await projectFixture();
  const { createRegistry } = await import("../../adapters/registry.mjs");
  const { projectContext } = await import("../../core/validation/validator.mjs");
  const { Orchestrator } = await import("../../orchestrator/orchestrator.mjs");

  const config = JSON.parse(await readFile(path.join(project.root, ".agents", "config.json"), "utf8"));
  const registry = await createRegistry({
    adaptersRoot: path.join(project.resourceRoot, "adapters"), config
  });
  const { pluginRoot, workflow, messages } = await projectContext(project.root);
  const orchestrator = new Orchestrator({ projectRoot: project.root, pluginRoot, workflow, messages, config, registry });

  const first = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY seed" });
  assert.equal(first.result.type, "message");
  const run = (await readSessions(project.root)).runs.idea;

  // Another process takes the run workspace for a long turn.
  const holding = path.join(project.root, "worker-holding.marker");
  const worker = spawnWorker("hold-run", project.root, run.runId, holding);
  onTestFinished(() => worker.kill("SIGKILL"));
  await waitUntilExists(holding, "the worker to take the run lock");

  // A concurrent turn of the same stage must abort with the unambiguous
  // conflict diagnostic, not interleave with the running one.
  await assert.rejects(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY blocked" }),
    error => error.code === "IDEA2GO-STATE-005" &&
      /Another agent turn is already using the workspace/u.test(error.message));

  // The blocked turn recorded nothing: its input never reached the history.
  assert.ok(!(await readSessions(project.root)).runs.idea.transcript
    .some(entry => entry.text === "(Continue the stage work.)"));

  // Unexpected termination of the lock owner: the kernel releases flock,
  // so the next operation proceeds immediately and keeps the history.
  worker.kill("SIGKILL");
  await worker.exited;
  const recovered = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY recovered" });
  assert.equal(recovered.result.type, "message");

  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.deepEqual(transcript.map(entry => [entry.role, entry.text]), [
    ["user", "MOCK:REPLY seed"],
    ["agent", "seed"],
    ["user", "MOCK:REPLY recovered"],
    ["agent", "recovered"]
  ], "the complete committed history survives the conflict and the crash");
});
