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
