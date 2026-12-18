/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";

import {
  assertRunOk, classifyReply, parseJsonl, validateConfigSection
} from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

/**
 * DeepSeek Harness adapter (`dsh`, github.com/deepseek-ai/deepseek-harness).
 * Every turn is the headless profile:
 *
 *   dsh headless --json --permission-mode workspace-write
 *       --approval-policy never [--session-id <id>] -
 *
 * with the rendered message on stdin and cwd set to the isolated workspace
 * (resume requires the same cwd and preset). Exit 0 plus a
 * `final` event with reason.kind "completed" marks success; everything else
 * is an error. Headless strings are bounded by dsh itself (8KB), so long
 * drafts always travel through the workspace file, never through chat text.
 *
 * The headless profile has no CLI flag for model selection; models are chosen
 * in dsh settings. resumeSession returns the stored id optimistically: dsh
 * validates it at spawn time, and a lost session surfaces as a turn error
 * that clears the saved id (the next start restores the context).
 */
export default class DeepSeekHarnessAdapter extends AgentAdapter {
  async #locate() {
    return resolveExecutable(this.manifest.executable, this.config.executable);
  }

  async getVersion() {
    const executable = await this.#locate();
    if (!executable) return null;
    const handle = spawnProcess({ executable, args: ["--version"], timeoutMs: 15000 });
    const run = await handle.done;
    if (run.code !== 0 || !run.stdout.trim()) return null;
    return run.stdout.trim();
  }

  async detect() {
    const executable = await this.#locate();
    if (!executable) return { available: false, executable: null, version: null };
    const version = await this.getVersion();
    return { available: version !== null, executable, version };
  }

  async getCapabilities() {
    return {
      headless: true,
      structuredOutput: true,
      streaming: true,
      sessionResume: true,
      modelSelection: false,
      reasoningEffort: false,
      toolRestrictions: true,
      internetSearch: false,
      attachments: false
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, {
      executable: "string",
      timeoutMs: "integer",
      contextWindowTokens: "integer"
    }, "deepseek-harness");
  }

  async startSession(request) {
    return { sessionId: randomUUID(), nativeSessionId: null };
  }

  async resumeSession(sessionId, context = {}) {
    return { sessionId, nativeSessionId: sessionId };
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
    if (!executable) {
      throw new AgentError("IDEA2GO-AGENT-003", "The dsh executable was not found on PATH.");
    }
    await this.validateConfig();

    const workspace = request.context.workspace;
    const args = ["headless", "--json", "--permission-mode", "workspace-write",
      "--approval-policy", "never"];
    if (session.nativeSessionId) args.push("--session-id", session.nativeSessionId);
    args.push("-");

    session.handle = spawnProcess({
      executable, args, cwd: workspace,
      stdin: options.message ?? "",
      timeoutMs: options.timeoutMs,
      onStdoutLine: line => {
        try {
          const event = JSON.parse(line);
          if (event.type === "tool_call") {
            options.onProgress?.({ type: "progress", content: `${event.tool ?? "tool"} ${event.callId ?? ""}`.trim() });
          }
        } catch {
          // Progress rendering only; final parsing handles malformed output.
        }
      }
    });
    const run = await session.handle.done;
    assertRunOk(run, { agent: "DeepSeek Harness" });

    const events = parseJsonl(run.stdout);
    const final = events.find(event => event.type === "final");
    if (!final) {
      throw new AgentError("IDEA2GO-AGENT-003",
        `DeepSeek Harness produced no final event. Exit code ${run.code}.` +
        (run.stderr.trim() ? `\n${run.stderr.trim().split("\n").slice(-20).join("\n")}` : ""));
    }
    const text = typeof final.text === "string" ? final.text : "";
    const kind = final.reason?.kind ?? "unknown";
    if (kind !== "completed") {
      throw new AgentError("IDEA2GO-AGENT-003", `DeepSeek Harness turn ended with reason "${kind}".`);
    }
    if (!text.trim()) {
      throw new AgentError("IDEA2GO-AGENT-003", "DeepSeek Harness produced an empty final message.");
    }
    return {
      type: classifyReply(text),
      content: text,
      sessionId: (typeof final.sessionId === "string" && final.sessionId) ||
        (events.find(event => event.type === "session")?.sessionId ?? null),
      metadata: { exitCode: run.code, reason: final.reason ?? null }
    };
  }
}
