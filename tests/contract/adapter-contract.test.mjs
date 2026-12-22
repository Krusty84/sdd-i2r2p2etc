/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// The contract suite every adapter must pass. The mock adapter runs the full
// suite with its bundled CLI emulator; each real adapter runs the fixture
// parts (manifest, capabilities, config validation, structural checks) and a
// scripted-CLI smoke path guarded by an installed fake executable.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { AgentAdapter, AgentError, assertAgentResult } from "../../adapters/contract.mjs";
import { createRegistry } from "../../adapters/registry.mjs";
import { fakeCodexCatalog } from "../helpers.mjs";

const ADAPTERS_ROOT = path.resolve(import.meta.dir, "../../adapters");

async function registry(config = {}) {
  return createRegistry({ adaptersRoot: ADAPTERS_ROOT, config });
}

test("the registry loads every shipped adapter exactly once", async () => {
  const loaded = await registry();
  assert.deepEqual(loaded.ids().sort(), ["codex", "deepseek-harness", "mock", "opencode", "qwen-code", "zcode"]);
  for (const { id, adapter } of loaded.entries()) {
    assert.ok(adapter instanceof AgentAdapter, `${id} must extend AgentAdapter`);
    assert.equal(adapter.manifest.id, id);
    assert.equal(adapter.manifest.entrypoint, "adapter.mjs");
    assert.equal(adapter.manifest.apiVersion, 1);
  }
  assert.throws(() => loaded.get("claude"), AgentError);
  assert.throws(() => loaded.get("unknown"), AgentError);
});

test("every adapter declares the full capability object", async () => {
  const loaded = await registry();
  for (const { id, adapter } of loaded.entries()) {
    const capabilities = await adapter.getCapabilities();
    const keys = ["headless", "structuredOutput", "streaming", "sessionResume",
      "modelSelection", "reasoningEffort", "toolRestrictions", "internetSearch", "attachments"];
    assert.deepEqual(Object.keys(capabilities).sort(), keys.sort(), `${id} capabilities`);
    for (const value of Object.values(capabilities)) {
      assert.equal(typeof value, "boolean", `${id}: capability values must be boolean`);
    }
  }
});

test("adapters reject forbidden full-access configuration", async () => {
  const loaded = await registry({ agents: { codex: { sandbox: "danger-full-access" }, zcode: { mode: "yolo" } } });
  await assert.rejects(loaded.get("codex").validateConfig(), AgentError);
  await assert.rejects(loaded.get("zcode").validateConfig(), AgentError);
});

test("missing executables disable detection and model catalogs", async () => {
  const loaded = await registry();
  const saved = process.env.PATH;
  process.env.PATH = "";
  try {
    for (const { id, adapter } of loaded.entries()) {
      if (id !== "mock") assert.equal((await adapter.detect()).available, false, id);
      assert.equal(await adapter.getModelOptions(), null, id);
    }
  } finally {
    process.env.PATH = saved;
  }
});

test("unknown config keys are rejected by every adapter", async () => {
  const loaded = await registry({
    agents: {
      codex: { model: "gpt-5.5", nonsense: true },
      opencode: { model: "openai/gpt", nonsense: true },
      "deepseek-harness": { nonsense: true },
      "qwen-code": { nonsense: true },
      zcode: { mode: "edit", nonsense: true },
      mock: { nonsense: true }
    }
  });
  for (const { id, adapter } of loaded.entries()) {
    await assert.rejects(adapter.validateConfig(), error =>
      error instanceof AgentError && error.code === "IDEA2GO-AGENT-004", `${id} must reject unknown keys`);
  }
});

async function catalogDirectory() {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-catalog-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("Codex reads every page, skips hidden models and keeps per-model efforts", async () => {
  const root = await catalogDirectory();
  const executable = await fakeCodexCatalog(root);
  const loaded = await registry({ agents: { codex: { executable } } });
  assert.deepEqual(await loaded.get("codex").getModelOptions(), [
    { id: "test-orbit", displayName: "Orbit", isDefault: true,
      reasoningEfforts: ["swift", "deep"], defaultReasoningEffort: "swift" },
    { id: "test-wave", reasoningEfforts: ["ocean"] },
    { id: "test-plain" }
  ]);
  const pid = Number(await readFile(executable + ".pid", "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("OpenCode lists distinct provider/model IDs verbatim in the target directory", async () => {
  const root = await catalogDirectory();
  const executable = path.join(root, "opencode");
  await writeFile(executable, `#!/bin/sh
[ "$1" = models ] && [ "$PWD" = "$(dirname "$0")" ] || exit 1
printf '%s\\n' '' 'vendor/Model-A#test' 'invalid' 'vendor/Model-A#test' 'other/x/y'
`, { mode: 0o755 });
  const loaded = await registry({ agents: { opencode: { executable } } });
  const adapter = loaded.get("opencode");
  assert.deepEqual(await adapter.getModelOptions(root), [{ id: "vendor/Model-A#test" }, { id: "other/x/y" }]);
  await writeFile(executable, "#!/bin/sh\necho provider/new\n");
  assert.deepEqual(await adapter.getModelOptions(root), [{ id: "provider/new" }]);
});

test("an already aborted lookup starts neither Codex nor OpenCode", async () => {
  const root = await catalogDirectory();
  const executable = path.join(root, "catalog");
  await writeFile(executable, '#!/bin/sh\necho $$ > "$0.pid"\n', { mode: 0o755 });
  const loaded = await registry({ agents: { codex: { executable }, opencode: { executable } } });
  for (const id of ["codex", "opencode"]) {
    assert.equal(await loaded.get(id).getModelOptions(root, AbortSignal.abort()), null);
    await assert.rejects(readFile(executable + ".pid"), { code: "ENOENT" });
  }
});

test("a hung catalog process is killed after ten seconds", async () => {
  const root = await catalogDirectory();
  const executable = path.join(root, "codex");
  await writeFile(executable, '#!/bin/sh\necho $$ > "$0.pid"\nexec sleep 60\n', { mode: 0o755 });
  const loaded = await registry({ agents: { codex: { executable } } });
  const start = Date.now();
  assert.equal(await loaded.get("codex").getModelOptions(), null);
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 9500 && elapsed < 12000, String(elapsed));
  const pid = Number(await readFile(executable + ".pid", "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}, 15000);

test("interrupting a catalog lookup stops its detached CLI", async () => {
  const root = await catalogDirectory();
  const executable = path.join(root, "opencode");
  await writeFile(executable, '#!/bin/sh\necho $$ > "$0.pid"\nexec sleep 30\n', { mode: 0o755 });
  const lookup = Bun.spawn([process.execPath, "-e", `
    import OpenCode from "./opencode/adapter.mjs";
    const adapter = new OpenCode({ manifest: { executable: ${JSON.stringify(executable)} } });
    await adapter.getModelOptions();
  `], { cwd: ADAPTERS_ROOT });
  let pid;
  for (let i = 0; i < 100 && !pid; i++) {
    await Bun.sleep(20);
    pid = Number(await readFile(executable + ".pid", "utf8").catch(() => ""));
  }
  lookup.kill("SIGINT");
  await lookup.exited;
  assert.ok(pid > 1);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

// The mock adapter runs a complete scripted turn against its bundled emulator.
test("mock adapter completes a scripted turn and returns a contract-valid result", async () => {
  const loaded = await registry();
  const adapter = loaded.get("mock");
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-mock-contract-"));
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }); });

  const request = {
    stage: "idea",
    locale: "en",
    instructions: "Stage instructions.",
    context: {
      currentState: "draft", artifact: "docs/IDEA.md", template: "templates/idea.md",
      webSearch: false, restore: false, workspace: root,
      registry: { maxIssued: 0, activeIds: [], retiredIds: [] }, upstream: []
    },
    userMessage: "MOCK:ASK"
  };
  const session = await adapter.startSession(request);
  const result = await adapter.sendMessage(session, request, {
    message: "[Idea2Go stage context]\nArtifact: docs/IDEA.md\n\n[User message]\nMOCK:ASK",
    timeoutMs: 30000
  });
  await assertAgentResult(result);
  assert.equal(result.type, "question");
  assert.ok(result.sessionId?.startsWith("mock-session-"));

  // A resumed turn continues the same native session, exactly as the
  // orchestrator does after persisting result.sessionId.
  const resumedSession = await adapter.resumeSession(result.sessionId, { workspace: root });
  const again = await adapter.sendMessage(resumedSession, request, {
    message: "[User message]\nMOCK:REPLY answer", timeoutMs: 30000
  });
  assert.equal(again.sessionId, result.sessionId);
  await assert.rejects(adapter.resumeSession("mock-session-unknown", { workspace: root }),
    error => error.code === "IDEA2GO-AGENT-006");
});

// Fake-CLI smoke for the codex adapter: a scripted executable must produce a
// contract-valid result through the real spawn/parse path.
test("codex adapter turns a scripted CLI stream into a normalized result", async () => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "idea2go-codex-fakecli-"));
  onTestFinished(async () => { await rm(bin, { recursive: true, force: true }); });
  const fakeCodex = path.join(bin, "codex");
  await writeFile(fakeCodex, [
    "#!/bin/sh",
    'case "$*" in *" -m "*|*model_reasoning_effort*) exit 2;; esac',
    "printf '%s\\n' '{\"type\":\"thread.started\",\"thread_id\":\"0199-fixture\"}'",
    "printf '%s\\n' '{\"type\":\"item.completed\",\"item\":{\"id\":\"item_1\",\"type\":\"agent_message\",\"text\":\"Fixture reply?\"}}'",
    "printf '%s\\n' '{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}'",
    ""
  ].join("\n"));
  await chmod(fakeCodex, 0o755);

  const loaded = await registry({ agents: { codex: { executable: fakeCodex } } });
  const adapter = loaded.get("codex");
  const detection = await adapter.detect();
  assert.equal(detection.available, true);

  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-codex-ws-"));
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }); });
  const request = {
    stage: "requirements", locale: "en", instructions: "Stage instructions.",
    context: {
      currentState: "draft", artifact: "docs/REQUIREMENTS.md", template: "templates/requirements.md",
      webSearch: false, restore: false, workspace: root,
      registry: { maxIssued: 0, activeIds: [], retiredIds: [] }, upstream: []
    },
    userMessage: "continue"
  };
  const session = await adapter.startSession(request);
  const result = await adapter.sendMessage(session, request, { message: "Hello", timeoutMs: 30000 });
  await assertAgentResult(result);
  assert.equal(result.type, "question");
  assert.equal(result.sessionId, "0199-fixture");

  // A failing turn surfaces as a normalized AgentError, never a crash.
  await writeFile(fakeCodex, "#!/bin/sh\nexit 1\n");
  await chmod(fakeCodex, 0o755);
  await assert.rejects(adapter.sendMessage(session, request, { message: "x", timeoutMs: 30000 }), AgentError);
});
