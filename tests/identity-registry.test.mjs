import assert from "node:assert/strict";
import { test } from "bun:test";

import {
  assertApprovedArtifactUnchanged,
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

test("rejects gaps and reuse of retired IDs", () => {
  const initial = status();
  assert.throws(
    () => recordApprovalIdentifiers({
      previousStatus: initial,
      nextStatus: structuredClone(initial),
      workflowStage,
      entityIds: ["EXP-002"],
      digest: "a".repeat(64)
    }),
    error => error.code === "IDEA2GO-TRACE-007"
  );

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

test("detects any artifact or active-ID change after approval", () => {
  const approved = status({
    maxIssued: 1,
    activeIds: ["EXP-001"],
    approvalDigest: "a".repeat(64)
  });

  assert.doesNotThrow(() => assertApprovedArtifactUnchanged({
    status: approved,
    workflowStage,
    entityIds: ["EXP-001"],
    digest: "a".repeat(64)
  }));

  assert.throws(
    () => assertApprovedArtifactUnchanged({
      status: approved,
      workflowStage,
      entityIds: ["EXP-001"],
      digest: "b".repeat(64)
    }),
    error => error.code === "IDEA2GO-TRACE-008"
  );
});
