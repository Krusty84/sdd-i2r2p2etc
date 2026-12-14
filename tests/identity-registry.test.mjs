/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { test } from "bun:test";

import {
  assertApprovedArtifactUnchanged,
  assertRegistryIntegrity,
  recordApprovalIdentifiers
} from "../common/plugin/runtime/identity-registry.mjs";

const workflowStage = {
  id: "idea",
  artifact: "docs/IDEA.md",
  entityPrefix: "EXP"
};

function status(registry = {}) {
  return {
    stages: {
      idea: {
        state: "draft",
        registry: {
          maxIssued: 0,
          activeIds: [],
          retiredIds: [],
          approvalDigest: null,
          ...registry
        }
      }
    }
  };
}

test("records sequential IDs and retires removed IDs", () => {
  const initial = status();
  const firstApproval = structuredClone(initial);
  recordApprovalIdentifiers({
    previousStatus: initial,
    nextStatus: firstApproval,
    workflowStage,
    entityIds: ["EXP-001", "EXP-002"],
    digest: "a".repeat(64)
  });

  const secondApproval = structuredClone(firstApproval);
  recordApprovalIdentifiers({
    previousStatus: firstApproval,
    nextStatus: secondApproval,
    workflowStage,
    entityIds: ["EXP-002", "EXP-003"],
    digest: "b".repeat(64)
  });

  assert.deepEqual(secondApproval.stages.idea.registry, {
    maxIssued: 3,
    activeIds: ["EXP-002", "EXP-003"],
    retiredIds: ["EXP-001"],
    approvalDigest: "b".repeat(64)
  });
});

test("rejects reuse of retired IDs", () => {
  const retired = status({
    maxIssued: 2,
    activeIds: ["EXP-002"],
    retiredIds: ["EXP-001"],
    approvalDigest: "a".repeat(64)
  });
  assert.throws(
    () => recordApprovalIdentifiers({
      previousStatus: retired,
      nextStatus: structuredClone(retired),
      workflowStage,
      entityIds: ["EXP-001", "EXP-002"],
      digest: "b".repeat(64)
    }),
    error => error.code === "IDEA2GO-TRACE-006"
  );
});

for (const prefix of ["EXP", "REQ", "TASK"]) {
  const stage = { ...workflowStage, entityPrefix: prefix };
  const ids = numbers => numbers.map(number => `${prefix}-${String(number).padStart(3, "0")}`);

  for (const numbers of [[2], [1, 3], [1000, 999]]) {
    test(`${prefix}: first approval accepts sparse IDs ${numbers}`, () => {
      const initial = status();
      const next = structuredClone(initial);
      recordApprovalIdentifiers({
        previousStatus: initial, nextStatus: next, workflowStage: stage,
        entityIds: ids(numbers), digest: "a".repeat(64)
      });
      assert.deepEqual(next.stages.idea.registry, {
        maxIssued: Math.max(...numbers),
        activeIds: ids([...numbers].sort((left, right) => left - right)),
        retiredIds: [], approvalDigest: "a".repeat(64)
      });
      assertRegistryIntegrity({ ...next.stages.idea, state: "approved" }, stage);
    });
  }

  test(`${prefix}: preserves retirement history and advances maxIssued by numeric value`, () => {
    const previous = status({
      maxIssued: 8, activeIds: ids([2, 8]), retiredIds: ids([1, 5]),
      approvalDigest: "a".repeat(64)
    });
    const next = structuredClone(previous);
    recordApprovalIdentifiers({
      previousStatus: previous, nextStatus: next, workflowStage: stage,
      entityIds: ids([12, 2, 10]), digest: "b".repeat(64)
    });
    assert.deepEqual(next.stages.idea.registry, {
      maxIssued: 12, activeIds: ids([2, 10, 12]), retiredIds: ids([1, 5, 8]),
      approvalDigest: "b".repeat(64)
    });
    const removedHighest = structuredClone(next);
    recordApprovalIdentifiers({
      previousStatus: next, nextStatus: removedHighest, workflowStage: stage,
      entityIds: ids([2]), digest: "c".repeat(64)
    });
    assert.deepEqual(removedHighest.stages.idea.registry, {
      maxIssued: 12, activeIds: ids([2]), retiredIds: ids([1, 5, 8, 10, 12]),
      approvalDigest: "c".repeat(64)
    });
    assertRegistryIntegrity({ ...removedHighest.stages.idea, state: "approved" }, stage);
    assert.deepEqual(previous.stages.idea.registry.activeIds, ids([2, 8]));
  });

  for (const [number, code] of [[1, "006"], [3, "007"], [8, "007"]]) {
    test(`${prefix}: refuses retired IDs and unregistered IDs at or below maxIssued (${number})`, () => {
      const previous = status({ maxIssued: 8, activeIds: ids([2]), retiredIds: ids([1]) });
      const next = structuredClone(previous);
      assert.throws(() => recordApprovalIdentifiers({
        previousStatus: previous, nextStatus: next, workflowStage: stage,
        entityIds: ids([2, number]), digest: "a".repeat(64)
      }), error => error.code === `IDEA2GO-TRACE-${code}`);
      assert.deepEqual(next, previous);
    });
  }

  test(`${prefix}: reads contiguous v1 and sparse registries without requiring every number`, () => {
    for (const registry of [
      { maxIssued: 3, activeIds: ids([2, 3]), retiredIds: ids([1]) },
      { maxIssued: 8, activeIds: ids([2]), retiredIds: ids([5]) },
      { maxIssued: 8, activeIds: [], retiredIds: [] }
    ]) {
      assertRegistryIntegrity(status(registry).stages.idea, stage);
    }
  });

  test(`${prefix}: locked retains ID history but cannot retain an approval digest`, () => {
    const locked = {
      ...status({ maxIssued: 8, activeIds: ids([2]), retiredIds: ids([1, 5]) }).stages.idea,
      state: "locked"
    };
    assert.doesNotThrow(() => assertRegistryIntegrity(locked, stage));
    for (const invalid of [
      { approvalDigest: "a".repeat(64) }, { maxIssued: 1 },
      { activeIds: ids([1, 2]) }, { retiredIds: ids([1, 1]) },
      { activeIds: [`${prefix}-002`, `${prefix}-0002`] }
    ]) {
      assert.throws(() => assertRegistryIntegrity({
        ...locked, registry: { ...locked.registry, ...invalid }
      }, stage), error => error.code === "IDEA2GO-STATE-003");
    }
  });

  for (const [name, registry] of [
    ["zero", { maxIssued: 1, activeIds: ids([0]) }],
    ["unsafe number", { maxIssued: 9007199254740992, activeIds: ids([9007199254740992]) }],
    ["malformed ID", { maxIssued: 1, activeIds: [`${prefix}-01`] }],
    ["wrong prefix", { maxIssued: 1, activeIds: ["OTHER-001"] }],
    ["duplicate active IDs", { maxIssued: 1, activeIds: ids([1, 1]) }],
    ["duplicate retired IDs", { maxIssued: 1, retiredIds: ids([1, 1]) }],
    ["numeric duplicates", { maxIssued: 1, activeIds: [`${prefix}-001`, `${prefix}-0001`] }],
    ["numeric duplicates across active/retired", { maxIssued: 1, activeIds: ids([1]), retiredIds: [`${prefix}-0001`] }],
    ["overlap", { maxIssued: 1, activeIds: ids([1]), retiredIds: ids([1]) }],
    ["active above maxIssued", { maxIssued: 1, activeIds: ids([2]) }],
    ["retired above maxIssued", { maxIssued: 1, retiredIds: ids([2]) }]
  ]) {
    test(`${prefix}: registry integrity rejects ${name}`, () => {
      assert.throws(() => assertRegistryIntegrity(status(registry).stages.idea, stage),
        error => error.code === "IDEA2GO-STATE-003");
    });
  }
  test(`${prefix}: detects artifact or active-ID changes after sparse approval`, () => {
    const approved = status({
      maxIssued: 3,
      activeIds: [`${prefix}-001`, `${prefix}-003`],
      approvalDigest: "a".repeat(64)
    });

    assert.doesNotThrow(() => assertApprovedArtifactUnchanged({
      status: approved,
      workflowStage: stage,
      entityIds: [`${prefix}-003`, `${prefix}-001`],
      digest: "a".repeat(64)
    }));

    for (const [entityIds, digest] of [
      [[`${prefix}-001`, `${prefix}-003`], "b".repeat(64)],
      [[`${prefix}-001`], "a".repeat(64)],
      [[`${prefix}-001`, `${prefix}-002`], "a".repeat(64)]
    ]) {
      assert.throws(() => assertApprovedArtifactUnchanged({
        status: approved,
        workflowStage: stage,
        entityIds,
        digest
      }), error => error.code === "IDEA2GO-TRACE-008");
    }
  });
}
