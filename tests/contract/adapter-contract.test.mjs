/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// The contract suite every adapter must pass. The mock adapter runs the full
// suite with its bundled CLI emulator; each real adapter runs the fixture
// parts (manifest, capabilities, config validation, structural checks) and a
// scripted-CLI smoke path guarded by an installed fake executable.

import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { AgentAdapter, AgentError, assertAgentResult } from "../../adapters/contract.mjs";
import { createRegistry } from "../../adapters/registry.mjs";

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

test("adapters report unavailable detection without throwing", async () => {
  const loaded = await registry();
  for (const { id, adapter } of loaded.entries()) {
    if (id === "mock") continue;
    // Detection with the real environment: must resolve, never throw, and
    // report availability as a boolean with the manifest executable name.
    const detection = await adapter.detect();
    assert.equal(typeof detection.available, "boolean", `${id} detect()`);
    assert.ok(detection.executable === null || path.isAbsolute(detection.executable), `${id} executable`);
    assert.ok(detection.version === null || typeof detection.version === "string", `${id} version`);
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

test("getModelOptions is null or a structured non-empty list", async () => {
  const loaded = await registry();
  for (const { id, adapter } of loaded.entries()) {
    const options = await adapter.getModelOptions();
    assert.ok(options === null || (Array.isArray(options) && options.length > 0 &&
      options.every(option => typeof option.id === "string" &&
        Array.isArray(option.reasoningEfforts) && option.reasoningEfforts.length > 0)), `${id} getModelOptions`);
  }
});

test("getContextWindow is a positive integer or null for every adapter", async () => {
  const loaded = await registry();
  for (const { id, adapter } of loaded.entries()) {
    const known = await adapter.getContextWindow("some-model");
    assert.ok(known === null || (Number.isSafeInteger(known) && known > 0),
      `${id} getContextWindow must be a positive integer or null`);
    assert.equal(await adapter.getContextWindow(null), null, `${id} without a model`);
  }
  // The reference adapter documents the known capability of a test model.
  assert.equal(await loaded.get("mock").getContextWindow("mock-narrow"), 8000);
  assert.equal(await loaded.get("mock").getContextWindow("unknown-model"), null);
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
