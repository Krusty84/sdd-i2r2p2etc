const DECISION_SKILL_RE =
  /^\$(?:idea2go-workflow:)?idea2go-(approve|reject)\s*$/;
const DECISION_SKILL_CANDIDATE_RE =
  /^\$(?:idea2go-workflow:)?idea2go-(?:approve|reject)(?:\s|$)/i;

export function parseControlCommand(prompt) {
  if (typeof prompt !== "string") {
    return null;
  }

  const decision = prompt.match(DECISION_SKILL_RE);
  return decision ? { action: decision[1] } : null;
}

export function isControlCommandCandidate(prompt) {
  return typeof prompt === "string" &&
    DECISION_SKILL_CANDIDATE_RE.test(prompt.trimStart());
}
