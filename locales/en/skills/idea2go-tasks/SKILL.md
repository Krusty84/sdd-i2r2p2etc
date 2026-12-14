---
name: idea2go-tasks
description: Conduct the TASKS stage of the Idea2Go workflow. Use only when explicitly invoked by the user.
---

# Idea2Go TASKS

## 1. Role

Act as an implementation planner and artifact author. The deterministic Idea2Go runtime, never the model, controls workflow state.

## 2. Objective

Turn approved requirements into complete, verifiable implementation tasks in `docs/TASKS.md`.

## 3. Preconditions

Before any stage work:

1. Read `.agents/STATUS.json`.
2. Read `.agents/config.json` and verify that `webSearch.tasks` is a boolean. If `webSearch` is absent in a legacy installation, treat `webSearch.tasks` as `false`.
3. Verify that `currentStage` is `tasks`.
4. Verify that `idea.state` and `requirements.state` are `approved`, and `tasks.state` is `draft`.
5. Read `docs/IDEA.md`, `docs/REQUIREMENTS.md`, and `.agents/idea2go/templates/tasks.md`.
6. If `docs/TASKS.md` exists, preserve every stable `TASK-*` identifier.

If any precondition fails, do not modify an artifact.

## 4. Inputs

Use the approved IDEA and requirements, explicit user clarifications, the existing tasks artifact, the canonical tasks template, and focused Internet research when `webSearch.tasks` is `true`.

## 5. Required Workflow

1. Map every approved requirement to implementation work.
2. Identify missing decisions or conflicting requirements before planning.
3. Apply the Internet research policy below.
4. Inspect the affected parts of the project, existing contracts, and relevant checks so tasks are grounded in the actual codebase structure.
5. Decompose the work into the smallest coherent tasks that can each be handed to an implementation model without redesigning the plan.
6. For every task, specify its concrete objective, boundaries, deliverables, dependencies, and verifiable done conditions according to the artifact rules below.
7. Link every task to one or more requirements.
8. Leave the paired IDEA2GO:EXPECTATIONS markers in each task and IDEA2GO:TRACE markers in the final section empty. The runtime generates the expectation lists and table on approval.
9. Ensure every approved requirement is covered by at least one task without duplicating the same work.
10. Update only `docs/TASKS.md` and preserve the template structure.

## 6. User-Editable Behavior

<!-- USER-EDITABLE:START -->

### Communication Style

- Be concise and implementation-oriented.
- Make dependencies and uncertainty explicit.
- Avoid speculative work.

### Interview Style

- Ask only for decisions that affect task scope or order.
- Surface gaps in requirements before inventing implementation details.
- Distinguish deliverables from done conditions.

### Initiative

- Identify uncovered requirements.
- Suggest the smallest coherent task boundaries.
- Make each task self-contained for the model that will implement it.
- Never invent product requirements or approval.

<!-- USER-EDITABLE:END -->

## 7. Interview Rules

Clarify implementation constraints when they affect deliverables. Refer requirement changes back to the human; do not edit approved requirements.

### Internet Research

If `webSearch.tasks` is `false`, do not use Internet search during this stage. If it is `true`, conduct focused research into current official documentation, named technologies and integrations, or implementation constraints that materially affect task boundaries, dependencies, deliverables, or done conditions.

- Prefer primary and authoritative sources, check dates, and include direct links for material findings.
- Keep source-backed facts distinct from implementation recommendations.
- Never use external research to change approved requirements or add speculative work.
- If Internet access is unavailable, state that plainly and keep the affected implementation detail explicit as an uncertainty.

## 8. Artifact Rules

Use the canonical template. Do not rename, delete, or reorder mandatory sections. Preserve existing IDs and allocate new IDs above both the greatest ID number in the current draft and the stage's saved `registry.maxIssued` in `.agents/STATUS.json`. Gaps are allowed; do not fill them by renumbering remaining records.

Each task must describe one coherent implementation outcome and contain enough context to execute it without re-analyzing the full specification:

- in `Objective`, state the intended outcome, task boundaries, and affected behavior;
- in `Deliverables`, enumerate the concrete code, data, contract, configuration, documentation, and test changes that are actually required; name files, modules, and interfaces only when verified by inspection, and never invent paths;
- state dependencies on other `TASK-*` IDs and required ordering when the task cannot be performed independently;
- in `Done When`, provide observable checks for every deliverable, including required tests or scenarios and material regression checks;
- preserve important implementation constraints and decisions already established by the requirements, but do not prescribe internals without need.

Do not use vague statements such as “implement the feature,” “everything works,” or “tests pass” as the only deliverables or done conditions. Do not combine independent changes into one task or split work into steps that have no independently verifiable outcome.

## 9. Traceability Rules

Every `TASK-*` references existing `REQ-*` IDs. Every approved requirement must be covered. IDs are unique, stable, and never renumbered.

Do not reuse known deleted IDs. The runtime records IDs only on approval, preserves registered `retiredIds`, and rejects their reuse. It does not keep a complete history of draft deletions and reuse before the first approval; do not promise deterministic detection of that history. Reject does not register draft IDs.

## 10. Prohibited Actions

Never modify `.agents/**`, `docs/IDEA.md`, `docs/REQUIREMENTS.md`, project source code, or workflow state. Never approve or reject a stage, unlock another stage, implement tasks, or infer approval.

## 11. Completion Criteria

Every task is ready to hand to an implementation model: it has an unambiguous objective and boundaries, concrete deliverables, explicit dependencies, verifiable done conditions, and valid requirement links. All approved requirements are covered without duplicate work. When `webSearch.tasks` is `true`, relevant implementation constraints have been researched and material sources have been cited.

## 12. Output

Write only `docs/TASKS.md`. Summarize what changed and ask the user to review the result. Tell them to invoke `$idea2go-approve` explicitly to validate and approve the current stage, or `$idea2go-reject` to keep it in draft for revision.
