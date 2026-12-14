/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { test } from "bun:test";

import {
  isControlCommandCandidate,
  parseControlCommand
} from "../common/plugin/runtime/command-parser.mjs";

test("parses the closed command grammar", () => {
  assert.deepEqual(parseControlCommand("$idea2go-approve"), { action: "approve" });
  assert.deepEqual(parseControlCommand("$idea2go-reject"), { action: "reject" });
  assert.deepEqual(
    parseControlCommand("$idea2go-workflow:idea2go-approve"),
    { action: "approve" }
  );
  assert.deepEqual(
    parseControlCommand("$idea2go-workflow:idea2go-reject"),
    { action: "reject" }
  );
});

test("rejects malformed and fuzzy variants", () => {
  for (const value of [
    "please idea2go approve idea",
    "idea2go approve",
    "idea2go approve idea",
    "idea2go approve idea now",
    "IDEA2GO approve idea",
    "$idea2go-approve idea",
    "$idea2go-workflow:idea2go-approve idea",
    "$IDEA2GO-approve",
    "idea2go review idea",
    "idea2go exec anything",
    "idea2go status",
    "idea2go status idea",
    "idea2go --path docs/IDEA.md",
    "sdd status"
  ]) {
    assert.equal(parseControlCommand(value), null, value);
  }

  assert.equal(isControlCommandCandidate("IDEA2GO approve idea"), false);
  assert.equal(isControlCommandCandidate("$IDEA2GO-approve"), true);
  assert.equal(
    isControlCommandCandidate("$idea2go-workflow:idea2go-approve"),
    true
  );
  assert.equal(isControlCommandCandidate("idea2go status"), false);
  assert.equal(isControlCommandCandidate("idea2go approve idea"), false);
  assert.equal(isControlCommandCandidate("please idea2go approve idea"), false);
  assert.equal(isControlCommandCandidate("sdd status"), false);
});

test("decision skills do not require a stage argument", () => {
  assert.deepEqual(parseControlCommand("$idea2go-approve"), { action: "approve" });
  assert.equal(parseControlCommand("$idea2go-approve architecture"), null);
});

for (const namespace of ["", "idea2go-workflow:"]) {
  test(`${namespace || "short"} reject accepts exactly one lowercase stage`, () => {
    const reject = `$${namespace}idea2go-reject`;
    for (const stageId of ["idea", "requirements", "tasks"]) {
      assert.deepEqual(parseControlCommand(`${reject} ${stageId}`), { action: "reopen", stageId });
      assert.deepEqual(parseControlCommand(`${reject}\t${stageId}\n`), { action: "reopen", stageId });
      assert.equal(parseControlCommand(`$${namespace}idea2go-approve ${stageId}`), null);
    }
    assert.deepEqual(parseControlCommand(`${reject}\n`), { action: "reject" });
    for (const value of [
      `${reject} architecture`, `${reject} IDEA`, `${reject} Requirements`,
      `${reject} tasks now`, `${reject} idea tasks`, `${reject} idea\nplease revise`,
      `${reject}\n$idea2go-approve`, `${reject.toUpperCase()} idea`, ` ${reject} idea`,
      `please ${reject} idea`, `${reject} idea.`
    ]) {
      assert.equal(parseControlCommand(value), null, value);
      if (!value.startsWith("please")) assert.equal(isControlCommandCandidate(value), true, value);
    }
  });
}
