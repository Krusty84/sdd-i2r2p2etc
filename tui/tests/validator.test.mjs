/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";
import { withProjectLock } from "../../core/storage/transaction.mjs";
import { readValidationSnapshot } from "../../core/validation/standalone-validator.mjs";
import {
  copyDistribution, createInstalledProject, readJson, removeProject, writeArtifact,
  VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN, VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU
} from "../../tests/helpers.mjs";
import { translations } from "../validator/screen.mjs";
import { cancel, down, enter, esc, terminal, up } from "./terminal.mjs";

async function installed(locale = "en") {
  const { root } = await createInstalledProject(locale);
  onTestFinished(() => removeProject(root));
  return root;
}

function launch(root, options = {}) {
  return terminal({ cwd: root, launcher: path.join(root, "Idea2Go-Validator"), ...options });
}

function bytes(root) {
  return Promise.all([".agents/STATUS.json", ".agents/TRACE.json", ".agents/config.json", ".agents/sessions.json",
    "docs/IDEA.md", "docs/REQUIREMENTS.md", "docs/TASKS.md"].map(file =>
    readFile(path.join(root, file)).catch(error => {
      if (file === ".agents/sessions.json" && error.code === "ENOENT") return null;
      throw error;
    })));
}

test("only interactive launches without arguments load Ink", async () => {
  const root = await installed();
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  await unlink(path.join(root, ".agents/idea2go/tui/dist/validator.mjs"));
  assert.match(await launch(root).finish("", 1), /validator\.mjs[\s\S]*\.\/Idea2Go-Validator check/u);
  for (const options of [{ args: ["check"] }, { env: { TERM: "dumb" } },
    { launcher: "/bin/sh", args: ["-c", "./Idea2Go-Validator </dev/null"] },
    { launcher: "/bin/sh", args: ["-c", "./Idea2Go-Validator | cat"] }]) {
    const text = await launch(root, options).finish();
    assert.match(text, /validation succeeded/u);
    assert.ok(!text.includes("\x1b"));
  }
  assert.match(await launch(root, { args: ["--help"] }).finish(), /Usage:/u);
  assert.match(await launch(root, { args: ["check", "extra"] }).finish("", 1), /IDEA2GO-VALIDATION-003/u);
  assert.match(await launch(root, { launcher: "./idea2go", args: ["validate"] }).finish(), /IDEA\.md/u);
});

test("Russian summary, numbered links, source snapshot and external edits at unchanged revision", async () => {
  const root = await installed("ru");
  await writeArtifact(root, "IDEA.md", VALID_IDEA_RU);
  const draft = VALID_REQUIREMENTS_RU.replace("- EXP-001", "- EXP-001\n- EXP-007\n- EXP-009").replaceAll("\n", "\r\n");
  await writeArtifact(root, "REQUIREMENTS.md", draft);
  await writeArtifact(root, "TASKS.md", VALID_TASKS_RU.replace("- REQ-001", "- REQ-001\n- REQ-099"));
  const before = await bytes(root);
  const app = launch(root, { cwd: path.join(root, "docs") });
  const first = await app.send("", "Разобрать замечания");
  assert.ok(first.includes(path.basename(root)));
  assert.match(first, /× 3 ошибки[\s\S]*Пройдено 3 из 5[\s\S]*REQUIREMENTS.md +1 требование +× 2 ошибки/u);
  assert.match(first, /Трассируемость +EXP → REQ → TASK +× 1 ошибка/u);
  await app.send(up, "Открыть");
  await app.send(enter, "EXP-001 — Контроль человеком");
  await app.send(esc, "Открыть");
  await app.send(down, "Разобрать замечания");
  const detail = await app.send(enter, "Ошибка 1 из 3");
  assert.match(detail, /Не найдено ожидание EXP-007[\s\S]*IDEA2GO-TRACE-002[\s\S]*docs\/REQUIREMENTS.md +Строка 10/u);
  assert.match(detail, /10 +- EXP-007[\s\S]*× EXP-007 → REQ-001 → TASK-001/u);
  assert.ok(!detail.includes("EXP-002"));
  await app.send("\x1b[C", "Ошибка 2 из 3");
  await app.send("\x1b[D", "Ошибка 1 из 3");
  await app.send(enter, "Ошибка 2 из 3");
  assert.deepEqual(await bytes(root), before);
  await writeArtifact(root, "REQUIREMENTS.md", VALID_REQUIREMENTS_RU);
  const doc = await app.send("V", "Только чтение");
  assert.match(doc, /▌ +11 +- EXP-009/u);
  await app.send("\x1b[5~", "# Требования");
  await app.send("\x1b[6~", "Критерии приёмки");
  await app.send("\x1b[6~", "TRACE:END");
  await app.send(esc, "Ошибка 2 из 3");
  const last = await app.send(enter, "Ошибка 3 из 3");
  assert.match(last, /REQ-099[\s\S]*К сводке/u);
  await app.send(enter, "Разобрать замечания");
  await writeArtifact(root, "TASKS.md", VALID_TASKS_RU);
  const fresh = await app.send("R", "Посмотреть связи");
  assert.ok(fresh.includes("Пройдено 5 из 5") && !fresh.includes("Разобрать замечания"));
  await app.send(enter, "EXP-001 → REQ-001 → TASK-001");
  const output = await app.finish(cancel);
  assert.ok(output.includes("Проверка…"));
  assert.ok(output.includes("\x1b[?25h") && output.includes("\x1b[?1049l"));
  execFileSync("./Idea2Go-Validator", ["check"], { cwd: root });
}, 15000);

test("VAL-01 reviews both changed approvals and rechecks the same revision", async () => {
  const root = await installed("ru");
  for (const [file, text] of [["IDEA.md", VALID_IDEA_RU], ["REQUIREMENTS.md", VALID_REQUIREMENTS_RU],
    ["TASKS.md", VALID_TASKS_RU]]) {
    await writeArtifact(root, file, text);
    execFileSync("./idea2go", ["approve"], { cwd: root });
  }
  const original = await bytes(root);
  await writeArtifact(root, "IDEA.md", VALID_IDEA_RU.replace("Решения", "Задачи"));
  await writeArtifact(root, "REQUIREMENTS.md", original[5].toString().replace("Система", "Программа"));
  const changed = await bytes(root);
  const app = launch(root);
  const first = await app.send("", "Разобрать замечания");
  assert.match(first, /× 2 ошибки[\s\S]*IDEA.md +1 ожидание +× 1 ошибка[\s\S]*REQUIREMENTS.md +1 требование +× 1 ошибка/u);
  for (const file of ["IDEA.md", "REQUIREMENTS.md"]) {
    const detail = await app.send(enter, "IDEA2GO-TRACE-008");
    assert.ok(detail.includes("Файл docs/" + file + " изменён после утверждения."));
    assert.ok(!detail.includes("changed after approval"));
  }
  assert.deepEqual(await bytes(root), changed);
  await writeArtifact(root, "IDEA.md", original[4]);
  const second = await app.send("R", "Разобрать замечания");
  assert.match(second, /× 1 ошибка[\s\S]*IDEA.md +1 ожидание +✓ Пройдено[\s\S]*REQUIREMENTS.md +1 требование +× 1 ошибка/u);
  assert.match(second, /TASKS.md +1 задача +\? Не проверено/u);
  await writeArtifact(root, "REQUIREMENTS.md", original[5]);
  await app.send("R", "Пройдено 5 из 5");
  assert.deepEqual(await bytes(root), original);
  await writeArtifact(root, "IDEA.md", "# Broken");
  const blocked = await app.send("R", "Разобрать замечания");
  assert.ok(blocked.includes("Пройдено 1 из 5"));
  assert.equal(blocked.match(/\? Не проверено/gu).length, 3);
  await app.finish("q");
}, 15000);

for (const newline of ["\n", "\r\n"]) {
  test("VAL-02 opens the second REQ-001 with " + (newline === "\n" ? "LF" : "CRLF"), async () => {
    const root = await installed("ru");
    await writeArtifact(root, "IDEA.md", VALID_IDEA_RU);
    const duplicate = VALID_REQUIREMENTS_RU.replace(/^### [\s\S]*?(?=^## )/mu, block =>
      block + block.replace("**Требование:**", "**Требования:**")).replaceAll("\n", newline);
    await writeArtifact(root, "REQUIREMENTS.md", duplicate);
    const app = launch(root);
    await app.send("", "Разобрать замечания");
    for (const code of ["IDEA2GO-VALIDATION-002", "IDEA2GO-TRACE-001"]) {
      const detail = await app.send(enter, code);
      assert.match(detail, /Строка 20[\s\S]*▌ +20 +### REQ-001/u);
      const doc = await app.send("V", "Только чтение");
      assert.match(doc, /▌ +20 +### REQ-001/u);
      assert.doesNotMatch(doc, /▌ +5 +### REQ-001/u);
      if (code === "IDEA2GO-VALIDATION-002") {
        await writeArtifact(root, "REQUIREMENTS.md", duplicate.replace("**Требования:**", "**Требование:**"));
        await app.send("R", "Разобрать замечания");
      }
    }
    await app.finish("q");
  });
}

test("VAL-02 omits an ambiguous line for an uncovered ID but still opens the document", async () => {
  const root = await installed();
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN.replace(/^### [\s\S]*?(?=^## )/mu, block =>
    block + block + block.replace("EXP-001", "EXP-002")));
  await writeArtifact(root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN.replace("EXP-001", "EXP-002"));
  const app = launch(root);
  await app.send("", "Review issues");
  await app.send(enter, "IDEA2GO-TRACE-001");
  const detail = await app.send(enter, "IDEA2GO-TRACE-011");
  assert.doesNotMatch(detail, /Line \d|▌/u);
  assert.doesNotMatch(await app.send("v", "# Idea"), /▌/u);
  await app.finish("q");
});

for (const locale of ["ru", "en"]) {
  test("VAL-03 uses the same localized explanation on both screens in " + locale, async () => {
    const root = await installed(locale);
    const ru = locale === "ru";
    const idea = ru ? VALID_IDEA_RU : VALID_IDEA_EN;
    const requirements = ru ? VALID_REQUIREMENTS_RU : VALID_REQUIREMENTS_EN;
    const app = launch(root);
    async function check(key, code, expected) {
      const summary = await app.send(key, translations[locale].review);
      const detail = await app.send(enter, code);
      for (const screen of [summary, detail]) {
        assert.ok(screen.includes(expected), screen);
        if (ru) assert.doesNotMatch(screen, /No Idea2Go artifacts|Required artifact|changed after approval|canonical template/u);
      }
    }
    await check("", "IDEA2GO-VALIDATION-001", ru ?
      "В каталоге docs нет документов Idea2Go." : "No Idea2Go artifacts found in docs.");
    await writeArtifact(root, "REQUIREMENTS.md", requirements);
    await check("R", "IDEA2GO-VALIDATION-001", ru ?
      "Не найден обязательный файл docs/IDEA.md." : "Required artifact does not exist: docs/IDEA.md");
    await writeArtifact(root, "IDEA.md", idea);
    execFileSync("./idea2go", ["approve"], { cwd: root });
    await writeArtifact(root, "IDEA.md", idea + "\n");
    await check("R", "IDEA2GO-TRACE-008", ru ?
      "Файл docs/IDEA.md изменён после утверждения." : "docs/IDEA.md changed after approval.");
    await writeArtifact(root, "IDEA.md", idea);
    await writeArtifact(root, "REQUIREMENTS.md", requirements.replace(ru ? "**Требование:**" : "**Requirement:**", "**Bad:**"));
    await check("R", "IDEA2GO-VALIDATION-002", ru ?
      "Поля REQ-001 не соответствуют шаблону." : "REQ-001 fields do not match the canonical template.");
    await writeArtifact(root, "REQUIREMENTS.md", requirements.replace(/^- .+$/mu, "- ..."));
    await check("R", "IDEA2GO-VALIDATION-002", ru ?
      "Замените «...» в REQ-001 / Исходные ожидания / пункт списка 1." :
      "Replace “...” in REQ-001 / Source Expectations / list item 1.");
    await app.finish("q");
  }, 15000);
}

test("a second R during a read does not start another check", async () => {
  const root = await installed();
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  // Delay and count reads in this disposable installation only.
  const validator = path.join(root, ".agents/idea2go/core/validation/standalone-validator.mjs");
  await writeFile(validator, (await readFile(validator, "utf8"))
    .replace("export async function readValidationSnapshot", "async function readOnce") + `
    export async function readValidationSnapshot(options) {
      await (await import("node:fs/promises")).appendFile("checks", "1");
      await Bun.sleep(200);
      return readOnce(options);
    }
  `);
  const app = launch(root);
  await app.send("", "Passed 2 of 2");
  await app.send("r", "Checking…");
  await app.send("R", "Passed 2 of 2");
  await app.finish("q");
  assert.equal(await readFile(path.join(root, "checks"), "utf8"), "11");
});

test("failed reads clear success, release the lock and never recover state", async () => {
  const root = await installed();
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  const app = launch(root);
  const first = await app.send("", "Passed 2 of 2");
  assert.match(first, /TASKS.md +— +– Not applicable/u);
  await withProjectLock(root, async () => {
    const busy = await app.send("r", "IDEA2GO-STATE-004");
    assert.ok(!busy.includes("All applicable checks passed"));
  });
  const journal = path.join(root, ".agents/TRANSACTION.json");
  await writeFile(journal, "unfinished");
  await app.send("r", "Unfinished transaction");
  const issue = await app.send(enter, "IDEA2GO-STATE-006");
  assert.ok(!issue.includes("Open document"));
  assert.equal(await readFile(journal, "utf8"), "unfinished");
  await unlink(journal);
  for (const name of ["STATUS.json", "TRACE.json", "config.json"]) {
    const file = path.join(root, ".agents", name);
    const original = await readFile(file);
    await writeFile(file, "{");
    await app.send("r", "× 1 error");
    const problem = await app.send(enter, name);
    if (name !== "config.json") {
      assert.ok(problem.includes("Open document"));
      await app.send("v", "Read-only snapshot");
      await app.send(esc, "Error 1 of 1");
    }
    assert.equal(await readFile(file, "utf8"), "{");
    await writeFile(file, original);
    await app.send("r", "Passed 2 of 2");
  }
  await app.finish("q");
}, 15000);

test("long artifact paths wrap and unreadable locale settings fall back to English", async () => {
  const root = await installed("ru");
  const artifact = "docs/" + "A".repeat(103) + "END.md";
  const workflowFile = path.join(root, ".agents/idea2go/core/workflow/workflow.json");
  const statusFile = path.join(root, ".agents/STATUS.json");
  const workflow = await readJson(workflowFile);
  const status = await readJson(statusFile);
  workflow.stages[0].artifact = status.stages.idea.artifact = artifact;
  await writeFile(workflowFile, JSON.stringify(workflow));
  await writeFile(statusFile, JSON.stringify(status));
  await writeArtifact(root, path.basename(artifact), VALID_IDEA_RU);
  const app = launch(root);
  await app.send("", "Пройдено 2 из 2");
  const doc = await app.send("v", "# Идея");
  assert.ok(doc.replace(/\s/gu, "").includes(artifact));
  await app.send(esc, "СВОДКА ПРОВЕРКИ");
  await writeFile(path.join(root, ".agents/config.json"), "{");
  await app.send("r", "VALIDATION SUMMARY");
  await app.finish("q");
});

test("no spurious reference errors when a required document is missing or invalid", async () => {
  const root = await installed();
  const app = launch(root);
  await app.send("", "No Idea2Go artifacts");
  await writeArtifact(root, "REQUIREMENTS.md", VALID_REQUIREMENTS_EN);
  const missing = await app.send("r", "Not checked");
  assert.match(missing, /IDEA.md +— +× 1 error/u);
  const problem = await app.send(enter, "IDEA2GO-VALIDATION-001");
  assert.ok(!problem.includes("Open document") && !problem.includes("Line "));
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN.replace("# Idea", "# " + "x".repeat(900) + "END"));
  await app.send("r", "Invalid document format");
  const detail = await app.send(enter, "Expected:");
  assert.ok(!detail.includes("Line "));
  await app.send("\x1b[6~", "END");
  await app.finish("q");
});

test("the complete read-only session preserves all source files and displays every branch", async () => {
  assert.deepEqual(Object.keys(translations.en).sort(), Object.keys(translations.ru).sort());
  const root = await installed();
  const two = (text, id) => text.replace(/^### [\s\S]*?(?=^## )/mu, block => block + block.replace(id + "-001", id + "-002"));
  const docs = [two(VALID_IDEA_EN, "EXP"),
    VALID_REQUIREMENTS_EN.replace("- EXP-001", "- EXP-001\n- EXP-002"), two(VALID_TASKS_EN, "TASK")];
  for (const [i, file] of ["IDEA.md", "REQUIREMENTS.md", "TASKS.md"].entries()) {
    await writeArtifact(root, file, docs[i].replaceAll("\n", "\r\n"));
    execFileSync("./idea2go", ["approve"], { cwd: root });
  }
  const before = await bytes(root);
  const app = launch(root);
  await app.send("", "View links");
  const links = await app.send("4", "EXP-002 → REQ-001 → TASK-002");
  assert.equal(links.match(/EXP-00\d → REQ-001 → TASK-00\d/gu).length, 4);
  await app.send("2", "REQ-001 — Explicit transition");
  await app.send("3", "TASK-002 — Implement controller");
  await app.send("0", "VALIDATION SUMMARY");
  await app.send("\x1b[5~", "Project structure");
  await app.send(enter, ".agents/TRACE.json");
  await app.send(esc, "VALIDATION SUMMARY");
  await app.send("\x1b[Z", "Check again  Enter");
  await app.send("\t", "Open  Enter");
  await app.finish("Q");
  assert.deepEqual(await bytes(root), before);

  const changed = before.at(-1).toString()
    .replace(/(### TASK-002[\s\S]*?)- REQ-001/u, "$1- REQ-999");
  await writeArtifact(root, "TASKS.md", changed);
  const { issues } = await readValidationSnapshot({ cwd: root });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].line, changed.split("\r\n").indexOf("- REQ-999") + 1);
  assert.equal(issues[0].record, "TASK-002");
}, 15000);

test("the in-place installation works after cleanup and escapes terminal control sequences", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-validator-"));
  onTestFinished(() => removeProject(root));
  await copyDistribution(root);
  await terminal({ root, cwd: root, args: ["--locale", "en", "--agent", "mock", "--web-search", "false"] }).finish();
  assert.ok(!(await readdir(root)).includes("tui"));
  const control = "\x1b]0;unsafe\x07";
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN.replace("Human", control + "Human"));
  const app = launch(root);
  await app.send("", "Passed 2 of 2");
  await app.send("1", "Human approval");
  await app.send("v", "# Idea");
  assert.ok(!(await app.finish("q")).includes(control));
}, 15000);
