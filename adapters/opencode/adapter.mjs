/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import {
  assertRunOk, classifyReply, parseJsonl, readModelCatalog, validateConfigSection
} from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

const MODEL_ID = /^\S+\/\S+$/u;

/**
 * OpenCode adapter. Every turn is `opencode run --format json` reading the
 * rendered message from stdin (arguments and piped stdin are merged by
 * OpenCode; without a positional message the stdin text is the message).
 *
 * The adapter never passes --auto or its hidden aliases: in non-interactive
 * runs OpenCode answers every permission "ask" with a rejection and the run
 * continues, which matches the least-privilege model. A restrictive
 * `opencode.json` written into the isolated workspace denies shell and, when
 * the stage policy is false, web tools.
 *
 * Session id: the `sessionID` field present on every JSONL line. Resuming an
 * unknown id would silently create a new session, so resumeSession verifies
 * the id exists in the per-directory session list first.
 */
export default class OpenCodeAdapter extends AgentAdapter {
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
      reasoningEffort: false,
      toolRestrictions: true,
      internetSearch: true,
      attachments: true
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, {
      model: "string",
      executable: "string",
      timeoutMs: "integer"
    }, "opencode");
    if (this.config.model !== undefined && !MODEL_ID.test(this.config.model)) {
      throw new AgentError("IDEA2GO-AGENT-004",
        'opencode: model must use the format provider/model (or provider/model#variant).');
    }
  }

  async getModelOptions(cwd, signal) {
    return readModelCatalog(await this.#locate(), ["models"], cwd, async (lines, stdin, closed) => {
      stdin.end();
      const ids = new Set();
      for await (const line of lines) {
        const id = line.trim();
        if (MODEL_ID.test(id)) ids.add(id);
      }
      if (await closed !== 0) return null;
      return Array.from(ids, id => ({ id }));
    }, signal);
  }

  async startSession(request) {
    return { sessionId: randomUUID(), nativeSessionId: null };
  }

  async resumeSession(sessionId, { workspace } = {}) {
    // An unknown --session id would silently create a new session; restore
    // the context instead when the id is gone.
    const known = await this.#knownSessions(workspace);
    if (!known || !known.includes(sessionId)) {
      throw new AgentError("IDEA2GO-AGENT-006", "The saved OpenCode session no longer exists.");
    }
    return { sessionId, nativeSessionId: sessionId };
  }

  async #knownSessions(workspace) {
    const executable = await this.#locate();
    if (!executable) return null;
    const handle = spawnProcess({
      executable, args: ["session", "list", "--format", "json"],
      cwd: workspace ?? process.cwd(), timeoutMs: 30000
    });
    const run = await handle.done;
    if (run.code !== 0) return null;
    try {
      const sessions = JSON.parse(run.stdout);
      return Array.isArray(sessions) ? sessions.map(session => session.id) : null;
    } catch {
      return null;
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

  async #writeWorkspacePolicy(workspace, webSearch) {
    const policy = {
      permissions: [
        { action: "edit", resource: "*", effect: "allow" },
        { action: "shell", resource: "*", effect: "deny" },
        { action: "webfetch", resource: "*", effect: webSearch ? "allow" : "deny" },
        { action: "websearch", resource: "*", effect: webSearch ? "allow" : "deny" }
      ]
    };
    await mkdir(workspace, { recursive: true });
    await writeFile(path.join(workspace, "opencode.json"), JSON.stringify(policy, null, 2) + "\n", "utf8");
  }

  async sendMessage(session, request, options = {}) {
    const executable = await this.#locate();
    if (!executable) {
      throw new AgentError("IDEA2GO-AGENT-003", "The opencode executable was not found on PATH.");
    }
    await this.validateConfig();

    const workspace = request.context.workspace;
    await this.#writeWorkspacePolicy(workspace, request.context.webSearch === true);

    const args = ["run", "--format", "json", "--title", `Idea2Go ${request.stage}`];
    if (session.nativeSessionId) args.push("--session", session.nativeSessionId);
    if (this.config.model) args.push("--model", this.config.model);

    session.handle = spawnProcess({
      executable, args, cwd: workspace,
      stdin: options.message ?? "",
      timeoutMs: options.timeoutMs,
      onStdoutLine: line => {
        try {
          const event = JSON.parse(line);
          if (event.type === "tool_use") {
            options.onProgress?.({
              type: "progress",
              content: `${event.part?.tool ?? "tool"}: ${event.part?.state?.title ?? ""}`
            });
          }
        } catch {
          // Progress rendering only; final parsing handles malformed output.
        }
      }
    });
    const run = await session.handle.done;
    assertRunOk(run, { agent: "OpenCode" });

    const events = parseJsonl(run.stdout);
    const failure = events.find(event => event.type === "error");
    if (failure) {
      throw new AgentError("IDEA2GO-AGENT-003", failure.error?.message ?? "The OpenCode turn failed.");
    }
    const text = events
      .filter(event => event.type === "text" && typeof event.part?.text === "string")
      .map(event => event.part.text)
      .at(-1);
    if (typeof text !== "string" || !text.trim()) {
      throw new AgentError("IDEA2GO-AGENT-003",
        `OpenCode produced no reply. Exit code ${run.code}.` +
        (run.stderr.trim() ? `\n${run.stderr.trim().split("\n").slice(-20).join("\n")}` : ""));
    }
    const sessionId = events.find(event => typeof event.sessionID === "string")?.sessionID ??
      session.nativeSessionId;
    return {
      type: classifyReply(text),
      content: text,
      sessionId: sessionId ?? session.sessionId,
      metadata: { exitCode: run.code }
    };
  }
}
