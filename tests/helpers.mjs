import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { installToProject } from "../installer-lib.mjs";

export const SOURCE_ROOT = path.dirname(import.meta.dir);

export async function createInstalledProject(locale = "en") {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-project-"));
  const result = await installToProject({ targetRoot: root, locale });
  return { root, ...result };
}

export async function removeProject(root) {
  await rm(root, { recursive: true, force: true });
}

export async function writeArtifact(root, filename, content) {
  await mkdir(path.join(root, "docs"), { recursive: true });
  await writeFile(path.join(root, "docs", filename), content, "utf8");
}

export async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

export const VALID_IDEA_EN = `# Idea

## Problem

Teams lose decisions between planning and implementation.

## Goals

Keep planning artifacts consistent and reviewable.

## Actors

Developers and reviewers.

## User Expectations

### EXP-001 — Human approval

**Actor:** Reviewer

**Expectation:** The reviewer controls every workflow transition.

**Rationale:** Approval must never be inferred by a model.

## Considered Alternatives

Manual planning documents were rejected because they do not enforce explicit transitions.

## Constraints

The workflow runs locally in Codex.

## Assumptions

Bun 1.4 is available.

## Out of Scope

Rollback of approved stages.

## Open Questions

None.
`;

export const VALID_REQUIREMENTS_EN = `# Requirements

## Requirements

### REQ-001 — Explicit transition command

**Source Expectations:**

- EXP-001

**Requirement:**

The system shall change state only after an exact explicit Idea2Go decision skill invocation.

**Rationale:**

This preserves human governance.

**Acceptance Criteria:**

- Conversational approval does not change state.
- A legal exact command changes state once.

## Traceability

| Requirement | User Expectations |
|---|---|
| REQ-001 | EXP-001 |
`;

export const VALID_TASKS_EN = `# Tasks

## Tasks

### TASK-001 — Implement controller

**Implements:**

- REQ-001

**Satisfies User Expectations:**

- EXP-001

**Objective:**

Implement exact command parsing and deterministic transitions.

**Deliverables:**

- Controller runtime.
- State machine tests.

**Done When:**

- Invalid transitions leave STATUS.json unchanged.
- Legal transitions increment revision once.

## Traceability

| Task | Requirements | User Expectations |
|---|---|---|
| TASK-001 | REQ-001 | EXP-001 |
`;

export const VALID_IDEA_RU = `# Идея

## Проблема

Решения теряются между планированием и реализацией.

## Цели

Сохранить согласованность артефактов.

## Участники

Разработчики и ревьюеры.

## Ожидания пользователей

### EXP-001 — Контроль человеком

**Участник:** Ревьюер

**Ожидание:** Ревьюер управляет каждым переходом состояния.

**Обоснование:** Подтверждение нельзя выводить из ответа модели.

## Рассмотренные варианты

Ручные документы планирования отклонены, потому что они не обеспечивают явные переходы.

## Ограничения

Процесс работает локально в Codex.

## Допущения

Доступен Bun 1.4.

## Вне области проекта

Откат подтверждённых этапов.

## Открытые вопросы

Нет.
`;
