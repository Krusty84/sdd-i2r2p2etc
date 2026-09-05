import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  copyDistribution,
  createInstalledProject,
  readJson,
  removeProject,
  VALID_IDEA_EN,
  writeArtifact
} from "../helpers.mjs";

function run(command, args, { cwd, env, stdin } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${command} exited with ${code}: ${stderr || stdout}`));
      }
    });
    child.stdin.end(stdin ?? "");
  });
}

async function runHook(script, cwd, payload) {
  const result = await run(process.execPath, [script], {
    cwd,
    stdin: JSON.stringify(payload)
  });
  return JSON.parse(result.stdout);
}

test("Codex CLI resolves, installs, and runs the repo-local .agents plugin", async () => {
  const project = await createInstalledProject("en");
  const codexHome = await mkdtemp(path.join(os.tmpdir(), "idea2go-codex-home-"));
  onTestFinished(() => Promise.all([
    removeProject(project.root),
    rm(codexHome, { recursive: true, force: true })
  ]));
  const env = { CODEX_HOME: codexHome };

  const version = await run("codex", ["--version"], { cwd: project.root, env });
  assert.match(version.stdout, /^codex-cli 0\.147\.0|^codex-cli /);

  const marketplaceResult = JSON.parse((await run(
    "codex",
    ["plugin", "marketplace", "add", project.root, "--json"],
    { cwd: project.root, env }
  )).stdout);
  assert.equal(marketplaceResult.marketplaceName, "idea2go-local");
  assert.equal(
    await realpath(marketplaceResult.installedRoot),
    await realpath(project.root)
  );

  const installResult = JSON.parse((await run(
    "codex",
    ["plugin", "add", "idea2go-workflow@idea2go-local", "--json"],
    { cwd: project.root, env }
  )).stdout);
  const installedPath = installResult.installedPath;

  const listing = JSON.parse((await run(
    "codex",
    ["plugin", "list", "--available", "--json"],
    { cwd: project.root, env }
  )).stdout);
  assert.equal(
    await realpath(listing.installed[0].source.path),
    await realpath(project.pluginRoot)
  );
  assert.match(listing.installed[0].source.path, /\.agents\/plugins\/idea2go-workflow$/);

  for (const skill of [
    "idea2go-idea",
    "idea2go-requirements",
    "idea2go-tasks",
    "idea2go-approve",
    "idea2go-reject"
  ]) {
    await access(path.join(installedPath, "skills", skill, "SKILL.md"));
    const metadata = await readFile(
      path.join(installedPath, "skills", skill, "agents", "openai.yaml"),
      "utf8"
    );
    assert.match(metadata, /allow_implicit_invocation:\s*false/);
  }

  const userPromptHook = path.join(installedPath, "runtime", "user-prompt-submit.mjs");
  const statusResult = await runHook(userPromptHook, project.root, {
    cwd: project.root,
    prompt: "idea2go status",
    permission_mode: "default"
  });
  assert.deepEqual(statusResult, { continue: true });

  const illegalApproval = await runHook(userPromptHook, project.root, {
    cwd: project.root,
    prompt: "idea2go approve idea",
    permission_mode: "default"
  });
  assert.deepEqual(illegalApproval, { continue: true });
  assert.equal((await readJson(path.join(project.root, ".agents", "STATUS.json"))).revision, 0);
  assert.deepEqual(await readJson(path.join(project.root, ".agents", "TRACE.json")), {
    schemaVersion: 1,
    links: []
  });

  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await runHook(userPromptHook, project.root, {
    cwd: project.root,
    prompt: "$idea2go-approve",
    permission_mode: "default"
  });
  const approved = await readJson(path.join(project.root, ".agents", "STATUS.json"));
  assert.equal(approved.revision, 1);
  assert.equal(approved.stages.idea.state, "approved");
  assert.equal(approved.stages.requirements.state, "draft");
  assert.deepEqual(await readJson(path.join(project.root, ".agents", "TRACE.json")), {
    schemaVersion: 1,
    links: []
  });

  const preToolHook = path.join(installedPath, "runtime", "pre-tool-use.mjs");
  const deniedWrite = await runHook(preToolHook, project.root, {
    cwd: project.root,
    tool_name: "apply_patch",
    tool_input: {
      command: "*** Begin Patch\n*** Update File: .agents/STATUS.json\n@@\n-old\n+new\n*** End Patch"
    }
  });
  assert.equal(
    deniedWrite.hookSpecificOutput.permissionDecision,
    "deny"
  );

  const deniedTraceWrite = await runHook(preToolHook, project.root, {
    cwd: project.root,
    tool_name: "apply_patch",
    tool_input: {
      command: "*** Begin Patch\n*** Update File: .agents/TRACE.json\n@@\n-old\n+new\n*** End Patch"
    }
  });
  assert.equal(
    deniedTraceWrite.hookSpecificOutput.permissionDecision,
    "deny"
  );

  const config = await readFile(path.join(codexHome, "config.toml"), "utf8");
  assert.doesNotMatch(config, /danger-full-access|bypassPermissions|bypass-hook-trust/);
  assert.doesNotMatch(config, /trusted.*hook|hook.*trusted/i);
});

test("a full in-place installation stays functional after manifest cleanup", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "idea2go-in-place-cli-"));
  onTestFinished(() => rm(temporaryRoot, { recursive: true, force: true }));
  const root = path.join(await realpath(temporaryRoot), "project");
  const codexHome = path.join(temporaryRoot, "codex-home");
  await mkdir(root);
  await mkdir(codexHome);
  await copyDistribution(root);
  const env = { CODEX_HOME: codexHome };
  const manifest = await readFile(path.join(root, "distribution-manifest.json"));
  const result = await run(process.execPath, [
    path.join(root, "install.mjs"),
    "--locale", "en", "--model", "gpt-5.6-sol",
    "--reasoning-effort", "high", "--web-search", "false"
  ], { cwd: root, env });

  assert.match(result.stdout, /Codex registration completed/u);
  assert.match(result.stdout, /Unchanged distribution files removed: \d+\./u);
  for (const relative of ["tests", "common", "locales", "install.mjs", "package.json"]) {
    await assert.rejects(access(path.join(root, relative)), { code: "ENOENT" });
  }
  assert.deepEqual(await readFile(path.join(root, "distribution-manifest.json")), manifest);
  const listing = JSON.parse((await run("codex", ["plugin", "list", "--available", "--json"], {
    cwd: root, env
  })).stdout);
  const pluginRoot = path.join(root, ".agents", "plugins", "idea2go-workflow");
  assert.equal(await realpath(listing.installed[0].source.path), await realpath(pluginRoot));
  await access(path.join(pluginRoot, "skills", "idea2go-idea", "SKILL.md"));
  const hook = path.join(pluginRoot, "runtime", "user-prompt-submit.mjs");
  await runHook(hook, root, { cwd: root, prompt: "$idea2go-idea", permission_mode: "default" });
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  await run(path.join(root, "Idea2Go-Validator"), [], { cwd: root, env });
  await runHook(hook, root, { cwd: root, prompt: "$idea2go-approve", permission_mode: "default" });
  const status = await readJson(path.join(root, ".agents", "STATUS.json"));
  assert.equal(status.stages.idea.state, "approved");
  assert.equal(status.stages.requirements.state, "draft");
});
