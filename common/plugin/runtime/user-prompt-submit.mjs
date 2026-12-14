/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import process from "node:process";

import {
  isControlCommandCandidate,
  parseControlCommand
} from "./command-parser.mjs";
import { executeControlCommand } from "./controller.mjs";
import { formatError, formatMessage, Idea2GoError } from "./errors.mjs";
import { findProjectRoot } from "./project-root.mjs";
import { loadRuntimeMessages, loadWorkflow } from "./status-store.mjs";

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
  }
  return input;
}

export async function handleUserPromptSubmit(payload) {
  const prompt = payload.prompt ?? "";
  const candidate = isControlCommandCandidate(prompt);

  if (!candidate) {
    return { continue: true };
  }

  let command;
  try {
    await loadWorkflow();
    command = parseControlCommand(prompt);
  } catch (error) {
    return { decision: "block", reason: formatError(error) };
  }

  if (!command) {
    let message = "Malformed Idea2Go command. Use: $idea2go-approve, $idea2go-reject, or $idea2go-reject idea|requirements|tasks (one stage, lowercase, entire message).";
    try {
      const projectRoot = await findProjectRoot(payload.cwd);
      const messages = await loadRuntimeMessages(projectRoot);
      message = formatMessage(messages, "commandMalformed");
    } catch {
      // The deterministic English fallback is used outside an installed Idea2Go project.
    }

    return {
      decision: "block",
      reason: formatError(
        new Idea2GoError(
          "IDEA2GO-STATE-005",
          message
        )
      )
    };
  }

  try {
    const result = await executeControlCommand({
      cwd: payload.cwd,
      command,
      permissionMode: payload.permission_mode
    });

    return {
      decision: "block",
      reason: result.message
    };
  } catch (error) {
    return {
      decision: "block",
      reason: formatError(error)
    };
  }
}

async function main() {
  try {
    const payload = JSON.parse(await readStdin());
    process.stdout.write(JSON.stringify(await handleUserPromptSubmit(payload)));
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        decision: "block",
        reason: formatError(error)
      })
    );
  }
}

if (import.meta.main) {
  await main();
}
