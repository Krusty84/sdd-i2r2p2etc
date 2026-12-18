/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { assertRunOk, parseJsonl, validateConfigSection } from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

// Known context windows of the test models; mirrors adapters that document
// the capabilities of their models.
const CONTEXT_WINDOWS = { "mock-narrow": 8000 };

/**
 * Reference adapter over a test-only CLI emulator (cli.mjs in this
 * directory). It exercises every contract method against a deterministic
 * fake agent and serves as the working example in HOW_TO_ADD_A_NEW_AGENT.md.
 * The behaviour is scripted through the user message (see cli.mjs).
 */
export default class MockAdapter extends AgentAdapter {
  async #locate() {
    return resolveExecutable(process.execPath);
  }

  #cliPath() {
    return fileURLToPath(new URL("./cli.mjs", import.meta.url));
  }

  async getVersion() {
    return "mock-agent 1.0.0";
  }

  async detect() {
    const executable = await this.#locate();
    return executable
      ? { available: true, executable, version: await this.getVersion() }
      : { available: false, executable: null, version: null };
  }

  async getCapabilities() {
    return {
      headless: true,
      structuredOutput: true,
      streaming: false,
      // Test hook: `sessionResume: false` in the mock config section turns
      // the adapter into an agent without native sessions, the way the
      // orchestrator sees adapters like zcode.
      sessionResume: this.config.sessionResume !== false,
      modelSelection: false,
      reasoningEffort: false,
      toolRestrictions: false,
      internetSearch: false,
      attachments: false
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, {
      executable: "string", timeoutMs: "integer", sessionResume: "boolean",
      model: "string", contextWindowTokens: "integer"
    }, "mock");
  }

  async getContextWindow(model) {
    return typeof model === "string" ? (CONTEXT_WINDOWS[model] ?? null) : null;
  }

  async startSession(request) {
    return { sessionId: randomUUID(), nativeSessionId: null };
  }

  async resumeSession(sessionId, { workspace } = {}) {
    const state = await this.#readState(workspace);
    if (!state.sessions?.[sessionId]) {
      throw new AgentError("IDEA2GO-AGENT-006", "The saved mock session no longer exists.");
    }
    return { sessionId, nativeSessionId: sessionId };
  }

  async #readState(workspace) {
    try {
      return JSON.parse(await readFile(path.join(workspace, ".idea2go-mock", "state.json"), "utf8"));
    } catch {
      return {};
    }
  }

  async cancel(session) {
    if (session?.handle) {
      session.handle.cancel();
      return true;
    }
    return false;
  }

  async closeSession(session) {
    if (session?.handle) session.handle.cancel();
    session.handle = null;
  }

  async sendMessage(session, request, options = {}) {
    const executable = await this.#locate();
    const workspace = request.context.workspace;
    const inputDirectory = path.join(workspace, ".idea2go-mock");
    const messageFile = path.join(inputDirectory, "input.md");
    await mkdir(inputDirectory, { recursive: true });
    await writeFile(messageFile, options.message ?? "", "utf8");

    const args = ["--message-file", messageFile, "--workspace", workspace];
    if (session.nativeSessionId) args.push("--session-id", session.nativeSessionId);

    session.handle = spawnProcess({
      executable: process.execPath,
      args: [this.#cliPath(), ...args],
      cwd: workspace,
      timeoutMs: options.timeoutMs
    });
    const run = await session.handle.done;
    assertRunOk(run, { agent: "Mock agent" });

    const [result] = parseJsonl(run.stdout);
    if (!result || typeof result.content !== "string") {
      throw new AgentError("IDEA2GO-AGENT-003", "The mock agent produced no JSON result.");
    }
    return {
      type: result.type === "question" ? "question" : "message",
      content: result.content,
      sessionId: typeof result.sessionId === "string" ? result.sessionId : session.sessionId,
      metadata: { exitCode: run.code, ...(result.metadata ?? {}) }
    };
  }
}
