/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { realpath } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { Idea2GoError } from "./errors.mjs";
import { findProjectRoot, resolveProjectPath } from "./project-root.mjs";
import { assertProjectValid, readProject } from "./validator.mjs";
import { withProjectLock } from "./transaction.mjs";

function allow() {
  return {};
}

function deny(reason) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason
    }
  };
}

function extractPatchTargets(command) {
  const targets = [];
  const pattern = /^\*\*\* (Add|Update|Delete) File: (.+)$/gm;

  for (const match of command.matchAll(pattern)) {
    targets.push({ operation: match[1], path: match[2].trim() });
  }

  for (const match of command.matchAll(/^\*\*\* Move to: (.+)$/gm)) {
    targets.push({ operation: "Move", path: match[1].trim() });
  }

  return targets;
}

function shellSegments(command) {
  if (/\n|\r|`|\$\(|<\(|>\(|[<>]/u.test(command)) {
    return null;
  }

  return command
    .split(/\s*(?:&&|\|\||[;|])\s*/u)
    .map(segment => segment.trim())
    .filter(Boolean);
}

function isReadOnlySed(segment) {
  // Accept only complete literal words, without concatenated or unmatched quotes.
  const words = segment.match(/(?:'[^']*'|"[^"]*"|[^\s'"]+)(?:[ \t]+|$)/gu) ?? [];
  if (words.join("") !== segment) {
    return false;
  }

  const args = words.slice(1).map(word => {
    const value = word.trim();
    return /^["']/u.test(value) ? value.slice(1, -1) : value;
  });
  const script = args[1]?.match(/^([0-9]+)(?:,([0-9]+))?p$/u);
  if (
    args[0] !== "-n" || !script || BigInt(script[1]) === 0n ||
    (script[2] !== undefined && BigInt(script[2]) < BigInt(script[1]))
  ) {
    return false;
  }

  // Literal paths cannot expand into options or additional shell words.
  const literalPath = /^(?!-)[\p{L}\p{N}_./ ,:@%+=-]+$/u;
  return literalPath.test(words[0].trim()) && args.length >= 3 &&
    args.slice(2).every(arg => literalPath.test(arg));
}

function isReadOnlySegment(segment) {
  const tokens = segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  if (
    tokens.length === 0 ||
    tokens[0].includes("=") ||
    tokens.some(token => /[&(){}\\]/u.test(token))
  ) {
    return false;
  }

  const command = path.basename(tokens[0]);
  const args = tokens.slice(1);
  const alwaysReadOnly = new Set([
    "basename",
    "cat",
    "cut",
    "diff",
    "dirname",
    "file",
    "grep",
    "head",
    "jq",
    "ls",
    "pwd",
    "realpath",
    "stat",
    "tail",
    "tr",
    "uniq",
    "wc"
  ]);

  if (alwaysReadOnly.has(command)) {
    return true;
  }

  if (command === "sed") {
    return isReadOnlySed(segment);
  }

  if (command === "find") {
    return !args.some(arg => ["-delete", "-exec", "-execdir", "-fprint", "-ok"].includes(arg));
  }

  if (command === "rg") {
    return !args.some(arg => arg === "--pre" || arg.startsWith("--pre="));
  }

  if (command === "git") {
    return ["diff", "grep", "log", "ls-files", "rev-parse", "show", "status"].includes(args[0]);
  }

  return command === "bun" && ["--version", "-v"].includes(args[0]);
}

function isReadOnlyShell(command) {
  const segments = shellSegments(command);
  return segments !== null && segments.length > 0 && segments.every(isReadOnlySegment);
}

async function isStandaloneValidator(cwd, projectRoot) {
  try {
    const validator = await resolveProjectPath(
      projectRoot,
      "Idea2Go-Validator",
      { mustExist: true }
    );
    const resolvedCwd = await realpath(cwd);
    return path.resolve(resolvedCwd, "Idea2Go-Validator") === validator;
  } catch {
    return false;
  }
}

async function currentWritePolicy(cwd) {
  const projectRoot = await findProjectRoot(cwd);
  const project = await withProjectLock(projectRoot, () => readProject(projectRoot), true);
  assertProjectValid(project);
  const { status, workflow } = project;
  const stage = workflow.stages.find(item => item.id === status.currentStage);

  return { projectRoot, status, stage };
}

async function evaluatePatch(payload, policy) {
  const command = payload.tool_input?.command;
  if (typeof command !== "string") {
    return deny("Idea2Go security policy: apply_patch input is missing its command string.");
  }

  const targets = extractPatchTargets(command);
  if (targets.length === 0) {
    return deny("Idea2Go security policy: no patch target could be determined.");
  }

  if (policy.status.stages[policy.stage.id].state !== "draft") {
    return deny(`Idea2Go security policy: ${policy.stage.id} is not editable outside draft state.`);
  }

  let cwd;
  let allowed;
  try {
    cwd = await realpath(payload.cwd);
    allowed = await resolveProjectPath(policy.projectRoot, policy.stage.artifact);
  } catch (error) {
    return deny(`Idea2Go security policy: ${error.message}`);
  }

  for (const target of targets) {
    if (["Delete", "Move"].includes(target.operation)) {
      return deny("Idea2Go security policy: Idea2Go artifacts may not be deleted or moved.");
    }

    let resolved;
    try {
      const absoluteTarget = path.resolve(cwd, target.path);
      resolved = await resolveProjectPath(policy.projectRoot, absoluteTarget);
    } catch (error) {
      return deny(`Idea2Go security policy: ${error.message}`);
    }

    if (resolved !== allowed) {
      return deny(
        `Idea2Go security policy: only ${policy.stage.artifact} may be edited during ${policy.stage.id}.`
      );
    }
  }

  return allow();
}

export async function evaluateToolUse(payload) {
  let policy;
  try {
    if (payload.tool_name === "Bash" && typeof payload.tool_input?.command === "string" &&
        payload.tool_input.command.trim() === "./Idea2Go-Validator" &&
        await isStandaloneValidator(payload.cwd, await findProjectRoot(payload.cwd))) {
      return allow();
    }
    policy = await currentWritePolicy(payload.cwd);
  } catch (error) {
    if (error instanceof Idea2GoError && error.code === "IDEA2GO-INTERNAL-002") {
      return allow();
    }
    return deny(`Idea2Go security policy failed closed: ${error.message}`);
  }

  if (payload.tool_name === "Bash") {
    const command = payload.tool_input?.command;
    if (typeof command !== "string" || !isReadOnlyShell(command)) {
      return deny(
        "Idea2Go security policy: filesystem-changing Bash commands are disabled during Idea2Go authoring; use apply_patch for the active artifact."
      );
    }
    return allow();
  }

  if (["apply_patch", "Edit", "Write"].includes(payload.tool_name)) {
    return evaluatePatch(payload, policy);
  }

  return allow();
}

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
  }
  return input;
}

async function main() {
  try {
    const payload = JSON.parse(await readStdin());
    process.stdout.write(JSON.stringify(await evaluateToolUse(payload)));
  } catch (error) {
    process.stdout.write(
      JSON.stringify(deny(`Idea2Go security policy failed closed: ${error.message}`))
    );
  }
}

if (import.meta.main) {
  await main();
}
