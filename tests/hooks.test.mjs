import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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

function patchPayload(root, command) {
  return {
    cwd: root,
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

  const immutable = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Update File: docs/IDEA.md\n@@\n-old\n+new\n*** End Patch")
  );
  assert.equal(isDenied(immutable), true);

  const nextStage = await evaluateToolUse(
    patchPayload(project.root, "*** Begin Patch\n*** Add File: docs/REQUIREMENTS.md\n+text\n*** End Patch")
  );
  assert.deepEqual(nextStage, {});
});
