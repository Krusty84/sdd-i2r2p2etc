/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { installToProject } from "../installer-lib.mjs";

export const SOURCE_ROOT = path.dirname(import.meta.dir);

export async function copyDistribution(targetRoot) {
  for (const directory of ["common", "locales", "tests", "core", "cli", "orchestrator", "adapters", "schemas", "docs"]) {
    await cp(path.join(SOURCE_ROOT, directory), path.join(targetRoot, directory), {
      recursive: true,
      filter: source => path.basename(source) !== ".DS_Store"
    });
  }
  for (const file of [
    "LICENSE", "README.md",
    "distribution.mjs",
    "install.mjs", "install.sh", "installer-lib.mjs", "update-manifest.mjs",
    "package.json", "distribution-manifest.json"
  ]) {
    await cp(path.join(SOURCE_ROOT, file), path.join(targetRoot, file));
  }
}

// Installs the kit with the mock agent so no real CLI or paid API is needed.
export async function createInstalledProject(locale = "en", { agentId = "mock" } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-project-"));
  const result = await installToProject({ targetRoot: root, locale, agentId, agentConfig: {} });
  return { ...result, root: result.targetRoot, pluginRoot: result.resourceRoot };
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

// A two-page stdio server. Reject out-of-order requests and unexpected cursors.
export async function fakeCodexCatalog(bin) {
  const executable = path.join(bin, "codex");
  await writeFile(executable, `#!${process.execPath}
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv[2] === "--version") {
  console.log("codex-cli test");
  process.exit(0);
}
if (process.argv[2] !== "app-server") process.exit(1);
writeFileSync(import.meta.path + ".pid", String(process.pid));
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
async function receive(method) {
  const rpc = JSON.parse((await lines.next()).value);
  if (rpc.method !== method) process.exit(1);
  return rpc;
}
const init = await receive("initialize");
if (!init.params.clientInfo.name) process.exit(1);
console.log(JSON.stringify({ id: init.id, result: {} }));
if ((await receive("initialized")).id !== undefined) process.exit(1);
const first = await receive("model/list");
if (first.params.cursor != null) process.exit(1);
console.log(JSON.stringify({ method: "notice" }));
console.log(JSON.stringify({ id: first.id, result: {
  data: [
    { model: "secret", hidden: true },
    { id: "internal", model: "test-orbit", displayName: "Orbit", isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: "swift" }, { reasoningEffort: "deep" }],
      defaultReasoningEffort: "swift" }
  ], nextCursor: "page-two"
} }));
const second = await receive("model/list");
if (second.params.cursor !== "page-two") process.exit(1);
console.log(JSON.stringify({ id: second.id, result: {
  data: [
    { model: "test-wave", supportedReasoningEfforts: [{ reasoningEffort: "ocean" }] },
    { model: "test-plain" }
  ], nextCursor: null
} }));
await lines.next();
`, { mode: 0o755 });
  return executable;
}

// A fake Qwen Code CLI (fixtures/fake-qwen.mjs) with its own state directory.
// The caller removes `root` when the test ends.
export async function createFakeQwen() {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-qwen-"));
  const state = path.join(root, "state");
  const bin = path.join(root, "bin");
  const workspace = path.join(root, "workspace");
  for (const directory of [state, bin, workspace]) await mkdir(directory);
  const executable = path.join(bin, "qwen");
  const cli = path.join(SOURCE_ROOT, "tests", "fixtures", "fake-qwen.mjs");
  await writeFile(executable, `#!/bin/sh\nexec '${process.execPath}' '${cli}' '${state}' "$@"\n`,
    { encoding: "utf8", mode: 0o755 });
  const records = async name => (await readFile(path.join(state, name), "utf8").catch(() => ""))
    .split("\n").filter(line => line.trim() !== "").map(line => JSON.parse(line));
  return {
    root, state, bin, workspace, executable,
    scenario: values => writeFile(path.join(state, "scenario.json"), JSON.stringify(values), "utf8"),
    calls: () => records("calls.jsonl"),
    modelRan: () => records("model-ran.jsonl")
  };
}

// The value of a command-line option of a recorded fake CLI call.
export function argument(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

export const VALID_IDEA_EN = `# Idea

## Problem

Teams lose decisions between planning and implementation.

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

export const VALID_IDEA_WITH_TWO_EXPECTATIONS_EN = VALID_IDEA_EN.replace(
  "## Considered Alternatives",
  `### EXP-002 — Complete traceability

**Actor:** Reviewer

**Expectation:** Every expectation is covered by requirements and tasks.

**Rationale:** Planning must not lose user expectations.

## Considered Alternatives`
);

export const VALID_REQUIREMENTS_EN = `# Requirements

## Requirements

### REQ-001 — Explicit transition command

**Source Expectations:**

- EXP-001

**Requirement:**

The system shall change state only after an exact explicit Idea2Go decision skill invocation.

**Acceptance Criteria:**

- Conversational approval does not change state.
- A legal exact command changes state once.

## Traceability

<!-- IDEA2GO:TRACE:START -->
<!-- IDEA2GO:TRACE:END -->
`;

export const VALID_TASKS_EN = `# Tasks

## Tasks

### TASK-001 — Implement controller

**Implements:**

- REQ-001

<!-- IDEA2GO:EXPECTATIONS:START -->
<!-- IDEA2GO:EXPECTATIONS:END -->

**Objective:**

Implement exact command parsing and deterministic transitions.

**Deliverables:**

- Controller runtime.
- State machine tests.

**Done When:**

- Invalid transitions leave STATUS.json unchanged.
- Legal transitions increment revision once.

## Traceability

<!-- IDEA2GO:TRACE:START -->
<!-- IDEA2GO:TRACE:END -->
`;

export const VALID_IDEA_RU = `# Идея

## Проблема

Решения теряются между планированием и реализацией.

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

export const VALID_REQUIREMENTS_RU = `# Требования

## Требования

### REQ-001 — Явная команда перехода

**Исходные ожидания:**

- EXP-001

**Требование:**

Система меняет состояние только после явного вызова навыка решения Idea2Go.

**Критерии приёмки:**

- Разговорное одобрение не меняет состояние.
- Допустимая явная команда меняет состояние один раз.

## Трассируемость

<!-- IDEA2GO:TRACE:START -->
<!-- IDEA2GO:TRACE:END -->
`;

export const VALID_TASKS_RU = `# Задачи

## Задачи

### TASK-001 — Реализовать контроллер

**Реализует:**

- REQ-001

<!-- IDEA2GO:EXPECTATIONS:START -->
<!-- IDEA2GO:EXPECTATIONS:END -->

**Цель:**

Реализовать разбор явных команд и детерминированные переходы.

**Результаты:**

- Контроллер процесса.
- Тесты машины состояний.

**Готово, когда:**

- Недопустимые переходы не меняют STATUS.json.
- Допустимые переходы увеличивают ревизию один раз.

## Трассируемость

<!-- IDEA2GO:TRACE:START -->
<!-- IDEA2GO:TRACE:END -->
`;
