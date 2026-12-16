/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";

const ACTIONS = Object.freeze({
  reject: Object.freeze({ from: "draft", to: "draft" }),
  approve: Object.freeze({ from: "draft", to: "approved" }),
  reopen: Object.freeze({ from: "approved", to: "draft" })
});

function allowedAction(state, stageId) {
  if (state === "draft") {
    return "$idea2go-approve or $idea2go-reject";
  }

  if (state === "approved") {
    return `$idea2go-reject ${stageId}`;
  }

  return "none";
}

export function transition({ status, workflow, stageId, action }) {
  const stageStatus = status.stages[stageId];
  const workflowStage = workflow.stages.find(stage => stage.id === stageId);
  const rule = ACTIONS[action];

  if (!stageStatus || !workflowStage) {
    throw new Idea2GoError("IDEA2GO-STATE-001", `Unknown stage: ${stageId}`);
  }

  if (!rule) {
    throw new Idea2GoError("IDEA2GO-STATE-001", `Unknown action: ${action}`);
  }

  if (stageStatus.state !== rule.from) {
    throw new Idea2GoError(
      "IDEA2GO-STATE-001",
      [
        "Transition not allowed:",
        `${stageId}.${stageStatus.state} -> ${action}`,
        "",
        `Allowed action: ${allowedAction(stageStatus.state, stageId)}`
      ].join("\n")
    );
  }

  const next = structuredClone(status);
  next.stages[stageId].state = rule.to;

  if (action === "reopen") {
    const stageIndex = workflow.stages.findIndex(stage => stage.id === stageId);
    for (const stage of workflow.stages.slice(stageIndex)) {
      next.stages[stage.id].state = stage.id === stageId ? "draft" : "locked";
      next.stages[stage.id].registry.approvalDigest = null;
    }
    next.currentStage = stageId;
  }

  if (action === "approve" && workflowStage.nextStage) {
    const nextStageStatus = next.stages[workflowStage.nextStage];

    if (!nextStageStatus || nextStageStatus.state !== "locked") {
      throw new Idea2GoError(
        "IDEA2GO-STATE-002",
        `Next stage ${workflowStage.nextStage} is not locked.`
      );
    }

    nextStageStatus.state = "draft";
    next.currentStage = workflowStage.nextStage;
  }

  next.revision += 1;
  return next;
}

export function getTransitionRule(action) {
  return ACTIONS[action] ?? null;
}
