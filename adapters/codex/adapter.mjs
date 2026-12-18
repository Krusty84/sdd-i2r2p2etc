/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";

import {
  assertNoFullAccess, assertRunOk, classifyReply, parseJsonl, validateConfigSection
} from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

// Documented reasoning-effort values of `model_reasoning_effort`
// (https://learn.chatgpt.com/docs/config-file/config-reference).
const REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"];

// Known ChatGPT-account models at the time of writing; used by the installer
// prompt only. Any non-empty model string is accepted and validated by Codex.
const MODEL_OPTIONS = [
  { id: "gpt-6-astra", reasoningEfforts: REASONING_EFFORTS },
  { id: "gpt-5.6-sol", reasoningEfforts: REASONING_EFFORTS },
  { id: "gpt-5.6-terra", reasoningEfforts: REASONING_EFFORTS },
  { id: "gpt-5.6-luna", reasoningEfforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-5.5", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.4", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.4-mini", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.3-codex-spark", reasoningEfforts: ["low", "medium", "high", "xhigh"] }
];

/**
 * Codex CLI adapter. Every turn is `codex exec --json` with the
 * workspace-write sandbox; approvals are never requested (headless default,
 * reinforced with approval_policy="never"). Full-access modes are rejected.
 *
 *   fresh turn:  codex exec --json --skip-git-repo-check -C <workspace>
 *                    -s workspace-write -c approval_policy="never" [-m M]
 *                    [-c model_reasoning_effort="E"] -   (prompt on stdin)
 *   resume turn:  codex exec resume --json <thread-id> -  (sandbox and root
 *                are part of the recorded thread)
 *
 * Session id: the `thread.started` JSONL event's `thread_id`.
 */
export default class CodexAdapter extends AgentAdapter {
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
      modelSelection: true,
      reasoningEffort: true,
      toolRestrictions: true,
      internetSearch: false,
      attachments: true
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, {
      model: "string",
      reasoningEffort: "string",
      executable: "string",
      timeoutMs: "integer",
      contextWindowTokens: "integer"
    }, "codex");
    if (this.config.reasoningEffort !== undefined &&
        !REASONING_EFFORTS.includes(this.config.reasoningEffort)) {
      throw new AgentError("IDEA2GO-AGENT-004",
        `codex: unsupported reasoning effort "${this.config.reasoningEffort}". Use one of: ${REASONING_EFFORTS.join(", ")}.`);
    }
    if (this.config.sandbox !== undefined) {
      assertNoFullAccess(this.config.sandbox, "codex");
      throw new AgentError("IDEA2GO-AGENT-004",
        'codex: Idea2Go always uses --sandbox workspace-write; remove the "sandbox" key.');
    }
  }

  async getModelOptions() {
    return MODEL_OPTIONS;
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
      throw new AgentError("IDEA2GO-AGENT-003", "The codex executable was not found on PATH.");
    }
    assertNoFullAccess(this.config.sandbox, "codex");
    await this.validateConfig();

    const workspace = request.context.workspace;
    const overrides = [`-c`, `approval_policy="never"`];
    if (this.config.model) overrides.push("-m", this.config.model);
    if (this.config.reasoningEffort) {
      overrides.push("-c", `model_reasoning_effort="${this.config.reasoningEffort}"`);
    }

    const args = session.nativeSessionId
      ? ["exec", "resume", "--json", ...overrides, session.nativeSessionId, "-"]
      : ["exec", "--json", "--skip-git-repo-check", "-C", workspace,
          "-s", "workspace-write", ...overrides, "-"];

    session.handle = spawnProcess({
      executable, args, cwd: workspace,
      stdin: options.message ?? "",
      timeoutMs: options.timeoutMs,
      onStdoutLine: line => {
        try {
          const event = JSON.parse(line);
          if (event.type === "item.completed" && event.item?.type === "command_execution") {
            options.onProgress?.({ type: "progress", content: `$ ${event.item.command ?? ""}` });
          }
        } catch {
          // Progress rendering only; final parsing handles malformed output.
        }
      }
    });
    const run = await session.handle.done;
    assertRunOk(run, { agent: "Codex", allowExit: [1] });

    const events = parseJsonl(run.stdout);
    const failure = events.find(event => event.type === "turn.failed" || event.type === "error");
    if (failure) {
      throw new AgentError("IDEA2GO-AGENT-003",
        failure.error?.message ?? failure.message ?? "The Codex turn failed.");
    }
    const text = events
      .filter(event => event.type === "item.completed" && event.item?.type === "agent_message")
      .map(event => event.item.text)
      .at(-1);
    if (typeof text !== "string" || !text.trim()) {
      throw new AgentError("IDEA2GO-AGENT-003",
        `Codex produced no final message. Exit code ${run.code}.` +
        (run.stderr.trim() ? `\n${run.stderr.trim().split("\n").slice(-20).join("\n")}` : ""));
    }
    const threadId = events.find(event => event.type === "thread.started")?.thread_id ??
      session.nativeSessionId;
    return {
      type: classifyReply(text),
      content: text,
      sessionId: threadId ?? session.sessionId,
      metadata: { exitCode: run.code }
    };
  }
}
