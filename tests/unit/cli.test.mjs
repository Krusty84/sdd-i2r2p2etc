/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { test } from "bun:test";

import { parseArguments, UsageError } from "../../cli/args.mjs";

const STAGES = ["idea", "requirements", "tasks"];
const usage = error => error instanceof UsageError;
const DECISION = { start: { command: "start" }, approve: { command: "approve" }, reject: { command: "reject", action: "reject" } };

for (const stageId of STAGES) {
  for (const command of ["start", "approve", "reject"]) {
    test(`parses ${stageId} ${command}`, () => {
      assert.deepEqual(parseArguments([stageId, command]), { ...DECISION[command], stageId });
    });
  }
}

test("a named start passes the start options unchanged", () => {
  const options = ["--agent", "mock", "--message", "describe the idea", "--timeout", "30"];
  assert.deepEqual(parseArguments(["start", ...options]), {
    command: "start", agent: "mock", message: "describe the idea", timeoutMs: 30000
  });
  assert.deepEqual(parseArguments(["idea", "start", ...options]), {
    command: "start", agent: "mock", message: "describe the idea", timeoutMs: 30000, stageId: "idea"
  });
  assert.throws(() => parseArguments(["idea", "start", "--locale", "en"]), usage);
  assert.throws(() => parseArguments(["idea", "start", "--message"]), usage);
});

test("an unknown stage identifier is rejected", () => {
  for (const stageId of ["architecture", "IDEA", "ideas", "idea2go"]) {
    assert.throws(() => parseArguments([stageId, "start"]), error => usage(error) && /Unknown command/u.test(error.message));
    assert.throws(() => parseArguments(["reject", stageId]), error => usage(error) && /Unknown stage/u.test(error.message));
  }
});

test("an unknown command after a stage is rejected", () => {
  for (const argv of [
    ["idea"], ["idea", "status"], ["idea", "init"], ["idea", "agents", "list"], ["idea", "help"],
    ["tasks", "approve", "idea"], ["requirements", "reject", "idea"], ["idea", "reject", "--message", "x"]
  ]) {
    assert.throws(() => parseArguments(argv), error => usage(error) && /Usage: idea2go \w+ start\|approve\|reject/u.test(error.message));
  }
});

test("the commands without a stage keep their arguments", () => {
  assert.deepEqual(parseArguments(["start", "--message", "hi"]), { command: "start", message: "hi" });
  assert.deepEqual(parseArguments(["approve"]), { command: "approve" });
  assert.deepEqual(parseArguments(["reject"]), { command: "reject", action: "reject" });
  for (const stageId of STAGES) {
    assert.deepEqual(parseArguments(["reject", stageId]), { command: "reject", action: "reopen", stageId });
  }
  assert.deepEqual(parseArguments(["status"]), { command: "status" });
  assert.deepEqual(parseArguments(["validate"]), { command: "validate" });
  assert.deepEqual(parseArguments(["help"]), { command: "help" });
  assert.deepEqual(parseArguments(["init", "--locale", "ru", "--agent", "mock", "--web-search", "false"]),
    { command: "init", locale: "ru", agent: "mock", webSearch: false });
  assert.deepEqual(parseArguments(["agents", "use", "mock"]), { command: "agents", subcommand: "use", agentId: "mock" });
  assert.deepEqual(parseArguments(["doctor", "--json", "true"]), { command: "doctor", json: true });
});

for (const command of ["approve", "status", "validate"]) {
  test(`${command} rejects extra arguments`, () => {
    for (const args of [["requirements"], ["anything"], ["--agent", "codex"]]) {
      assert.throws(() => parseArguments([command, ...args]), error =>
        usage(error) && error.code === "IDEA2GO-CLI-001" && error.message === `${command} takes no arguments.`);
    }
  });
}

test("the commands without a stage keep their rejections", () => {
  assert.throws(() => parseArguments([]), error => usage(error) && /Usage: idea2go \[<stage>\] <command>/u.test(error.message));
  assert.throws(() => parseArguments(["bogus"]), error => usage(error) && /Unknown command: bogus/u.test(error.message));
  assert.throws(() => parseArguments(["reject", "idea", "tasks"]), usage);
  assert.throws(() => parseArguments(["reject", "--message", "x"]), usage);
});
