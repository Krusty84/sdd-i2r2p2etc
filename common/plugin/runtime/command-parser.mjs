/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const DECISION_SKILL_RE =
  /^\$(?:idea2go-workflow:)?idea2go-(approve|reject)(?:\s+(idea|requirements|tasks))?\s*$/;
const DECISION_SKILL_CANDIDATE_RE =
  /^\$(?:idea2go-workflow:)?idea2go-(?:approve|reject)(?:\s|$)/i;

export function parseControlCommand(prompt) {
  if (typeof prompt !== "string") {
    return null;
  }

  const decision = prompt.match(DECISION_SKILL_RE);
  if (!decision || (decision[1] === "approve" && decision[2])) {
    return null;
  }

  return decision[2]
    ? { action: "reopen", stageId: decision[2] }
    : { action: decision[1] };
}

export function isControlCommandCandidate(prompt) {
  return typeof prompt === "string" &&
    DECISION_SKILL_CANDIDATE_RE.test(prompt.trimStart());
}
