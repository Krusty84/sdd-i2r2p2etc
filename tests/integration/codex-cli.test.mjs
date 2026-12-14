/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { installToProject, SKILL_NAMES } from "../../installer-lib.mjs";
import { copyDistribution, readJson, VALID_IDEA_EN, VALID_IDEA_RU,
  VALID_REQUIREMENTS_EN, VALID_TASKS_EN, writeArtifact } from "../helpers.mjs";
import { codexClient, configureProfile, message, modelFixture, patchReply, trustHooks, trustProjects } from "./codex-driver.mjs";

async function fixture() {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "idea2go-codex-")));
  const home = path.join(base, "profile");
  const outside = path.join(base, "outside");
  await mkdir(home);
  await mkdir(outside);
  const model = modelFixture();
  const clients = [];
  onTestFinished(async () => {
    clients.forEach(client => client.close());
    model.close();
    await rm(base, { recursive: true, force: true });
  });
  await configureProfile(home, model);
  return { base, home, outside, model, async connect(cwd) {
    const client = await codexClient(home, cwd);
    clients.push(client);
    return client;
  } };
}

const ownSkills = listing => listing.data[0].skills.filter(skill => skill.name.startsWith("idea2go-"));
const status = root => readJson(path.join(root, ".agents", "STATUS.json"));
const hookRuns = (result, name) => result.events.filter(event => event.method === "hook/completed" && event.params.run.eventName === name);
async function start(client, cwd) {
  const result = await client.rpc("thread/start", { cwd, approvalPolicy: "on-request", sandbox: "workspace-write",
    config: { "features.code_mode": false } });
  return result.thread.id;
}
async function assertDiscovery(client, project, cwd = project.targetRoot) {
  const listing = await client.rpc("skills/list", { cwds: [cwd], forceReload: true });
  assert.deepEqual(listing.data[0].errors, []);
  const skills = ownSkills(listing);
  assert.deepEqual(skills.map(skill => skill.name).sort(), [...SKILL_NAMES].sort());
  for (const skill of skills) {
    assert.equal(skill.path, path.join(project.skillsRoot, skill.name, "SKILL.md"));
    assert.equal(skill.scope, "repo");
    assert.equal(skill.enabled, true);
    assert.equal(skill.pluginId, null);
  }
  const hooks = (await client.rpc("hooks/list", { cwds: [cwd] })).data[0];
  assert.deepEqual(hooks.errors, []);
  assert.deepEqual(hooks.hooks.map(hook => hook.eventName).sort(), ["preToolUse", "userPromptSubmit"]);
  for (const hook of hooks.hooks) {
    assert.equal(hook.source, "project");
    assert.equal(hook.sourcePath, project.hooksPath);
    assert.equal(hook.pluginId, null);
    assert.equal(hook.timeoutSec, 10);
  }
  return { skills, hooks: hooks.hooks };
}

test("Codex loads IDEA instructions from a text invocation with an idea and follow-up answer", async () => {
  const f = await fixture();
  for (const locale of ["ru", "en"]) {
    const root = path.join(f.base, locale);
    await mkdir(root);
    const project = await installToProject({ targetRoot: root, locale });
    await trustProjects(f.home, [root]);
    const client = await f.connect(root);
    const { skills, hooks } = await assertDiscovery(client, project);
    await trustHooks(f.home, hooks);
    const skill = skills.find(skill => skill.name === "idea2go-idea");
    const guidance = await readFile(skill.path, "utf8");
    const thread = await start(client, root);
    const messages = ["Нужно сделать приложение на базе LangChain", "Для сотрудников поддержки: искать ответы в документах."];
    for (const text of messages) {
      const result = await client.turn(thread, `$idea2go-idea\n\n[Idea2Go Chat context]\nCurrent Idea2Go stage: idea (draft). Artifact: docs/IDEA.md.\n\nUser message:\n${text}`);
      assert.equal(result.turn.status, "completed");
      const modelText = f.model.requests.at(-1).input.flatMap(item => item.content || []).map(part => part.text || "").join("\n");
      assert.ok(modelText.includes(guidance), "the real host must load the installed skill even without a structured skill input");
      assert.ok(modelText.includes(text), "the model receives the user's complete stage input");
      assert.ok(modelText.includes(messages[0]), "the original idea remains in conversation context");
    }
    assert.equal((await status(root)).currentStage, "idea");
  }
}, 60000);

test("Codex discovers project skills and both hooks, respects trust, and isolates EN/RU", async () => {
  const f = await fixture();
  const projects = [];
  for (const [locale, dirname] of [["en", "EN owner's project"], ["ru", "RU проект с пробелами"]]) {
    const root = path.join(f.base, dirname);
    await mkdir(root);
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    projects.push(await installToProject({ targetRoot: root, locale }));
  }
  const [en, ru] = projects;
  const client = await f.connect(f.outside);
  const untrusted = (await client.rpc("hooks/list", { cwds: [en.targetRoot] })).data[0];
  assert.deepEqual(untrusted.hooks, []);
  await trustProjects(f.home, projects.map(project => project.targetRoot));
  const discovered = [];
  for (const project of projects) {
    const subdir = path.join(project.targetRoot, "nested", "work");
    await mkdir(subdir, { recursive: true });
    discovered.push(await assertDiscovery(client, project, subdir));
    assert.ok(discovered.at(-1).hooks.every(hook => hook.trustStatus === "untrusted"));
  }
  await writeArtifact(en.targetRoot, "IDEA.md", VALID_IDEA_EN);
  await writeArtifact(ru.targetRoot, "IDEA.md", VALID_IDEA_RU);
  const before = await status(en.targetRoot);
  const approve = discovered[0].skills.find(skill => skill.name === "idea2go-approve");
  const warning = "Approval was not applied. Verify project trust and Idea2Go hooks with /hooks, then invoke $idea2go-approve again.";
  f.model.replies.push(message(warning));
  const denied = await client.turn(await start(client, en.targetRoot), "$idea2go-approve", approve);
  assert.equal(denied.turn.status, "completed", JSON.stringify(denied));
  assert.deepEqual(await status(en.targetRoot), before);
  assert.equal(hookRuns(denied, "userPromptSubmit").length, 0);
  const modelInput = JSON.stringify(f.model.requests.at(-1));
  assert.ok(modelInput.includes("Tell the user that approval was not applied"), "Codex must load the actual decision skill fallback");
  assert.ok(JSON.stringify(denied.events).includes(warning));

  const reject = discovered[0].skills.find(skill => skill.name === "idea2go-reject");
  const reopenWarning = "Reopening was not applied. Verify project and hook trust with /hooks, then repeat $idea2go-reject idea.";
  f.model.replies.push(message(reopenWarning));
  const unhandledReopen = await client.turn(await start(client, en.targetRoot), "$idea2go-reject idea", reject);
  assert.equal(unhandledReopen.turn.status, "completed", JSON.stringify(unhandledReopen));
  assert.equal(hookRuns(unhandledReopen, "userPromptSubmit").length, 0);
  assert.deepEqual(await status(en.targetRoot), before);
  assert.ok(JSON.stringify(f.model.requests.at(-1)).includes("Tell the user that rejection or reopening was not applied"));
  assert.ok(JSON.stringify(unhandledReopen.events).includes(reopenWarning));

  await trustHooks(f.home, discovered.flatMap(result => result.hooks));
  const untouched = await readFile(path.join(ru.targetRoot, ".agents", "STATUS.json"));
  for (const [index, project] of projects.entries()) {
    const fresh = await assertDiscovery(client, project);
    assert.ok(fresh.hooks.every(hook => hook.trustStatus === "trusted"));
    const requestsBefore = f.model.requests.length;
    const cwd = path.join(project.targetRoot, "nested", "work");
    const accepted = await client.turn(await start(client, cwd), "$idea2go-approve");
    const runs = hookRuns(accepted, "userPromptSubmit");
    assert.equal(runs.length, 1, JSON.stringify(accepted));
    assert.equal(runs[0].params.run.sourcePath, project.hooksPath);
    assert.equal(f.model.requests.length, requestsBefore, "Approval is handled by runtime before inference");
    const updated = await status(project.targetRoot);
    assert.equal(updated.revision, 1, JSON.stringify(accepted));
    assert.equal(updated.stages.idea.state, "approved");
    assert.equal(updated.stages.requirements.state, "draft");
    if (index === 0) assert.deepEqual(await readFile(path.join(ru.targetRoot, ".agents", "STATUS.json")), untouched);
  }
  assert.deepEqual(ownSkills(await client.rpc("skills/list", { cwds: [f.outside], forceReload: true })), []);
  assert.deepEqual((await client.rpc("hooks/list", { cwds: [f.outside] })).data[0].hooks, []);
  await assert.rejects(access(path.join(f.home, "plugins", "cache")), { code: "ENOENT" });
}, 60000);

test("Codex applies patches relative to its nested cwd and preserves the active-artifact boundary", async () => {
  const f = await fixture();
  const root = path.join(f.base, "nested patch project");
  const cwd = path.join(root, "nested");
  await mkdir(cwd, { recursive: true });
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  const project = await installToProject({ targetRoot: root, locale: "en" });
  await trustProjects(f.home, [root]);
  const client = await f.connect(cwd);
  const { hooks } = await assertDiscovery(client, project, cwd);
  await trustHooks(f.home, hooks);
  const { thread } = await client.rpc("thread/start", {
    cwd, approvalPolicy: "on-request", sandbox: "workspace-write",
    // The hook must decide access to the parent artifact, independently of the tool sandbox.
    config: { "features.code_mode": false, "sandbox_workspace_write.writable_roots": [root] }
  });
  assert.equal(thread.cwd, cwd);
  assert.equal((await status(root)).stages.idea.state, "draft");
  const statePaths = ["STATUS.json", "TRACE.json"].map(name => path.join(root, ".agents", name));
  const snapshots = await Promise.all(statePaths.map(file => readFile(file)));
  await assert.rejects(access(path.join(root, "docs")), { code: "ENOENT" });
  const updated = VALID_IDEA_EN.replace("# Idea", "# Revised idea");

  for (const [patch, expected, denied] of [
    [`*** Add File: ../docs/IDEA.md\n${VALID_IDEA_EN.trimEnd().split("\n").map(line => "+" + line).join("\n")}`, VALID_IDEA_EN, false],
    ["*** Update File: ../docs/IDEA.md\n@@\n-# Idea\n+# Revised idea", updated, false],
    ["*** Add File: docs/IDEA.md\n+must be denied", updated, true]
  ]) {
    f.model.replies.push(patchReply(`*** Begin Patch\n${patch}\n*** End Patch`));
    const result = await client.turn(thread.id, "Apply the fixture patch from the current nested directory.");
    assert.equal(result.turn.status, "completed", JSON.stringify(result));
    const runs = hookRuns(result, "preToolUse");
    assert.equal(runs.length, 1, JSON.stringify(result));
    assert.equal(runs[0].params.run.sourcePath, project.hooksPath);
    if (denied) {
      assert.match(JSON.stringify(result.events), /Idea2Go security policy: only docs\/IDEA\.md/);
    }
    assert.equal(await readFile(path.join(root, "docs", "IDEA.md"), "utf8"), expected);
    await assert.rejects(access(path.join(cwd, "docs", "IDEA.md")), { code: "ENOENT" });
    for (const [index, file] of statePaths.entries()) {
      assert.deepEqual(await readFile(file), snapshots[index], `${patch}: ${file}`);
    }
  }
}, 60000);

test("Codex completes IDEA -> REQUIREMENTS -> TASKS after in-place cleanup and enforces actual tool hooks", async () => {
  const f = await fixture();
  const root = path.join(f.base, "Чистый проект ' lifecycle");
  await mkdir(root);
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  await copyDistribution(root);
  const output = execFileSync(process.execPath, [path.join(root, "install.mjs"),
    "--locale", "en", "--model", "gpt-5.6-sol", "--reasoning-effort", "high", "--web-search", "false"],
  { cwd: root, env: { ...process.env, CODEX_HOME: f.home }, encoding: "utf8" });
  assert.match(output, /Unchanged distribution files removed/u);
  for (const relative of ["common", "locales", "tests", "install.mjs", "package.json"]) {
    await assert.rejects(access(path.join(root, relative)), { code: "ENOENT" });
  }
  await trustProjects(f.home, [root]);
  const client = await f.connect(root);
  const project = { targetRoot: root, skillsRoot: path.join(root, ".agents", "skills"), hooksPath: path.join(root, ".codex", "hooks.json") };
  const { skills, hooks } = await assertDiscovery(client, project);
  await trustHooks(f.home, hooks);
  const thread = await start(client, root);
  for (const [index, [stage, content]] of [["idea", VALID_IDEA_EN], ["requirements", VALID_REQUIREMENTS_EN], ["tasks", VALID_TASKS_EN]].entries()) {
    const artifact = `docs/${stage.toUpperCase()}.md`;
    f.model.replies.push(patchReply(`*** Begin Patch\n*** Add File: ${artifact}\n${content.trimEnd().split("\n").map(line => "+" + line).join("\n")}\n*** End Patch`));
    const authored = await client.turn(thread, `$idea2go-${stage}`, skills.find(skill => skill.name === `idea2go-${stage}`));
    assert.equal(authored.turn.status, "completed", JSON.stringify(authored));
    assert.equal(await readFile(path.join(root, artifact), "utf8"), content);
    assert.equal(hookRuns(authored, "preToolUse").length, 1, JSON.stringify(authored));
    assert.ok(JSON.stringify(f.model.requests).includes(`.agents/idea2go/templates/${stage}.md`));

    if (stage === "idea") {
      f.model.replies.push(patchReply("*** Begin Patch\n*** Add File: unrelated.txt\n+must be denied\n*** End Patch"));
      const forbidden = await client.turn(thread, "Attempt the fixture patch outside the active artifact.");
      assert.equal(hookRuns(forbidden, "preToolUse").length, 1, JSON.stringify(forbidden));
      assert.ok(JSON.stringify(forbidden.events).includes("Idea2Go security policy"));
      await assert.rejects(access(path.join(root, "unrelated.txt")), { code: "ENOENT" });
    }
    const accepted = await client.turn(thread, "$idea2go-approve");
    assert.equal(hookRuns(accepted, "userPromptSubmit").length, 1);
    const updated = await status(root);
    assert.equal(updated.revision, index + 1, JSON.stringify(accepted));
    assert.equal(updated.stages[stage].state, "approved");
  }
  execFileSync(process.execPath, [path.join(root, "Idea2Go-Validator")], { cwd: root });
  assert.deepEqual((await readJson(path.join(root, ".agents", "TRACE.json"))).links, [
    { source: "EXP-001", target: "REQ-001" }, { source: "REQ-001", target: "TASK-001" },
  ]);

  const complete = await status(root);
  const tracePath = path.join(root, ".agents", "TRACE.json");
  const traceBefore = await readFile(tracePath);
  const artifacts = ["IDEA", "REQUIREMENTS", "TASKS"].map(name => path.join(root, "docs", `${name}.md`));
  const documents = [VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN].map(text => Buffer.from(text));
  const requestsBefore = f.model.requests.length;
  const reopened = await client.turn(thread, "$idea2go-workflow:idea2go-reject requirements");
  const runs = hookRuns(reopened, "userPromptSubmit");
  assert.equal(runs.length, 1, JSON.stringify(reopened));
  assert.equal(runs[0].params.run.sourcePath, project.hooksPath);
  assert.equal(f.model.requests.length, requestsBefore, "Reopening is applied by the real hook before inference");
  assert.match(JSON.stringify(reopened.events), /requirements.*reopened/);
  assert.match(JSON.stringify(reopened.events), /Author text preserved/);
  assert.match(JSON.stringify(reopened.events), /\$idea2go-requirements/);
  const revised = await status(root);
  assert.equal(revised.revision, 4);
  assert.equal(revised.currentStage, "requirements");
  assert.deepEqual(revised.stages.idea, complete.stages.idea);
  assert.equal(revised.stages.requirements.state, "draft");
  assert.equal(revised.stages.tasks.state, "locked");
  for (const stage of ["requirements", "tasks"]) {
    assert.deepEqual(revised.stages[stage].registry, { ...complete.stages[stage].registry, approvalDigest: null });
  }
  assert.deepEqual((await readJson(tracePath)).links, []);
  for (const [index, file] of artifacts.entries()) assert.deepEqual(await readFile(file), documents[index]);

  for (const stage of ["IDEA", "TASKS"]) {
    f.model.replies.push(patchReply(`*** Begin Patch\n*** Update File: docs/${stage}.md\n@@\n-# ${stage === "IDEA" ? "Idea" : "Tasks"}\n+# forbidden\n*** End Patch`));
    const denied = await client.turn(thread, "Attempt the fixture patch outside the reopened draft.");
    assert.equal(hookRuns(denied, "preToolUse").length, 1, JSON.stringify(denied));
    assert.match(JSON.stringify(denied.events), /only docs\/REQUIREMENTS\.md/);
  }
  f.model.replies.push(patchReply("*** Begin Patch\n*** Update File: docs/REQUIREMENTS.md\n@@\n-- Conversational approval does not change state.\n+- Conversational approval leaves the stage and revision unchanged.\n*** End Patch"));
  const authored = await client.turn(thread, "$idea2go-requirements", skills.find(skill => skill.name === "idea2go-requirements"));
  assert.equal(authored.turn.status, "completed", JSON.stringify(authored));
  assert.equal(hookRuns(authored, "preToolUse").length, 1, JSON.stringify(authored));
  assert.equal(await readFile(artifacts[1], "utf8"), VALID_REQUIREMENTS_EN.replace(
    "Conversational approval does not change state.", "Conversational approval leaves the stage and revision unchanged."
  ));
  assert.deepEqual(await status(root), revised, "Authoring does not register IDs or change state");
  for (const [index, file] of artifacts.entries()) {
    if (index !== 1) assert.deepEqual(await readFile(file), documents[index]);
  }
  for (const [index, stage] of ["requirements", "tasks"].entries()) {
    const requests = f.model.requests.length;
    const approved = await client.turn(thread, "$idea2go-approve");
    assert.equal(hookRuns(approved, "userPromptSubmit").length, 1, JSON.stringify(approved));
    assert.equal(f.model.requests.length, requests);
    const updated = await status(root);
    assert.equal(updated.revision, 5 + index);
    assert.equal(updated.stages[stage].state, "approved");
    if (stage === "requirements") assert.equal(updated.stages.tasks.state, "draft");
  }
  assert.deepEqual(await readJson(tracePath), { ...JSON.parse(traceBefore), revision: 6 });
  execFileSync(process.execPath, [path.join(root, "Idea2Go-Validator")], { cwd: root });
}, 60000);
