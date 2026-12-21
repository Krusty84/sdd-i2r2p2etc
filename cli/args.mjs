/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Command-line parsing for the idea2go CLI. Decisions entered here are the
// only way a workflow transition can start; the old `$idea2go-*` chat text
// commands no longer exist.

export const STAGE_IDS = Object.freeze(["idea", "requirements", "tasks"]);
const STAGE_COMMANDS = Object.freeze(["start", "approve", "reject"]);
const AGENT_ID_PATTERN = /^[a-z][a-z0-9-]*$/u;
const JSON_FLAGS = { "--json": { key: "json", parse: boolean, optionalBoolean: true } };

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.code = "IDEA2GO-CLI-001";
  }
}

function boolean(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new UsageError(`Expected true or false, received: ${value}`);
}

function timeoutSeconds(value) {
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 86400) {
    throw new UsageError(`--timeout must be a positive number of seconds (up to 86400): ${value}`);
  }
  return seconds * 1000;
}

// Parses flags of the form --name value; every flag must be expected for the
// command and appear at most once.
function parseFlags(args, allowed) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    const spec = allowed[flag];
    if (!spec || options[spec.key] !== undefined) {
      throw new UsageError(`Unexpected or repeated option: ${flag}`);
    }
    const value = args[index + 1];
    if (spec.optionalBoolean && (value === undefined || value.startsWith("--"))) {
      options[spec.key] = true;
      continue;
    }
    if (value === undefined) {
      throw new UsageError(`Missing value for ${flag}`);
    }
    options[spec.key] = spec.parse ? spec.parse(value) : value;
    index += 1;
  }
  return options;
}

export function parseArguments(argv) {
  if (argv.length === 0) {
    throw new UsageError("Usage: idea2go [<stage>] <command> [options]. Commands: init, start, status, validate, export, approve, reject, agents, doctor.");
  }
  const [command, ...rest] = argv;

  // `idea2go <stage> <command>` binds the command to the named stage. The
  // stage is already named, so approve and reject take no second one.
  if (STAGE_IDS.includes(command)) {
    const [name, ...options] = rest;
    if (!STAGE_COMMANDS.includes(name) || (name !== "start" && options.length)) {
      throw new UsageError(`Usage: idea2go ${command} start|approve|reject`);
    }
    return { ...parseCommand(name, options), stageId: command };
  }

  return parseCommand(command, rest);
}

function parseCommand(command, rest) {
  switch (command) {
    case "help":
    case "--help":
    case "-h":
      if (rest.length) throw new UsageError("help takes no options.");
      return { command: "help" };

    case "init":
      return {
        command: "init",
        ...parseFlags(rest, {
          "--locale": { key: "locale" },
          "--agent": { key: "agent" },
          "--web-search": { key: "webSearch", parse: boolean },
          "--model": { key: "model" },
          "--reasoning-effort": { key: "reasoningEffort" },
          "--timeout": { key: "timeoutMs", parse: timeoutSeconds }
        })
      };

    case "start":
      return {
        command: "start",
        ...parseFlags(rest, {
          "--agent": { key: "agent" },
          "--message": { key: "message" },
          "--timeout": { key: "timeoutMs", parse: timeoutSeconds }
        })
      };

    case "export":
      if (rest.length !== 1 || !rest[0].trim() || rest[0].startsWith("-")) {
        throw new UsageError("Usage: idea2go export <directory>");
      }
      return { command, directory: rest[0] };

    case "status":
    case "validate":
    case "approve": {
      if (rest.length > 0) {
        throw new UsageError(`${command} takes no arguments.`);
      }
      return { command };
    }

    case "reject": {
      if (rest.length === 0) return { command, action: "reject" };
      if (rest.length === 1 && !rest[0].startsWith("--")) {
        if (!STAGE_IDS.includes(rest[0])) {
          throw new UsageError(`Unknown stage: ${rest[0]}. Reopen one of: ${STAGE_IDS.join(", ")}.`);
        }
        return { command, action: "reopen", stageId: rest[0] };
      }
      throw new UsageError("Usage: idea2go reject [idea|requirements|tasks]");
    }

    case "agents": {
      const [subcommand, ...subrest] = rest;
      if (subcommand === "list" || subcommand === "detect") {
        const options = parseFlags(subrest, JSON_FLAGS);
        if (options.json && Object.keys(options).some(key => key !== "json")) {
          throw new UsageError(`agents ${subcommand} --json takes no other options.`);
        }
        return { command: "agents", subcommand, ...options };
      }
      if (subcommand === "use") {
        if (subrest.length !== 1) throw new UsageError("Usage: idea2go agents use <agent-id>");
        if (!AGENT_ID_PATTERN.test(subrest[0])) {
          throw new UsageError(`Invalid agent id: ${subrest[0]}`);
        }
        return { command: "agents", subcommand, agentId: subrest[0] };
      }
      throw new UsageError("Usage: idea2go agents list|detect|use <agent-id>");
    }

    case "doctor":
      return {
        command: "doctor",
        ...parseFlags(rest, JSON_FLAGS)
      };

    default:
      throw new UsageError(`Unknown command: ${command}. Commands: init, start, status, validate, export, approve, reject, agents, doctor.`);
  }
}
