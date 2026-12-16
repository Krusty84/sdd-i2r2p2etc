/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { AgentError } from "./contract.mjs";

/**
 * Agent-neutral helpers shared by the CLI adapters. Nothing here knows a
 * specific agent: adapters remain the only place that turns these generic
 * primitives into concrete command lines.
 */

// Maps a finished transport run to an exception for the common failure modes.
export function assertRunOk(run, { agent, allowExit }) {
  if (run.timedOut) {
    throw new AgentError("IDEA2GO-AGENT-005", `${agent} timed out. The turn was terminated.`);
  }
  if (run.cancelled) {
    throw new AgentError("IDEA2GO-AGENT-005", `${agent} was cancelled.`);
  }
  if (run.overflow) {
    throw new AgentError("IDEA2GO-AGENT-003", `${agent} produced more output than Idea2Go can capture.`);
  }
  if (run.signal && run.code === null) {
    throw new AgentError("IDEA2GO-AGENT-003", `${agent} was terminated by signal ${run.signal}.`);
  }
  if (run.code !== 0 && !allowExit?.includes(run.code)) {
    throw new AgentError("IDEA2GO-AGENT-003",
      `${agent} exited with code ${run.code}.` + (run.stderr.trim() ? `\n${run.stderr.trim()}` : ""));
  }
}

// Parses newline-delimited JSON. Blank lines are skipped; the first
// non-JSON line aborts (agent output must follow the documented stream).
export function parseJsonl(stdout) {
  return stdout.split("\n").filter(line => line.trim() !== "").map(line => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new AgentError("IDEA2GO-AGENT-003", `Malformed agent JSONL line: ${line.slice(0, 400)}`);
    }
  });
}

// A reply that ends with a question mark asks the user for information.
// The orchestrator never derives control decisions from this classification.
export function classifyReply(text) {
  const trimmed = text.trimEnd();
  const lastParagraph = trimmed.split(/\n{2,}/).at(-1) ?? "";
  return /[?]\s*$/u.test(lastParagraph.trimEnd()) ? "question" : "message";
}

// No adapter may weaken the permission posture on its own.
export function assertNoFullAccess(mode, agent) {
  if (typeof mode === "string" &&
      /full-access|yolo|bypass|dangerously/iu.test(mode)) {
    throw new AgentError("IDEA2GO-SECURITY-001",
      `${agent}: full-access modes are forbidden by the Idea2Go security model.`);
  }
}

// Validates a plain section of .agents/config.json: every key must be
// declared with its type; unknown keys are rejected.
export function validateConfigSection(config, allowed, agent) {
  for (const [key, type] of Object.entries(allowed)) {
    const value = config?.[key];
    if (value === undefined) continue;
    const ok = type === "string" ? typeof value === "string" && value.length > 0
      : type === "integer" ? Number.isSafeInteger(value) && value > 0
      : typeof value === type;
    if (!ok) {
      throw new AgentError("IDEA2GO-AGENT-004", `${agent}: config key "${key}" must be ${type === "integer" ? "a positive integer" : `a non-empty ${type}`}.`);
    }
  }
  const allowedKeys = new Set(Object.keys(allowed));
  for (const key of Object.keys(config ?? {})) {
    if (!allowedKeys.has(key)) {
      throw new AgentError("IDEA2GO-AGENT-004", `${agent}: unsupported config key "${key}".`);
    }
  }
}
