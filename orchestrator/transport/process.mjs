/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import process from "node:process";

import { AgentError } from "../../adapters/contract.mjs";

// Bounded output keeps a runaway agent from exhausting memory.
const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;
const KILL_GRACE_MS = 5000;
const decoder = new TextDecoder();

function decode(stream, state, onLine) {
  const chunks = [];
  let captured = 0;
  let overflow = false;

  return (async () => {
    const reader = stream.getReader();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (captured + value.length > MAX_CAPTURE_BYTES) {
          overflow = true;
          continue;
        }
        captured += value.length;
        chunks.push(value);
        if (onLine) {
          buffer += decoder.decode(value, { stream: true });
          let newline;
          while ((newline = buffer.indexOf("\n")) !== -1) {
            onLine(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
          }
        }
      }
      if (onLine && buffer) onLine(buffer);
    } finally {
      reader.releaseLock();
    }
    state.overflow ||= overflow;
    return Buffer.concat(chunks).toString("utf8");
  })();
}

/**
 * Spawns an agent CLI with Bun.spawn and returns a handle:
 *
 *   { done: Promise<RunResult>, cancel(reason: string) }
 *
 * RunResult = { code, signal, timedOut, cancelled, stdout, stderr, overflow }.
 * The promise always resolves; timeout, cancellation and overflow are flags
 * the adapter translates into a normalized error or result. `onStdoutLine`
 * receives each stdout line as it arrives (JSONL streaming).
 */
export function spawnProcess({
  executable, args, cwd, env, stdin, timeoutMs = 600000, onStdoutLine, onStderrLine
}) {
  let child;
  try {
    child = Bun.spawn([executable, ...args], {
      cwd,
      env: env ?? process.env,
      stdin: stdin === undefined ? "ignore" : "pipe",
      stdout: "pipe",
      stderr: "pipe"
    });
  } catch (error) {
    throw new AgentError(
      "IDEA2GO-AGENT-003",
      `Cannot run the agent executable ${executable}: ${error.message}`
    );
  }

  const state = { timedOut: false, cancelled: false, overflow: false };
  let killTimer = null;
  let graceTimer = null;

  function kill(signal, reason) {
    state[reason] = true;
    try {
      child.kill(signal);
    } catch {
      // The process may already be gone.
    }
    graceTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process may already be gone.
      }
    }, KILL_GRACE_MS);
    graceTimer.unref?.();
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    killTimer = setTimeout(() => kill("SIGTERM", "timedOut"), timeoutMs);
    killTimer.unref?.();
  }

  if (stdin !== undefined) {
    Promise.resolve().then(() => {
      try {
        child.stdin.write(stdin);
        child.stdin.end();
      } catch {
        // The agent exited before reading all input.
      }
    });
  }

  const read = (stream, onLine) => stream ? decode(stream, state, onLine) : Promise.resolve("");

  const done = Promise.all([
    read(child.stdout, onStdoutLine),
    read(child.stderr, onStderrLine),
    child.exited
  ]).then(async ([stdout, stderr]) => {
    if (killTimer) clearTimeout(killTimer);
    if (graceTimer) clearTimeout(graceTimer);
    await child.exited;
    return {
      code: child.exitCode,
      signal: child.signalCode,
      timedOut: state.timedOut,
      cancelled: state.cancelled,
      overflow: state.overflow,
      stdout,
      stderr
    };
  });

  return {
    done,
    cancel(reason = "cancelled by user") {
      if (!state.cancelled && !state.timedOut) kill("SIGTERM", "cancelled");
      return { reason };
    }
  };
}
