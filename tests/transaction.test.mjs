/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { executeControlCommand } from "../common/plugin/runtime/controller.mjs";
import { evaluateToolUse } from "../common/plugin/runtime/pre-tool-use.mjs";
import { digest, JOURNAL, STATUS, TRACE } from "../common/plugin/runtime/project-root.mjs";
import { commitDecision, withProjectLock } from "../common/plugin/runtime/transaction.mjs";
import { inspectProject, projectContext } from "../common/plugin/runtime/validator.mjs";
import {
  createInstalledProject, removeProject, writeArtifact, VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN
} from "./helpers.mjs";

const requirements = "docs/REQUIREMENTS.md", tasks = "docs/TASKS.md";
const reopen = { action: "reopen", stageId: "requirements" };
const approve = { action: "approve" };
const decide = (cwd, command) => executeControlCommand({ cwd, command });

async function fixture(count = 3) {
  const { root } = await createInstalledProject();
  onTestFinished(() => removeProject(root));
  for (const [file, text] of [["IDEA.md", VALID_IDEA_EN], ["REQUIREMENTS.md", VALID_REQUIREMENTS_EN], ["TASKS.md", VALID_TASKS_EN]]) {
    await writeArtifact(root, file, text);
    if (count-- > 0) await decide(root, approve);
  }
  for (const file of [STATUS, TRACE]) {
    const target = path.join(root, file);
    await writeFile(target, JSON.stringify(JSON.parse(await readFile(target))) + "\n\n");
  }
  return root;
}

async function snapshot(root) {
  return Promise.all([STATUS, TRACE, requirements, tasks].map(file => readFile(path.join(root, file))));
}

// Isolate filesystem hooks in the child. Never add fault injection switches to the runtime.
function interrupt(root, command, file, when = "after", failure = "kill") {
  const script = `
    import { mock } from "bun:test";
    import * as fs from "node:fs/promises";
    const original = { ...fs };
    let injected = false;
    function interrupt(target, phase) {
      if (injected || target !== ${JSON.stringify(path.join(root, file))} || phase !== "${when}") return;
      injected = true;
      if ("${failure}" === "kill") process.kill(process.pid, "SIGKILL");
      throw new Error("Injected failure");
    }
    mock.module("node:fs/promises", () => ({
      ...original,
      async rename(source, target) {
        interrupt(target, "before");
        await original.rename(source, target);
        interrupt(target, "after");
      },
      async unlink(target) {
        interrupt(target, "cleanup");
        await original.unlink(target);
      }
    }));
    const { executeControlCommand } = await import("./.agents/idea2go/runtime/controller.mjs");
    await executeControlCommand({ cwd: process.cwd(), command: ${JSON.stringify(command)} });
    if (!injected) throw new Error("Fault not reached");
  `;
  const result = spawnSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8" });
  if (failure === "kill") assert.equal(result.signal, "SIGKILL", result.stderr);
  else if (file === STATUS && when === "after") assert.equal(result.status, 0, result.stderr);
  else assert.match(result.stderr, /Injected failure/);
}

async function checkClean(root) {
  for (const directory of [".agents", "docs"]) {
    assert.deepEqual((await readdir(path.join(root, directory))).filter(name =>
      name.endsWith(".tmp") || name.endsWith(".lock") || name === "TRANSACTION.json"), []);
  }
  const result = spawnSync("./Idea2Go-Validator", [], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

for (const file of [JOURNAL, requirements, tasks, TRACE, STATUS]) {
  for (const when of ["before", "after"]) {
    test(`recover after SIGKILL ${when} replacing ${file} without executing a new decision`, async () => {
      const root = await fixture();
      const before = await snapshot(root);
      interrupt(root, reopen, file, when);
      const interrupted = await snapshot(root);
      const check = spawnSync("./Idea2Go-Validator", [], { cwd: root, encoding: "utf8" });
      assert.equal(check.status, 1);
      assert.match(check.stderr, /Unfinished transaction/);
      const policy = await evaluateToolUse({ cwd: root, tool_name: "apply_patch",
        tool_input: { command: "*** Begin Patch\n*** Update File: docs/REQUIREMENTS.md\n@@\n-a\n+b\n*** End Patch" } });
      assert.match(policy.hookSpecificOutput.permissionDecisionReason, /Unfinished transaction/);
      assert.deepEqual(await snapshot(root), interrupted);
      const result = await decide(root, approve);
      const committed = file === STATUS && when === "after";
      assert.equal(result.status.revision, committed ? 4 : 3);
      assert.match(result.message, committed ? /committed/ : /rolled back/);
      assert.match(result.message, /new command was not applied/);
      assert.deepEqual(await snapshot(root), committed ? interrupted : before);
      await checkClean(root);
    });
  }
}

for (const file of [requirements, tasks, TRACE, JOURNAL]) {
  test(`rollback can resume after SIGKILL at ${file}`, async () => {
    const root = await fixture();
    const before = await snapshot(root);
    interrupt(root, reopen, TRACE);
    interrupt(root, approve, file, file === JOURNAL ? "cleanup" : "after");
    assert.equal((await decide(root, reopen)).status.revision, 3);
    assert.deepEqual(await snapshot(root), before);
    await checkClean(root);
  });
}

test("committed approval survives repeated cleanup interruptions", async () => {
  const root = await fixture(2);
  interrupt(root, approve, STATUS);
  interrupt(root, reopen, JOURNAL, "cleanup");
  const result = await decide(root, reopen);
  assert.equal(result.status.stages.tasks.state, "approved");
  assert.equal(result.status.revision, 3);
  assert.match(result.message, /committed/);
  await checkClean(root);
});

test("reject cannot leave mismatched revisions, and bypass mode never recovers", async () => {
  const root = await fixture(1);
  const before = await snapshot(root);
  interrupt(root, { action: "reject" }, TRACE);
  const partial = await snapshot(root);
  await assert.rejects(executeControlCommand({ cwd: root, command: approve, permissionMode: "bypassPermissions" }),
    { code: "IDEA2GO-SECURITY-001" });
  assert.deepEqual(await snapshot(root), partial);
  const hook = spawnSync(process.execPath, [".agents/idea2go/runtime/user-prompt-submit.mjs"], {
    cwd: root, input: JSON.stringify({ cwd: root, prompt: "$idea2go-approve" }), encoding: "utf8"
  });
  assert.equal(hook.status, 0, hook.stderr);
  assert.match(JSON.parse(hook.stdout).reason, /rolled back.*new command was not applied/);
  assert.deepEqual(await snapshot(root), before);
  await checkClean(root);
});

test("a stale snapshot or revision jump fails before publishing the journal", async () => {
  const root = await fixture(2);
  const context = await projectContext(root);
  const project = await inspectProject(context);
  const changes = new Map([[TRACE, "{}"], [STATUS, "{}"]]);
  await assert.rejects(commitDecision(context, project, changes, 4), { code: "IDEA2GO-STATE-004" });
  await decide(root, { action: "reject" });
  const after = await snapshot(root);
  await assert.rejects(commitDecision(context, project, changes, 3), { code: "IDEA2GO-STATE-004" });
  assert.deepEqual(await snapshot(root), after);
  await checkClean(root);
});

for (const file of [JOURNAL, TRACE, tasks, STATUS]) {
  test(`refuse unknown ${file} bytes before restoring any file`, async () => {
    const root = await fixture();
    interrupt(root, reopen, TRACE);
    await writeFile(path.join(root, file), "foreign data");
    const before = await snapshot(root);
    const journal = await readFile(path.join(root, JOURNAL));
    await assert.rejects(decide(root, approve), { code: "IDEA2GO-STATE-006" });
    assert.deepEqual(await snapshot(root), before);
    assert.deepEqual(await readFile(path.join(root, JOURNAL)), journal);
  });
}

test("recovery rejects unexpected journal fields even with a valid checksum", async () => {
  const root = await fixture();
  interrupt(root, reopen, TRACE);
  const before = await snapshot(root);
  const file = path.join(root, JOURNAL);
  const { data } = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(Object.keys(data).sort(), ["files", "id", "nextRevision", "revision"]);
  data.extra = true;
  const journal = JSON.stringify({ data, checksum: digest(JSON.stringify(data)) });
  await writeFile(file, journal);
  await assert.rejects(decide(root, approve), { code: "IDEA2GO-STATE-006" });
  assert.deepEqual(await snapshot(root), before);
  assert.equal(await readFile(file, "utf8"), journal);
});

test("ordinary errors roll back before STATUS and keep a committed change after STATUS", async () => {
  const root = await fixture();
  const before = await snapshot(root);
  for (const file of [requirements, tasks, TRACE, STATUS]) {
    interrupt(root, reopen, file, "before", "error");
    assert.deepEqual(await snapshot(root), before);
    await checkClean(root);
  }
  interrupt(root, reopen, STATUS, "after", "error");
  assert.equal(JSON.parse((await snapshot(root))[0]).revision, 4);
  await checkClean(root);
});

test("a concurrent writer and validator cannot enter the transaction", async () => {
  const root = await fixture(2);
  const before = await snapshot(root);
  await withProjectLock(root, async () => {
    await assert.rejects(decide(root, approve), { code: "IDEA2GO-STATE-004" });
    const check = spawnSync("./Idea2Go-Validator", [], { cwd: root, encoding: "utf8" });
    assert.equal(check.status, 1);
    assert.match(check.stderr, /Cannot lock/);
  });
  assert.deepEqual(await snapshot(root), before);
  assert.equal((await decide(root, approve)).status.revision, 3);
  await checkClean(root);
});
