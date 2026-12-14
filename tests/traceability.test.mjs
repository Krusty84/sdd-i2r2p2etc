/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { test } from "bun:test";

import {
  buildTraceabilityGraph,
  buildTraceabilityLinks,
  validateTraceability
} from "../common/plugin/runtime/traceability.mjs";

const idea = {
  expectations: [
    { id: "EXP-001" },
    { id: "EXP-002" }
  ]
};

const requirements = {
  requirements: [
    { id: "REQ-001", expectations: ["EXP-001"] },
    { id: "REQ-002", expectations: ["EXP-001", "EXP-002"] }
  ]
};

const tasks = {
  tasks: [
    {
      id: "TASK-001",
      requirements: ["REQ-001"]
    },
    {
      id: "TASK-002",
      requirements: ["REQ-002"]
    }
  ]
};

test("accepts a complete transitive traceability graph", () => {
  assert.doesNotThrow(() => validateTraceability({ idea, requirements }));
  assert.doesNotThrow(() => validateTraceability({ idea, requirements, tasks }));
  assert.deepEqual(buildTraceabilityGraph({ idea, requirements, tasks }), [
    {
      expectation: "EXP-001",
      requirements: [
        { requirement: "REQ-001", tasks: ["TASK-001"] },
        { requirement: "REQ-002", tasks: ["TASK-002"] }
      ]
    },
    {
      expectation: "EXP-002",
      requirements: [
        { requirement: "REQ-002", tasks: ["TASK-002"] }
      ]
    }
  ]);
  assert.deepEqual(buildTraceabilityLinks({ requirements, tasks }), [
    { source: "EXP-001", target: "REQ-001" },
    { source: "EXP-001", target: "REQ-002" },
    { source: "EXP-002", target: "REQ-002" },
    { source: "REQ-001", target: "TASK-001" },
    { source: "REQ-002", target: "TASK-002" }
  ]);
});

test("validates IDEA before a requirements document exists", () => {
  assert.doesNotThrow(() => validateTraceability({ idea, requirements: null }));
  assert.throws(
    () => validateTraceability({
      idea: { expectations: [idea.expectations[0], idea.expectations[0]] },
      requirements: null
    }),
    { code: "IDEA2GO-TRACE-001" }
  );
});

test("rejects an existing empty requirements document with sorted uncovered IDs", () => {
  assert.throws(
    () => validateTraceability({
      idea: { expectations: [...idea.expectations].reverse() },
      requirements: { requirements: [] }
    }),
    {
      code: "IDEA2GO-TRACE-011",
      message: "Expectations without a covering requirement: EXP-001, EXP-002."
    }
  );
});

test("rejects uncovered expectations with and without tasks", () => {
  for (const partialTasks of [null, { tasks: [tasks.tasks[0]] }]) {
    assert.throws(
      () => validateTraceability({
        idea,
        requirements: { requirements: [requirements.requirements[0]] },
        tasks: partialTasks
      }),
      {
        code: "IDEA2GO-TRACE-011",
        message: "Expectations without a covering requirement: EXP-002."
      }
    );
  }
});

test("builds partial links before tasks exist", () => {
  assert.deepEqual(buildTraceabilityLinks({ requirements }), [
    { source: "EXP-001", target: "REQ-001" },
    { source: "EXP-001", target: "REQ-002" },
    { source: "EXP-002", target: "REQ-002" }
  ]);
  assert.deepEqual(buildTraceabilityLinks({}), []);
});

test("rejects duplicate expectation, requirement, and task IDs", () => {
  for (const input of [
    {
      idea: { expectations: [{ id: "EXP-001" }, { id: "EXP-001" }] },
      requirements: { requirements: [] }
    },
    {
      idea,
      requirements: {
        requirements: [
          { id: "REQ-001", expectations: ["EXP-001"] },
          { id: "REQ-001", expectations: ["EXP-002"] }
        ]
      }
    },
    {
      idea,
      requirements,
      tasks: {
        tasks: [
          tasks.tasks[0],
          { ...tasks.tasks[0] }
        ]
      }
    }
  ]) {
    assert.throws(
      () => validateTraceability(input),
      error => error.code === "IDEA2GO-TRACE-001"
    );
  }
});

test("rejects dangling requirement-to-expectation references", () => {
  assert.throws(
    () => validateTraceability({
      idea,
      requirements: {
        requirements: [{ id: "REQ-001", expectations: ["EXP-999"] }]
      }
    }),
    error => error.code === "IDEA2GO-TRACE-002"
  );
});

test("rejects dangling task-to-requirement references", () => {
  assert.throws(
    () => validateTraceability({
      idea,
      requirements,
      tasks: {
        tasks: [{ id: "TASK-001", requirements: ["REQ-999"], expectations: ["EXP-001"] }]
      }
    }),
    error => error.code === "IDEA2GO-TRACE-003"
  );
});

test("rejects uncovered requirements", () => {
  assert.throws(
    () => validateTraceability({
      idea,
      requirements,
      tasks: { tasks: [tasks.tasks[0]] }
    }),
    error => error.code === "IDEA2GO-TRACE-004" && error.message.includes("REQ-002")
  );
});

test("derives unique transitive expectations in numeric order", () => {
  const result = validateTraceability({
    idea: { expectations: [{ id: "EXP-1000" }, { id: "EXP-999" }] },
    requirements: { requirements: [
      { id: "REQ-001", expectations: ["EXP-1000"] },
      { id: "REQ-002", expectations: ["EXP-1000", "EXP-999"] }
    ] },
    tasks: { tasks: [{ id: "TASK-001", requirements: ["REQ-002", "REQ-001"] }] }
  });
  assert.deepEqual(result.get("TASK-001"), ["EXP-999", "EXP-1000"]);
});
