/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { executeControlCommand } from "../common/plugin/runtime/controller.mjs";
import { evaluateToolUse } from "../common/plugin/runtime/pre-tool-use.mjs";
import { handleUserPromptSubmit } from "../common/plugin/runtime/user-prompt-submit.mjs";
import {
  createInstalledProject,
  readJson,
  removeProject,
  VALID_IDEA_EN,
  writeArtifact
} from "./helpers.mjs";

function runHook(script, payload, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0) {
        reject(new Error(`Hook exited with ${code}: ${stderr}`));
      } else {
        resolve(JSON.parse(stdout));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

function patchPayload(cwd, command) {
  return {
    cwd,
    tool_name: "apply_patch",
    tool_input: { command }
  };
}

function isDenied(result) {
  return result.hookSpecificOutput?.permissionDecision === "deny";
}

test("UserPromptSubmit allows ordinary prompts and blocks malformed decision candidates", async () => {
  assert.deepEqual(
    await handleUserPromptSubmit({ prompt: "Explain specification-driven development." }),
    { continue: true }
  );

  assert.deepEqual(
    await handleUserPromptSubmit({ prompt: "IDEA2GO approve idea" }),
    { continue: true }
  );

  const malformedSkill = await handleUserPromptSubmit({ prompt: "$IDEA2GO-approve" });
  assert.equal(malformedSkill.decision, "block");
  assert.match(malformedSkill.reason, /IDEA2GO-STATE-005/);
});

test("UserPromptSubmit no longer treats idea2go status as a control command", async () => {
  assert.deepEqual(
    await handleUserPromptSubmit({ prompt: "idea2go status" }),
    { continue: true }
  );
});

test("UserPromptSubmit applies an explicit decision skill to the current stage", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const result = await runHook(
    path.join(project.pluginRoot, "runtime", "user-prompt-submit.mjs"),
    {
      cwd: project.root,
      prompt: "$idea2go-reject",
      permission_mode: "default"
    },
    project.root
  );

  assert.equal(result.decision, "block");
  assert.match(result.reason, /idea.*draft/isu);
  const status = await readJson(path.join(project.root, ".agents", "STATUS.json"));
  assert.equal(status.currentStage, "idea");
  assert.equal(status.stages.idea.state, "draft");
  assert.equal(status.revision, 1);
});

test("UserPromptSubmit applies a qualified decision skill selected by Codex", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);

  const result = await runHook(
    path.join(project.pluginRoot, "runtime", "user-prompt-submit.mjs"),
    {
      cwd: project.root,
      prompt: "$idea2go-workflow:idea2go-approve",
      permission_mode: "default"
    },
    project.root
  );

  assert.equal(result.decision, "block");
  assert.match(result.reason, /requirements/isu);
  const status = await readJson(path.join(project.root, ".agents", "STATUS.json"));
  assert.equal(status.currentStage, "requirements");
  assert.equal(status.stages.idea.state, "approved");
  assert.equal(status.stages.requirements.state, "draft");
  assert.equal(status.revision, 1);
});

test("PreToolUse allows only the active draft artifact for apply_patch", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  const allowed = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Add File: docs/IDEA.md\n+text\n*** End Patch")
  );
  assert.deepEqual(allowed, {});

  const agents = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Update File: .agents/STATUS.json\n@@\n-old\n+new\n*** End Patch")
  );
  assert.equal(isDenied(agents), true);

  const trace = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Update File: .agents/TRACE.json\n@@\n-old\n+new\n*** End Patch")
  );
  assert.equal(isDenied(trace), true);

  const source = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Add File: src/app.js\n+text\n*** End Patch")
  );
  assert.equal(isDenied(source), true);

  const traversal = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Add File: ../IDEA.md\n+text\n*** End Patch")
  );
  assert.equal(isDenied(traversal), true);
});

for (const operation of ["Add", "Update"]) {
  for (const [cwd, target, allowed] of [
    [".", "docs/IDEA.md", true],
    ["nested", "../docs/IDEA.md", true],
    ["nested", "docs/IDEA.md", false],
    ["nested", "<project>/docs/IDEA.md", true],
    ["nested/work", "../../docs/IDEA.md", true],
    [".", "../IDEA.md", false],
    ["nested", "../../IDEA.md", false],
    ["nested/work", "../../../IDEA.md", false],
    ["nested", "<project>/../IDEA.md", false]
  ]) {
    test(`PreToolUse resolves ${operation} File from ${cwd}: ${target}`, async () => {
      const project = await createInstalledProject();
      onTestFinished(() => removeProject(project.root));
      await mkdir(path.join(project.root, "nested", "work"), { recursive: true });
      assert.equal((await readJson(path.join(project.root, ".agents", "STATUS.json"))).stages.idea.state, "draft");
      if (operation === "Update") {
        await writeArtifact(project.root, "IDEA.md", "old\n");
        await mkdir(path.join(project.root, "nested", "docs"));
        await writeFile(path.join(project.root, "nested", "docs", "IDEA.md"), "old\n");
      }

      const body = operation === "Add" ? "+new" : "@@\n-old\n+new";
      const result = await evaluateToolUse(patchPayload(path.join(project.root, cwd),
        `*** Begin Patch\n*** ${operation} File: ${target.replace("<project>", project.root)}\n${body}\n*** End Patch`));
      if (allowed) {
        assert.deepEqual(result, {});
      } else {
        assert.equal(isDenied(result), true);
        assert.match(result.hookSpecificOutput.permissionDecisionReason,
          target === "docs/IDEA.md" ? /only docs\/IDEA\.md/ : /Path escapes the project/);
      }
    });
  }

  test(`PreToolUse denies ${operation} File for protected targets from a subdirectory`, async () => {
    const project = await createInstalledProject();
    onTestFinished(() => removeProject(project.root));
    const cwd = path.join(project.root, "nested");
    await mkdir(cwd);
    for (const target of ["../.agents/STATUS.json", "../.agents/TRACE.json", "../docs/REQUIREMENTS.md", "../src/app.js"]) {
      const body = operation === "Add" ? "+new" : "@@\n-old\n+new";
      const result = await evaluateToolUse(patchPayload(cwd,
        `*** Begin Patch\n*** ${operation} File: ${target}\n${body}\n*** End Patch`));
      assert.equal(isDenied(result), true, target);
      assert.match(result.hookSpecificOutput.permissionDecisionReason, /only docs\/IDEA\.md/);
    }
  });
}

test("PreToolUse allows adding IDEA from a subdirectory before docs exists", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const cwd = path.join(project.root, "nested");
  await mkdir(cwd);
  await assert.rejects(access(path.join(project.root, "docs")), { code: "ENOENT" });
  assert.deepEqual(await evaluateToolUse(patchPayload(cwd,
    "*** Begin Patch\n*** Add File: ../docs/IDEA.md\n+new\n*** End Patch")), {});
});

test("PreToolUse resolves patch paths from the canonical working directory", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const nested = path.join(project.root, "nested", "work");
  const cwd = path.join(project.root, "alias");
  await mkdir(nested, { recursive: true });
  await symlink(nested, cwd);
  assert.deepEqual(await evaluateToolUse(patchPayload(cwd,
    "*** Begin Patch\n*** Add File: ../../docs/IDEA.md\n+new\n*** End Patch")), {});
});

test("PreToolUse denies Delete, Move, and mixed patches from a subdirectory", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const cwd = path.join(project.root, "nested");
  await mkdir(cwd);
  await writeArtifact(project.root, "IDEA.md", "old\n");
  for (const [body, reason] of [
    ["*** Delete File: ../docs/IDEA.md", /deleted or moved/],
    ["*** Update File: ../docs/IDEA.md\n*** Move to: ../docs/moved.md\n@@\n-old\n+new", /deleted or moved/],
    ["*** Add File: ../docs/IDEA.md\n+new\n*** Add File: docs/IDEA.md\n+forbidden", /only docs\/IDEA\.md/],
    ["*** Update File: ../docs/IDEA.md\n@@\n-old\n+new\n*** Update File: ../.agents/STATUS.json\n@@\n-old\n+new", /only docs\/IDEA\.md/]
  ]) {
    const result = await evaluateToolUse(patchPayload(cwd, `*** Begin Patch\n${body}\n*** End Patch`));
    assert.equal(isDenied(result), true, body);
    assert.match(result.hookSpecificOutput.permissionDecisionReason, reason);
  }
});

test("PreToolUse rejects symlink targets", async () => {
  const project = await createInstalledProject();
  const outside = await mkdtemp(path.join(os.tmpdir(), "idea2go-outside-"));
  onTestFinished(() => Promise.all([removeProject(project.root), rm(outside, { recursive: true, force: true })]));
  await mkdir(path.join(project.root, "docs"), { recursive: true });
  await writeFile(path.join(outside, "IDEA.md"), "outside", "utf8");
  await symlink(path.join(outside, "IDEA.md"), path.join(project.root, "docs", "IDEA.md"));

  const result = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Update File: docs/IDEA.md\n@@\n-old\n+new\n*** End Patch")
  );
  assert.equal(isDenied(result), true);
  assert.match(result.hookSpecificOutput.permissionDecisionReason, /Symbolic links/);
});

for (const operation of ["Add", "Update"]) {
  for (const component of ["file", "parent"]) {
    test(`PreToolUse rejects ${operation} File through a symlink ${component} from a subdirectory`, async () => {
      const project = await createInstalledProject();
      const outside = await mkdtemp(path.join(os.tmpdir(), "idea2go-outside-"));
      onTestFinished(() => Promise.all([removeProject(project.root), rm(outside, { recursive: true, force: true })]));
      const cwd = path.join(project.root, "nested");
      await mkdir(cwd);
      await writeFile(path.join(outside, "IDEA.md"), "old\n");
      if (component === "file") {
        await mkdir(path.join(project.root, "docs"));
        await symlink(path.join(outside, "IDEA.md"), path.join(project.root, "docs", "IDEA.md"));
      } else {
        await symlink(outside, path.join(project.root, "docs"));
      }
      const body = operation === "Add" ? "+new" : "@@\n-old\n+new";
      const result = await evaluateToolUse(patchPayload(cwd,
        `*** Begin Patch\n*** ${operation} File: ../docs/IDEA.md\n${body}\n*** End Patch`));
      assert.equal(isDenied(result), true);
      assert.match(result.hookSpecificOutput.permissionDecisionReason, /Symbolic links/);
    });
  }

  test(`PreToolUse rejects ${operation} File through symlink aliases of the active artifact`, async () => {
    const project = await createInstalledProject();
    onTestFinished(() => removeProject(project.root));
    const cwd = path.join(project.root, "nested");
    await mkdir(cwd);
    await writeArtifact(project.root, "IDEA.md", "old\n");
    await symlink(path.join(project.root, "docs", "IDEA.md"), path.join(cwd, "IDEA.md"));
    await symlink(path.join(project.root, "docs"), path.join(cwd, "docs"));
    for (const target of ["IDEA.md", "docs/IDEA.md"]) {
      const body = operation === "Add" ? "+new" : "@@\n-old\n+new";
      const result = await evaluateToolUse(patchPayload(cwd,
        `*** Begin Patch\n*** ${operation} File: ${target}\n${body}\n*** End Patch`));
      assert.equal(isDenied(result), true, target);
      assert.match(result.hookSpecificOutput.permissionDecisionReason, /Symbolic links/);
    }
  });
}

test("PreToolUse permits conservative read-only Bash and denies changing Bash", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  assert.deepEqual(
    await evaluateToolUse({
      cwd: project.root,
      tool_name: "Bash",
      tool_input: { command: "sed -n '1,40p' .agents/STATUS.json | rg draft" }
    }),
    {}
  );
  assert.deepEqual(
    await evaluateToolUse({
      cwd: project.root,
      tool_name: "Bash",
      tool_input: { command: "bun --version" }
    }),
    {}
  );

  const nodeVersion = await evaluateToolUse({
    cwd: project.root,
    tool_name: "Bash",
    tool_input: { command: "node --version" }
  });
  assert.equal(isDenied(nodeVersion), true);

  const result = await evaluateToolUse({
    cwd: project.root,
    tool_name: "Bash",
    tool_input: { command: "printf changed > .agents/STATUS.json" }
  });
  assert.equal(isDenied(result), true);

  const backgroundBypass = await evaluateToolUse({
    cwd: project.root,
    tool_name: "Bash",
    tool_input: { command: "cat .agents/STATUS.json & rm .agents/STATUS.json" }
  });
  assert.equal(isDenied(backgroundBypass), true);
});

test("PreToolUse denies the sed write-command bypass", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  const result = await evaluateToolUse({
    cwd: project.root,
    tool_name: "Bash",
    tool_input: { command: "sed -n 'w .agents/TRACE.json' docs/IDEA.md" }
  });
  assert.equal(result.hookSpecificOutput?.permissionDecision, "deny");
  assert.equal(result.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(typeof result.hookSpecificOutput.permissionDecisionReason, "string");
});

test("PreToolUse allows sed line and range printing with literal input paths", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  for (const command of [
    "sed -n '1p' docs/IDEA.md",
    'sed -n "2,40p" docs/IDEA.md',
    "sed -n 1,1p docs/IDEA.md",
    "sed -n '01,040p' docs/IDEA.md",
    "sed -n '1,40p' docs/IDEA.md .agents/STATUS.json .agents/TRACE.json",
    "sed -n '1p' 'docs/Idea draft.md' \"docs/Идея.md\"",
    "sed -n '1p' ./-input.md",
    `sed -n '1p' '${path.join(project.root, ".agents", "STATUS.json")}'`,
    "/usr/bin/sed\t-n\t'1p'\t.agents/STATUS.json",
    "sed -n '1,40p' .agents/STATUS.json | rg draft"
  ]) {
    assert.deepEqual(await evaluateToolUse({
      cwd: project.root,
      tool_name: "Bash",
      tool_input: { command }
    }), {}, command);
  }
});

test("PreToolUse rejects unsupported sed syntax and shell expansions", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  for (const command of [
    "sed",
    "sed -n",
    "sed -n '1p'",
    "sed '1p' docs/IDEA.md",
    "sed -n 'p' docs/IDEA.md",
    "sed -n '0p' docs/IDEA.md",
    "sed -n '0,2p' docs/IDEA.md",
    "sed -n '2,0p' docs/IDEA.md",
    "sed -n '2,1p' docs/IDEA.md",
    "sed -n '9007199254740993,9007199254740992p' docs/IDEA.md",
    "sed -n '-1p' docs/IDEA.md",
    "sed -n '1.5p' docs/IDEA.md",
    "sed -n '1,$p' docs/IDEA.md",
    "sed -n '/draft/p' docs/IDEA.md",
    "sed -n '1p;2p' docs/IDEA.md",
    "sed -n '1p\n2p' docs/IDEA.md",
    "sed -n '1p ' docs/IDEA.md",
    "sed -n -e '1p' docs/IDEA.md",
    "sed -ne '1p' docs/IDEA.md",
    "sed -n '1p' -e '2p' docs/IDEA.md",
    "sed -n '1p' docs/IDEA.md '-e' '2p'",
    'sed -n "1p" docs/IDEA.md "--expression=2p"',
    "sed -n '1p' -f script.sed docs/IDEA.md",
    "sed -n '1p' docs/IDEA.md --file=script.sed",
    "sed -nfscript.sed docs/IDEA.md",
    "sed -n -i '' '1p' docs/IDEA.md",
    "sed -n --in-place '1p' docs/IDEA.md",
    "sed -n -E '1p' docs/IDEA.md",
    "sed --quiet '1p' docs/IDEA.md",
    "sed -n '1p' -- docs/IDEA.md",
    "sed -n '1p' -",
    "sed -n '1p' ''",
    'sed -n "1p" ""',
    "sed -n '1p' 'docs/IDEA.md",
    'sed -n "1p" docs/IDEA.md"',
    "sed -n '1'p docs/IDEA.md",
    "sed -n '1p' docs/'IDEA.md'",
    "sed -n '1p' $INPUT",
    'sed -n "1p" "$INPUT"',
    "sed -n '1p' *.md",
    "sed -n '1p' docs/IDE?.md",
    "sed -n '1p' docs/[I]*.md",
    "sed -n '1p' ~/IDEA.md",
    "sed -n '1p' #docs/IDEA.md",
    "sed -n '1p' $(cat inputs.txt)",
    "sed -n '1p' `cat inputs.txt`",
    "sed -n '1p' <(cat docs/IDEA.md)",
    "sed -n '1p' docs/IDEA.md > .agents/TRACE.json",
    "sed -n '1p' docs/IDEA.md & cat .agents/STATUS.json",
    "sed -n '1p' docs/IDEA.md && touch changed",
    "sed -n 'e printf changed' docs/IDEA.md",
    "sed -n 's/.*/printf changed/e' docs/IDEA.md",
    "sed -n 'r script.sed' docs/IDEA.md"
  ]) {
    assert.equal(isDenied(await evaluateToolUse({
      cwd: project.root,
      tool_name: "Bash",
      tool_input: { command }
    })), true, command);
  }
});

test("installed PreToolUse gates sed execution and preserves protected files byte for byte", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
  await executeControlCommand({
    cwd: project.root,
    command: { action: "approve" },
    pluginRoot: project.pluginRoot
  });

  const targets = [".agents/STATUS.json", ".agents/TRACE.json", "docs/IDEA.md"];
  const snapshots = await Promise.all(targets.map(target => readFile(path.join(project.root, target))));
  const cases = [
    { command: "sed -n '1p' docs/IDEA.md", output: "# Idea\n" },
    { command: 'sed -n "1,3p" docs/IDEA.md', output: "# Idea\n\n## Problem\n" },
    { command: "sed -n '1,40p' .agents/STATUS.json | rg draft", output: /draft/u }
  ];
  await writeArtifact(project.root, "Idea draft.md", "second input\n");
  cases.push({
    command: "sed -n '1,1000p' docs/IDEA.md 'docs/Idea draft.md'",
    output: `${VALID_IDEA_EN}second input\n`
  });

  for (const [index, target] of targets.entries()) {
    const script = `write-${index}.sed`;
    await writeFile(path.join(project.root, script), `w ${target}\n`, "utf8");
    for (const command of [
      `sed -n 'w ${target}' docs/IDEA.md`,
      `sed -n "w ${target}" docs/IDEA.md`,
      `sed -n w\\ ${target} docs/IDEA.md`,
      `sed -n 'w ${path.join(project.root, target)}' docs/IDEA.md`,
      `sed -n "w ${path.join(project.root, target)}" docs/IDEA.md`,
      `sed -n 's/^/changed/w ${target}' docs/IDEA.md`,
      `sed -n '1p' -e 'w ${target}' docs/IDEA.md`,
      `sed -n '1p' docs/IDEA.md "--expression=w ${target}"`,
      `sed -n '1p; w ${target}' docs/IDEA.md`,
      `sed -n -f ${script} docs/IDEA.md`,
      `sed -n --file=${script} docs/IDEA.md`,
      `sed -n '1p' docs/IDEA.md '-f' '${script}'`,
      `sed -n '1p' ${target} -i`,
      `sed -n '1p' ${target} --in-place`
    ]) {
      cases.push({ command });
    }
  }

  for (const { command, output } of cases) {
    const result = await runHook(
      path.join(project.pluginRoot, "runtime", "pre-tool-use.mjs"),
      { cwd: project.root, tool_name: "Bash", tool_input: { command } },
      project.root
    );
    if (!isDenied(result)) {
      assert.deepEqual(result, {}, command);
      const execution = spawnSync("/bin/sh", ["-c", command], {
        cwd: project.root,
        encoding: "utf8",
        timeout: 5000
      });
      assert.equal(execution.status, 0, `${command}: ${execution.error ?? execution.stderr}`);
      if (output instanceof RegExp) {
        assert.match(execution.stdout, output, command);
      } else if (output !== undefined) {
        assert.equal(execution.stdout, output, command);
      }
    }
    for (const [index, target] of targets.entries()) {
      assert.deepEqual(await readFile(path.join(project.root, target)), snapshots[index], `${command}: ${target}`);
    }
    assert.equal(isDenied(result), output === undefined, command);
    if (isDenied(result)) {
      assert.deepEqual(Object.keys(result), ["hookSpecificOutput"]);
      assert.equal(result.hookSpecificOutput.hookEventName, "PreToolUse");
      assert.equal(typeof result.hookSpecificOutput.permissionDecisionReason, "string");
    }
  }
});

test("PreToolUse permits only the argument-free standalone validator", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));

  assert.deepEqual(
    await evaluateToolUse({
      cwd: project.root,
      tool_name: "Bash",
      tool_input: { command: "./Idea2Go-Validator" }
    }),
    {}
  );

  for (const command of [
    "./Idea2Go-Validator docs/IDEA.md",
    "./Idea2Go-Validator && rm docs/IDEA.md"
  ]) {
    const result = await evaluateToolUse({
      cwd: project.root,
      tool_name: "Bash",
      tool_input: { command }
    });
    assert.equal(isDenied(result), true);
  }
});

test("PreToolUse keeps approved artifacts immutable", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);

  await executeControlCommand({
    cwd: project.root,
    command: { action: "approve" },
    pluginRoot: project.pluginRoot
  });

  await mkdir(path.join(project.root, "nested"));
  for (const [cwd, target] of [[project.root, "docs/IDEA.md"], [path.join(project.root, "nested"), "../docs/IDEA.md"]]) {
    for (const operation of ["Add", "Update"]) {
      const body = operation === "Add" ? "+new" : "@@\n-old\n+new";
      const immutable = await evaluateToolUse(patchPayload(cwd,
        `*** Begin Patch\n*** ${operation} File: ${target}\n${body}\n*** End Patch`));
      assert.equal(isDenied(immutable), true);
      assert.match(immutable.hookSpecificOutput.permissionDecisionReason, /only docs\/REQUIREMENTS\.md/);
    }
  }

  const nextStage = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Add File: docs/REQUIREMENTS.md\n+text\n*** End Patch")
  );
  assert.deepEqual(nextStage, {});
});

for (const namespace of ["", "idea2go-workflow:"]) {
  test(`UserPromptSubmit handles ${namespace || "short"} reopen and blocks malformed or forbidden decisions`, async () => {
    const project = await createInstalledProject();
    onTestFinished(() => removeProject(project.root));
    await writeArtifact(project.root, "IDEA.md", VALID_IDEA_EN);
    await executeControlCommand({ cwd: project.root, pluginRoot: project.pluginRoot, command: { action: "approve" } });
    const hook = path.join(project.pluginRoot, "runtime", "user-prompt-submit.mjs");
    const reject = `$${namespace}idea2go-reject`;
    const files = [".agents/STATUS.json", ".agents/TRACE.json", "docs/IDEA.md"].map(file => path.join(project.root, file));
    for (const [prompt, mode, code] of [
      [`${reject} requirements`, "default", "IDEA2GO-STATE-001"],
      [`${reject} tasks`, "default", "IDEA2GO-STATE-001"],
      [`${reject} architecture`, "default", "IDEA2GO-STATE-005"],
      [`${reject} IDEA`, "default", "IDEA2GO-STATE-005"],
      [`${reject} idea now`, "default", "IDEA2GO-STATE-005"],
      [`${reject} idea\n$idea2go-approve`, "default", "IDEA2GO-STATE-005"],
      [`$${namespace}idea2go-approve idea`, "default", "IDEA2GO-STATE-005"],
      [`${reject} idea`, "bypassPermissions", "IDEA2GO-SECURITY-001"]
    ]) {
      const before = await Promise.all(files.map(file => readFile(file)));
      const result = await runHook(hook, { cwd: project.root, prompt, permission_mode: mode }, project.root);
      assert.equal(result.decision, "block", prompt);
      assert.ok(result.reason.includes(code), result.reason);
      assert.deepEqual(await Promise.all(files.map(file => readFile(file))), before);
    }
    const result = await runHook(hook, { cwd: project.root, prompt: `${reject} idea` }, project.root);
    assert.equal(result.decision, "block");
    assert.match(result.reason, /idea.*reopened/);
    const saved = await readJson(files[0]);
    assert.equal(saved.currentStage, "idea");
    assert.equal(saved.stages.idea.state, "draft");
    assert.equal(saved.stages.requirements.state, "locked");
    assert.equal(saved.revision, 2);
  });
}
