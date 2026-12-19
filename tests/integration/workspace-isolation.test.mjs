/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// The orchestrator enforces the agent workspace boundary end to end: a
// symbolic link, a hard link, or a special file planted by the agent
// process inside its own workspace makes the next turn abort with the
// boundary diagnostic instead of reading or writing through the substitute.
// Nothing outside the workspace changes, and the project state and the
// session history stay intact. The mock agent stands in for the LLM; no
// paid API is contacted.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { createRegistry } from "../../adapters/registry.mjs";
import { projectContext } from "../../core/validation/validator.mjs";
import { Orchestrator } from "../../orchestrator/orchestrator.mjs";
import { readSessions } from "../../orchestrator/sessions.mjs";
import { createInstalledProject, removeProject } from "../helpers.mjs";

async function projectFixture(agents = {}) {
  const project = await createInstalledProject("en");
  onTestFinished(() => removeProject(project.root));
  const configFile = path.join(project.root, ".agents", "config.json");
  const config = JSON.parse(await readFile(configFile, "utf8"));
  config.agents = { ...config.agents, ...agents };
  await writeFile(configFile, JSON.stringify(config, null, 2) + "\n", "utf8");
  const registry = await createRegistry({
    adaptersRoot: path.join(project.resourceRoot, "adapters"), config
  });
  const { pluginRoot, workflow, messages } = await projectContext(project.root);
  const orchestrator = new Orchestrator({
    projectRoot: project.root, pluginRoot, workflow, messages, config, registry
  });
  return { project, orchestrator };
}

// A run with an existing workspace, the state every violation test starts
// from. `outside` is a scratch file outside the workspace directory.
async function plantedRun(orchestrator, project) {
  await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY seed" });
  const workspace = (await readSessions(project.root)).runs.idea.workspace;
  const scratch = await mkdtemp(path.join(os.tmpdir(), "idea2go-isolation-outside-"));
  onTestFinished(() => rm(scratch, { recursive: true, force: true }));
  const outside = path.join(scratch, "original.md");
  await writeFile(outside, "THE ORIGINAL OUTSIDE CONTENT");
  return { workspace, outside };
}

const boundaryAbort = (promise, message) =>
  assert.rejects(promise, error =>
    error.code === "IDEA2GO-SECURITY-002" && error.name === "Idea2GoError" && message.test(error.message));

async function assertUnchanged(project, outside) {
  assert.equal(await readFile(outside, "utf8"), "THE ORIGINAL OUTSIDE CONTENT",
    "the substituted target outside the workspace is unchanged");
  assert.equal(await readFile(path.join(project.root, "docs", "IDEA.md"), "utf8").catch(() => null), null,
    "no draft reached the project");
  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.ok(transcript.every(entry => !entry.text.includes("blocked")),
    "the aborted turn recorded no dialogue");
}

test("a symbolic link planted as the workspace draft aborts the next turn", async () => {
  const { project, orchestrator } = await projectFixture();
  const { workspace, outside } = await plantedRun(orchestrator, project);

  await mkdir(path.join(workspace, "docs"), { recursive: true });
  const planted = path.join(workspace, "docs", "IDEA.md");
  await symlink(outside, planted);

  await boundaryAbort(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY blocked" }),
    /Symbolic links are not allowed in the working directory/u);
  await assertUnchanged(project, outside);
  assert.equal((await lstat(planted)).isSymbolicLink(), true, "the substitute itself was not followed or replaced");

  // Removing the substitute restores normal operation; the kept history and
  // the project state are intact.
  await rm(planted);
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY recovered" });
  assert.equal(outcome.result.type, "message");
  const transcript = (await readSessions(project.root)).runs.idea.transcript;
  assert.deepEqual(transcript.map(entry => [entry.role, entry.text]).at(-2), ["user", "MOCK:REPLY recovered"]);
});

test("a symbolic link in a parent directory of a workspace file aborts the next turn", async () => {
  const { project, orchestrator } = await projectFixture();
  const { workspace, outside } = await plantedRun(orchestrator, project);

  // The templates directory of the workspace points outside: the turn
  // fails while refreshing the template, before any agent runs.
  await rm(path.join(workspace, "templates"), { recursive: true });
  await symlink(outside, path.join(workspace, "templates"));

  await boundaryAbort(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY blocked" }),
    /Symbolic links are not allowed in the working directory/u);
  await assertUnchanged(project, outside);
  assert.equal((await lstat(path.join(workspace, "templates"))).isSymbolicLink(), true,
    "the substitute itself was not followed or replaced");
});

test("a hard link planted as the workspace draft aborts the next turn", async () => {
  const { project, orchestrator } = await projectFixture();
  const { workspace, outside } = await plantedRun(orchestrator, project);

  await mkdir(path.join(workspace, "docs"), { recursive: true });
  await link(outside, path.join(workspace, "docs", "IDEA.md"));

  await boundaryAbort(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY blocked" }),
    /hard links/u);
  await assertUnchanged(project, outside);
  assert.equal((await lstat(path.join(workspace, "docs", "IDEA.md"))).nlink, 2,
    "the substitute itself was not written through");
});

test("a special file planted as the workspace draft aborts the next turn without hanging", async () => {
  const { project, orchestrator } = await projectFixture();
  const { workspace, outside } = await plantedRun(orchestrator, project);

  await mkdir(path.join(workspace, "docs"), { recursive: true });
  execFileSync("mkfifo", [path.join(workspace, "docs", "IDEA.md")]);

  await boundaryAbort(orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY blocked" }),
    /Expected a regular file|Symbolic links are not allowed/u);
  await assertUnchanged(project, outside);
  assert.equal((await lstat(path.join(workspace, "docs", "IDEA.md"))).isFIFO(), true,
    "the substitute itself was not opened for content or replaced");
});

test("normal turns keep working through the boundary mechanism", async () => {
  // A sessionless agent makes every turn a restoration, so the dialogue
  // archive is written through the boundary mechanism as well.
  const { project, orchestrator } = await projectFixture({ mock: { sessionResume: false } });
  const workspace = (await plantedRun(orchestrator, project)).workspace;

  assert.equal((await readFile(path.join(workspace, "AGENTS.md"), "utf8")).length > 0, true);
  assert.equal((await readFile(path.join(workspace, "templates", "idea.md"), "utf8")).length > 0, true);
  const outcome = await orchestrator.turn({ agentId: "mock", userMessage: "MOCK:REPLY second" });
  assert.equal(outcome.restored, true);
  assert.equal((await readFile(path.join(workspace, "prior-dialogue.md"), "utf8")).includes("MOCK:REPLY seed"), true,
    "the dialogue archive is written inside the workspace");
  assert.equal(await readFile(path.join(project.root, "docs", "IDEA.md"), "utf8").catch(() => null), null,
    "no draft was fabricated");
});
