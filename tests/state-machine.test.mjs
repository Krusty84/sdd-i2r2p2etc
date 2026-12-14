/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { test } from "bun:test";

import { transition } from "../common/plugin/runtime/state-machine.mjs";

const workflow = {
  stages: [
    { id: "idea", nextStage: "requirements" },
    { id: "requirements", nextStage: "tasks" },
    { id: "tasks", nextStage: null }
  ]
};

function status(state) {
  return {
    revision: 0,
    currentStage: "idea",
    stages: {
      idea: { state },
      requirements: { state: "locked" },
      tasks: { state: "locked" }
    }
  };
}

test("allows draft to reject while remaining editable", () => {
  const next = transition({ status: status("draft"), workflow, stageId: "idea", action: "reject" });
  assert.equal(next.stages.idea.state, "draft");
  assert.equal(next.revision, 1);
});

test("allows draft to approve and unlocks only the next stage", () => {
  const next = transition({ status: status("draft"), workflow, stageId: "idea", action: "approve" });
  assert.equal(next.stages.idea.state, "approved");
  assert.equal(next.stages.requirements.state, "draft");
  assert.equal(next.stages.tasks.state, "locked");
  assert.equal(next.currentStage, "requirements");
});

test("denies all unspecified transitions", () => {
  for (const [stateName, action] of [
    ["approved", "approve"],
    ["approved", "reject"],
    ["locked", "approve"]
  ]) {
    assert.throws(
      () => transition({ status: status(stateName), workflow, stageId: "idea", action }),
      error => error.code === "IDEA2GO-STATE-001"
    );
  }
});
