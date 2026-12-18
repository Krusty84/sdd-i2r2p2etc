/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { access } from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { assertRunOk, validateConfigSection } from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

// Confirmed installation path of the ZCode desktop bundle on macOS.
const BUNDLED_CANDIDATES = [
  "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs"
];

const ALLOWED_MODES = new Set(["edit", "build"]);

/**
 * ZCode adapter (Z.ai). Every turn is the single headless prompt:
 *
 *   zcode.cjs -p <message> --mode edit --cwd <workspace> --json
 *
 * The default permission mode of `-p` is yolo; Idea2Go never uses it and
 * passes --mode explicitly (edit: file edits apply, dangerous shell prompts
 * are not auto-approved and would stall until the turn timeout). There is no
 * CLI flag for model selection in the confirmed build.
 *
 * Capability honesty: `--json` output of `-p` mode is not documented with a
 * stable schema, so this adapter reports structuredOutput false and
 * sessionResume false. Without session resume the orchestrator re-sends the
 * full stage context and prior dialogue on every turn, which is the
 * documented fallback mechanism. A sess_<uuid> id found in the output is
 * still recorded for diagnostics.
 */
export default class ZCodeAdapter extends AgentAdapter {
  async #locate() {
    const override = await resolveExecutable(this.manifest.executable, this.config.executable);
    if (override) return override;
    for (const candidate of BUNDLED_CANDIDATES) {
      try {
        await access(candidate);
        return candidate;
      } catch {
        // Try the next candidate.
      }
    }
    return null;
  }

  async getVersion() {
    const executable = await this.#locate();
    if (!executable) return null;
    const handle = spawnProcess({ executable, args: ["--version"], timeoutMs: 30000 });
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
      structuredOutput: false,
      streaming: false,
      sessionResume: false,
      modelSelection: false,
      reasoningEffort: false,
      toolRestrictions: true,
      internetSearch: false,
      attachments: true
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, {
      executable: "string",
      timeoutMs: "integer",
      contextWindowTokens: "integer",
      mode: "string"
    }, "zcode");
    if (this.config.mode !== undefined && !ALLOWED_MODES.has(this.config.mode)) {
      throw new AgentError("IDEA2GO-AGENT-004",
        `zcode: mode must be one of ${[...ALLOWED_MODES].join(", ")}. Full-access modes are forbidden.`);
    }
  }

  async startSession(request) {
    return { sessionId: randomUUID(), nativeSessionId: null };
  }

  async resumeSession(sessionId, context = {}) {
    throw new AgentError("IDEA2GO-AGENT-006",
      "The zcode adapter does not support session resume; Idea2Go restores the context from its own data.");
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

  // Defensive extraction: the -p --json output has no documented schema.
  // Accepts a single JSON object or JSONL; falls back to the raw text.
  #extractReply(stdout) {
    const trimmed = stdout.trim();
    if (!trimmed) return { text: "", sessionId: null };

    const objects = [];
    for (const line of trimmed.split("\n")) {
      if (!line.trim()) continue;
      try {
        objects.push(JSON.parse(line));
      } catch {
        objects.length = 0;
        break;
      }
    }
    if (!objects.length && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
      try {
        objects.push(JSON.parse(trimmed));
      } catch {
        // Raw text fallback below.
      }
    }

    let sessionId = null;
    if (objects.length) {
      for (const object of objects) {
        sessionId ??= [object.sessionId, object.session_id, object.sessionID]
          .find(value => typeof value === "string" && /^sess_/u.test(value)) ?? null;
      }
      const text = objects.map(object => this.#textOf(object)).filter(text => text !== null);
      return { text: (text.at(-1) ?? "").trim(), sessionId };
    }
    return { text: trimmed, sessionId: null };
  }

  #textOf(object) {
    if (object === null || typeof object !== "object") return null;
    for (const key of ["text", "message", "content", "summary"]) {
      const value = object[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    if (typeof object.result === "object") return this.#textOf(object.result);
    return null;
  }

  async sendMessage(session, request, options = {}) {
    const executable = await this.#locate();
    if (!executable) {
      throw new AgentError("IDEA2GO-AGENT-003",
        "The zcode executable was not found. Install ZCode or set agents.zcode.executable to the CLI path.");
    }
    await this.validateConfig();

    const workspace = request.context.workspace;
    const args = ["-p", options.message ?? "",
      "--mode", this.config.mode ?? "edit",
      "--cwd", workspace, "--json"];

    session.handle = spawnProcess({
      executable, args, cwd: workspace, timeoutMs: options.timeoutMs
    });
    const run = await session.handle.done;
    assertRunOk(run, { agent: "ZCode" });

    const reply = this.#extractReply(run.stdout);
    if (!reply.text) {
      throw new AgentError("IDEA2GO-AGENT-003",
        `ZCode produced no reply. Exit code ${run.code}.` +
        (run.stderr.trim() ? `\n${run.stderr.trim().split("\n").slice(-20).join("\n")}` : ""));
    }
    return {
      type: "message",
      content: reply.text,
      sessionId: reply.sessionId,
      metadata: { exitCode: run.code, structured: reply.sessionId !== null }
    };
  }
}
