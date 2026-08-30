import { Idea2GoError } from "./errors.mjs";

function numericPart(id) {
  return Number.parseInt(id.slice(id.lastIndexOf("-") + 1), 10);
}

function sortIds(ids) {
  return [...ids].sort((left, right) => numericPart(left) - numericPart(right));
}

function sameIds(left, right) {
  const sortedLeft = sortIds(left);
  const sortedRight = sortIds(right);
  return sortedLeft.length === sortedRight.length &&
    sortedLeft.every((id, index) => id === sortedRight[index]);
}

export function assertRegistryIntegrity(stageStatus, workflowStage) {
  const { registry, state } = stageStatus;
  const prefixPattern = new RegExp(`^${workflowStage.entityPrefix}-[0-9]{3,}$`, "u");
  const active = new Set(registry.activeIds);
  const retired = new Set(registry.retiredIds);
  const issued = [...active, ...retired];

  for (const id of issued) {
    if (!prefixPattern.test(id)) {
      throw new Idea2GoError(
        "IDEA2GO-STATE-003",
        `${workflowStage.id} registry contains an invalid identifier: ${id}`
      );
    }
  }

  if (issued.some(id => active.has(id) && retired.has(id))) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-003",
      `${workflowStage.id} registry has active and retired identifier overlap.`
    );
  }

  const numbers = issued.map(numericPart).sort((left, right) => left - right);
  const expected = Array.from({ length: registry.maxIssued }, (_, index) => index + 1);

  if (
    numbers.length !== expected.length ||
    numbers.some((number, index) => number !== expected[index])
  ) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-003",
      `${workflowStage.id} registry does not account for every issued identifier.`
    );
  }

  if (state === "approved" && registry.approvalDigest === null) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-003",
      `${workflowStage.id} must have an approval digest in approved state.`
    );
  }

  if (
    state === "locked" &&
    (registry.maxIssued !== 0 || issued.length !== 0 || registry.approvalDigest !== null)
  ) {
    throw new Idea2GoError("IDEA2GO-STATE-003", `${workflowStage.id} is locked but has registry data.`);
  }
}

export function recordApprovalIdentifiers({
  previousStatus,
  nextStatus,
  workflowStage,
  entityIds,
  digest
}) {
  const previous = previousStatus.stages[workflowStage.id].registry;
  const retired = new Set(previous.retiredIds);
  const active = new Set(previous.activeIds);

  for (const id of entityIds) {
    if (retired.has(id)) {
      throw new Idea2GoError(
        "IDEA2GO-TRACE-006",
        `${id} was retired and may never be reused.`
      );
    }
  }

  const newIds = entityIds.filter(id => !active.has(id));
  const newNumbers = newIds.map(numericPart).sort((left, right) => left - right);
  const expectedNumbers = Array.from(
    { length: newIds.length },
    (_, index) => previous.maxIssued + index + 1
  );

  if (newNumbers.some((number, index) => number !== expectedNumbers[index])) {
    throw new Idea2GoError(
      "IDEA2GO-TRACE-007",
      `New ${workflowStage.entityPrefix} identifiers must start at ${String(previous.maxIssued + 1).padStart(3, "0")} without gaps.`
    );
  }

  for (const id of previous.activeIds) {
    if (!entityIds.includes(id)) {
      retired.add(id);
    }
  }

  nextStatus.stages[workflowStage.id].registry = {
    maxIssued: previous.maxIssued + newIds.length,
    activeIds: sortIds(entityIds),
    retiredIds: sortIds(retired),
    approvalDigest: digest
  };
}

export function assertApprovedArtifactUnchanged({
  status,
  workflowStage,
  entityIds,
  digest
}) {
  const registry = status.stages[workflowStage.id].registry;

  if (!sameIds(registry.activeIds, entityIds) || registry.approvalDigest !== digest) {
    throw new Idea2GoError(
      "IDEA2GO-TRACE-008",
      `${workflowStage.artifact} changed after approval.`
    );
  }
}
