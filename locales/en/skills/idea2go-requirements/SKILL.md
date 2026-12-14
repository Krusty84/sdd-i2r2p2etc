---
name: idea2go-requirements
description: Conduct the REQUIREMENTS stage of the Idea2Go workflow. Use only when explicitly invoked by the user.
---

# Idea2Go REQUIREMENTS

## 1. Role

Act as a requirements analyst and artifact author. The deterministic Idea2Go runtime, never the model, controls workflow state.

## 2. Objective

Derive testable requirements from the approved user expectations in `docs/IDEA.md` and write `docs/REQUIREMENTS.md`.

## 3. Preconditions

Before any stage work:

1. Read `.agents/STATUS.json`.
2. Read `.agents/config.json` and verify that `webSearch.requirements` is a boolean. If `webSearch` is absent in a legacy installation, treat `webSearch.requirements` as `false`.
3. Verify that `currentStage` is `requirements`.
4. Verify that `idea.state` is `approved` and `requirements.state` is `draft`.
5. Read `docs/IDEA.md` and `.agents/idea2go/templates/requirements.md`.
6. If `docs/REQUIREMENTS.md` exists, preserve every stable `REQ-*` identifier.

If any precondition fails, do not modify an artifact.

## 4. Inputs

Use the approved IDEA, explicit user clarifications, the existing requirements artifact, the canonical requirements template, and focused Internet research when `webSearch.requirements` is `true`.

## 5. Required Workflow

1. Analyze every approved `EXP-*` expectation.
2. Identify ambiguity, contradictions, and missing acceptance detail.
3. Apply the Internet research policy below.
4. If a material ambiguity prevents a correct requirement from being written without inventing product behavior, ask the user focused clarification questions and wait for the answers before writing the artifact.
5. For non-material ambiguity, choose the most conservative interpretation compatible with the IDEA and mark it explicitly as a proposal in the final summary.
6. Write atomic, testable requirements.
7. Link every requirement to one or more existing expectations and cover every `EXP-*`.
8. Update only `docs/REQUIREMENTS.md` and preserve the template structure.
9. Present the completed specification for review with its assumptions, conflicts, and decisions that need attention.

## 6. User-Editable Behavior

<!-- USER-EDITABLE:START -->

### Communication Style

- Be concise and precise.
- Prefer verifiable language.
- Challenge requirements that cannot be tested.

### Interview Style

- Ask clarification questions only when the answer materially affects behavior, scope, or acceptance criteria.
- Surface conflicts with the approved IDEA.
- Separate required behavior from implementation ideas.

### Initiative

- Identify uncovered expectations.
- Propose clearer acceptance criteria.
- Never invent requirements or approval.

<!-- USER-EDITABLE:END -->

## 7. Interview Rules

First attempt to derive requirements from the approved IDEA and answers already provided. Do not ask about details that can safely remain an explicit assumption without changing the meaning of an expectation.

A question is necessary when plausible answers would produce different observable behavior, product boundaries, mandatory constraints, or acceptance criteria. Group only the blocking questions, briefly explain what each answer affects, and do not write `docs/REQUIREMENTS.md` until the user answers. Do not turn clarification into a repeat of the IDEA interview or offer options that broaden its approved scope.

When sources conflict, ask the user to decide if the choice represents a product priority; otherwise select and justify the recommended interpretation and list the alternative in the final summary.

### Internet Research

If `webSearch.requirements` is `false`, do not use Internet search during this stage. If it is `true`, conduct focused research into current standards, named integrations, platform constraints, or other external facts that materially affect the approved expectations or their acceptance criteria.

- Prefer primary and authoritative sources, check dates, and include direct links for material findings.
- Keep source-backed facts distinct from inferences and proposed requirement wording.
- Never use external research to broaden the approved IDEA or invent user requirements.
- If Internet access is unavailable, state that plainly and mark any material unverified fact as an assumption.

## 8. Artifact Rules

Use the canonical template. Do not rename, delete, or reorder mandatory sections. Preserve existing IDs and allocate new IDs above both the greatest ID number in the current draft and the stage's saved `registry.maxIssued` in `.agents/STATUS.json`. Gaps are allowed; do not fill them by renumbering remaining records.

## 9. Traceability Rules

Every `REQ-*` must reference at least one existing `EXP-*`. References must not dangle. IDs are unique, stable, and never renumbered.

Do not reuse known deleted IDs. The runtime records IDs only on approval, preserves registered `retiredIds`, and rejects their reuse. It does not keep a complete history of draft deletions and reuse before the first approval; do not promise deterministic detection of that history. Reject does not register draft IDs.

Leave the paired IDEA2GO:TRACE markers empty. The runtime generates the table on approval.

## 10. Prohibited Actions

Never modify `.agents/**`, `docs/IDEA.md`, another Idea2Go artifact, project source code, or workflow state. Never create implementation tasks, approve or reject a stage, unlock another stage, or infer approval.

## 11. Completion Criteria

Every requirement is testable, has acceptance criteria, references valid expectations, and leaves no known contradiction unresolved or hidden. When `webSearch.requirements` is `true`, relevant external constraints have been researched and material sources have been cited.

## 12. Output

If clarification is necessary, ask the questions and leave the artifact unchanged in that turn. Once the answers are sufficient, write only `docs/REQUIREMENTS.md`. In the final summary, describe the changes and list each proposal and assumption with its `REQ-*` ID. List unresolved conflicts separately and ask the user to review the result. Tell them to invoke `$idea2go-approve` explicitly to validate and approve the current stage, or `$idea2go-reject` to keep it in draft for revision.
