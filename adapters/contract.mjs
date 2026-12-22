/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { access, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { assertSchema } from "../core/validation/schema-validator.mjs";

export const CONTRACT_API_VERSION = 1;
export const RESULT_TYPES = Object.freeze(["question", "message", "draft", "progress", "error"]);

/**
 * Normalized adapter failure (missing executable, timeout, malformed output).
 * The orchestrator reports code and message to the user and never retries
 * a failed turn automatically.
 */
export class AgentError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "AgentError";
    this.code = code;
  }
}

async function loadSchema(relative) {
  return JSON.parse(await readFile(new URL(relative, import.meta.url), "utf8"));
}

// Message structure checks (section: agent-independent message format).
export async function assertManifest(manifest) {
  assertSchema(manifest, await loadSchema("../schemas/agent/manifest.schema.json"), "IDEA2GO-AGENT-001");
}

export async function assertCapabilities(capabilities) {
  assertSchema(capabilities, await loadSchema("../schemas/agent/capabilities.schema.json"), "IDEA2GO-AGENT-001");
}

export async function assertAgentRequest(request) {
  assertSchema(request, await loadSchema("../schemas/agent/request.schema.json"), "IDEA2GO-AGENT-002");
}

export async function assertAgentResult(result) {
  assertSchema(result, await loadSchema("../schemas/agent/result.schema.json"), "IDEA2GO-AGENT-002");
}

// Manifest ids double as CLI command names and config keys.
export function isAgentId(value) {
  return typeof value === "string" && /^[a-z][a-z0-9-]*$/u.test(value);
}

/**
 * Locates the agent executable. Order: explicit configuration override,
 * then the manifest name on PATH. Returns an absolute path or null.
 * Never resolves through a shell or the current working directory.
 */
export async function resolveExecutable(name, override) {
  const candidates = [];
  if (typeof override === "string" && override.length > 0) {
    if (!path.isAbsolute(override)) {
      throw new AgentError("IDEA2GO-AGENT-003", `Configured executable must be an absolute path: ${override}`);
    }
    candidates.push(override);
  }
  if (path.isAbsolute(name)) {
    candidates.push(name);
  } else {
    for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
      if (entry) candidates.push(path.resolve(entry, name));
    }
  }

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

/**
 * @typedef {Object} ModelOption
 * @property {string} id
 * @property {string} [displayName]
 * @property {boolean} [isDefault]
 * @property {string[]} [reasoningEfforts]
 * @property {string} [defaultReasoningEffort]
 */

/**
 * The program contract (apiVersion 1). Every adapter extends this class and
 * implements each method; agent-specific logic must stay inside the adapter
 * module. Optional extension points may return null.
 */
export class AgentAdapter {
  constructor({ manifest, config }) {
    if (new.target === AgentAdapter) {
      throw new AgentError("IDEA2GO-AGENT-001", "AgentAdapter is abstract.");
    }
    this.manifest = manifest;
    this.config = config ?? {};
  }

  get id() {
    return this.manifest.id;
  }

  /** @returns {Promise<{available: boolean, executable: string|null, version: string|null}>} */
  async detect() {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement detect().`);
  }

  /** @returns {Promise<string|null>} */
  async getVersion() {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement getVersion().`);
  }

  /** @returns {Promise<Object>} capabilities object validated against the schema. */
  async getCapabilities() {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement getCapabilities().`);
  }

  /** Validates this agent's section of .agents/config.json. Throws AgentError. */
  async validateConfig() {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement validateConfig().`);
  }

  /**
   * Starts a native session for the request context. The request has been
   * validated against the contract before this call.
   * @returns {Promise<{sessionId: string, nativeSessionId: string|null}>}
   */
  async startSession(request) {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement startSession().`);
  }

  /**
   * Sends one turn. Returns a normalized result:
   * { type: question|message|draft|progress|error, content, sessionId, metadata }.
   */
  async sendMessage(session, request, options = {}) {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement sendMessage().`);
  }

  /**
   * Reconstructs a session object from a persisted native session id after an
   * Idea2Go restart. `context` carries { workspace } so adapters that keep
   * per-directory session stores can verify the id still exists; an adapter
   * that cannot verify or resume must throw AgentError, which makes the
   * orchestrator start a fresh session and restore the full stage context.
   */
  async resumeSession(sessionId, context = {}) {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement resumeSession().`);
  }

  /** Cancels the running turn without waiting for it. */
  async cancel(session) {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement cancel().`);
  }

  /** Releases native resources. Idempotent. */
  async closeSession(session) {
    throw new AgentError("IDEA2GO-AGENT-001", `${this.constructor.name} must implement closeSession().`);
  }

  /**
   * @param {string} [cwd] Target project directory.
   * @param {AbortSignal} [signal] Cancels the catalog lookup.
   * @returns {Promise<ModelOption[] | null>} Live catalog, or null if unavailable.
   */
  async getModelOptions(cwd, signal) {
    return null;
  }
}
