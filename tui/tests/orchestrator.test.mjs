/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";
import {
  copyDistribution, createInstalledProject, readJson, removeProject, SOURCE_ROOT, writeArtifact,
  VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN, VALID_IDEA_RU, VALID_REQUIREMENTS_RU
} from "../../tests/helpers.mjs";
import { readSessions } from "../../orchestrator/sessions.mjs";
import { translations, turnResult } from "../orchestrator/screen.mjs";
import { cancel, enter, esc, terminal } from "./terminal.mjs";

const paste = text => "\x1b[200~" + text + "\x1b[201~";
// Ink treats two plain carriage returns in one chunk as pasted text.
const keypadEnter = "\x1bOM";
const status = root => readJson(path.join(root, ".agents/STATUS.json"));
const history = async (root, id = "idea") => (await readSessions(root)).runs[id]?.transcript ?? [];
const cli = (root, ...args) => execFileSync("./idea2go", args, { cwd: root, encoding: "utf8" });

async function installed(locale = "en", agentId = "mock") {
  const { root } = await createInstalledProject(locale, { agentId });
  onTestFinished(() => removeProject(root));
  return root;
}

async function open(root, expected, options = {}) {
  const app = terminal({ cwd: root, launcher: path.join(root, "idea2go"), ...options });
  const first = await app.send("", expected);
  await Bun.sleep(50);
  return { ...app, first };
}

function filenameAtCursor(file) {
  // Only the last two rows of a long command are visible in the editor.
  return frame => frame.split(/\r?\n/u).filter(line => line.startsWith("│"))
    .map(line => line.slice(1).trim()).join("").includes(path.basename(file) + "▏");
}

function assertDestination(frame, target) {
  const block = frame.match(/DESTINATION *\r?\n([^│]+)│/u);
  assert.ok(block, frame);
  let rest = target;
  for (const row of block[1].trim().split(/\r?\n/u)) {
    const part = row.trim();
    assert.ok(rest.startsWith(part), block[1]);
    rest = rest.slice(part.length).trimStart();
  }
  assert.equal(rest, "");
}

test("TUI translations match and structured question and error types take precedence", () => {
  const { en, ru } = translations;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ru).sort());
  const outcome = { result: { type: "question", content: "Details" }, restored: true,
    savedDraft: true, validationErrors: [] };
  const reply = turnResult(outcome, {}, en);
  assert.ok(reply.question && reply.notice.includes(en.restored));
  outcome.result = { type: "error", content: "failed?" };
  assert.equal(turnResult(outcome, {}, en).issue, "failed?");
  assert.deepEqual(turnResult({ workflowComplete: true, message: "done" }, {}, en), { notice: "done" });
});

test("only interactive, argument-free launches need the bundle", async () => {
  const root = await installed("ru");
  const launcher = path.join(root, "idea2go");
  const app = await open(root, "Опишите идею", {
    launcher: process.execPath, args: [path.join(SOURCE_ROOT, "cli/idea2go.mjs")]
  });
  assert.match(await app.finish(cancel), /\x1b\[\?25h/u);
  await rm(path.join(root, ".agents/idea2go/tui/dist/orchestrator.mjs"));
  const run = (options = {}) => terminal({ cwd: root, launcher, ...options });
  const failure = await run().finish("", 1);
  assert.match(failure, /Не удалось открыть[\s\S]*orchestrator.mjs[\s\S]*\.\/idea2go status[\s\S]*\.\/idea2go start/u);
  for (const options of [{ env: { TERM: "dumb" } }, { args: ["bad"] },
    { launcher: "/bin/sh", args: ["-c", "./idea2go </dev/null"] },
    { launcher: "/bin/sh", args: ["-c", "./idea2go >/dev/null"] }]) {
    const out = await run(options).finish("", 2);
    assert.match(out, /IDEA2GO-CLI-001/u);
    assert.ok(!out.includes("\x1b[?1049h"));
  }
  assert.match(await run({ args: ["status"] }).finish(), /Stage: idea/u);
  assert.match(await run({ args: ["--help"] }).finish(), /\.\/idea2go start/u);
  assert.match(await run({ args: ["tasks", "start"] }).finish("", 1), /IDEA2GO-STATE-001/u);
  const text = run({ args: ["start"] });
  await text.send("", "Вы>");
  await text.finish("/exit" + enter);
  assert.deepEqual(await history(root), []);
}, 15000);

test("Russian paste, question, restart, locked stage and read-only history preserve input and files", async () => {
  const root = await installed("ru");
  const app = await open(root, "Опишите идею");
  assert.match(app.first, /Модель —.*Уровень усилий —/u);
  assert.deepEqual(await history(root), []);
  const message = "Вопрос 123 qaRvД\nMOCK:ASK";
  await app.send(paste(message), "MOCK:ASK▏");
  await app.send(enter + keypadEnter, "Ответьте на последний вопрос");
  assert.deepEqual((await history(root)).map(t => t.role), ["user", "agent"]);
  assert.equal((await history(root))[0].text, message);
  await app.send(esc, "Продолжить диалог");
  await app.send("3", "Сначала утвердите этап «Требования»");
  await app.finish("q");
  const again = await open(root, "Продолжить диалог");
  assert.ok(again.first.includes("Mock question"));
  assert.equal((await history(root)).length, 2);
  await again.finish("Q");
  await writeArtifact(root, "IDEA.md", VALID_IDEA_RU);
  cli(root, "approve");
  const next = await open(root, "Начать этап");
  assert.deepEqual(await history(root, "requirements"), []);
  await next.send(enter, "Продолжить диалог");
  assert.equal((await history(root, "requirements"))[0].text, "(Continue the stage work.)");
  await next.send(enter, "Отправить");
  await next.send("мой текст 123", "мой текст 123▏");
  await next.send(esc, "Изменить сообщение");
  const snapshot = () => Promise.all([".agents/STATUS.json", ".agents/TRACE.json", ".agents/sessions.json",
    "docs/IDEA.md"].map(file => readFile(path.join(root, file))));
  const before = await snapshot();
  const prior = await next.send("1", "Только чтение");
  assert.ok(prior.includes("В работе этап «Требования»"));
  await next.send("v", "# Идея");
  await next.send("\x1b[6~", "Ожидание");
  await next.send(esc, "Mock question");
  await next.send(esc, "Изменить сообщение");
  await next.send(enter, "мой текст 123▏");
  const output = await next.finish(cancel);
  assert.ok(output.includes("\x1b[?25h") && output.includes("\x1b[?1049l"));
  assert.deepEqual(await snapshot(), before);
}, 15000);

test("Russian review uses parsed counts, explicit confirmation and a fresh snapshot", async () => {
  const root = await installed("ru");
  await writeArtifact(root, "IDEA.md", VALID_IDEA_RU);
  cli(root, "approve");
  await writeArtifact(root, "REQUIREMENTS.md", VALID_REQUIREMENTS_RU);
  const app = await open(root, "Открыть документ");
  assert.match(app.first, /Этап 2 из 3[\s\S]*Ждёт решения[\s\S]*REQUIREMENTS.md +Требований 1 +✓ Проверка пройдена/u);
  await app.send(enter, "# Требования");
  await app.send(esc, "Открыть документ");
  await app.send("\t" + keypadEnter, "Утвердить этап «Требования»?");
  await app.send(enter + esc, "Открыть документ");
  assert.equal((await status(root)).revision, 1);
  await app.send("A", "Подтвердить");
  await writeArtifact(root, "REQUIREMENTS.md", VALID_REQUIREMENTS_RU.replace("меняет", "изменяет"));
  await app.send("д", "Проект изменился");
  assert.equal((await status(root)).revision, 1);
  await app.send("a", "Подтвердить");
  cli(root, "reject");
  await app.send("y", "Проект изменился");
  assert.equal((await status(root)).revision, 2);
  await app.send("A", "Подтвердить");
  await app.send("Д", "Начать этап");
  assert.equal((await status(root)).revision, 3);
  assert.deepEqual(await history(root, "tasks"), []);
  await app.finish("q");
}, 12000);

test("recovery never applies the pending confirmation to a second decision", async () => {
  const root = await installed();
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  const journal = path.join(root, ".agents/TRANSACTION.json.tmp");
  await writeFile(journal, "interrupted");
  const app = await open(root, "Recover the interrupted decision");
  assert.equal(await readFile(journal, "utf8"), "interrupted");
  await app.send(enter, "rolled back");
  await app.send("a", "Confirm");
  await writeFile(journal, "interrupted");
  await app.send("y", "not applied.");
  assert.equal((await status(root)).revision, 0);
  await app.send("a", "Confirm");
  await app.send("y", "Start stage");
  assert.equal((await status(root)).revision, 1);
  await app.finish(cancel);
});

test("invalid draft gets two repair attempts and a scrollable diagnostic, with no approval", async () => {
  const root = await installed();
  const invalid = path.join(root, "invalid.md");
  await writeFile(invalid, "invalid draft");
  const app = await open(root, "Describe your idea");
  await app.send(paste("MOCK:WRITE " + invalid), filenameAtCursor(invalid));
  const result = await app.send(enter, "Retry");
  assert.doesNotMatch(result, /Check passed|Approve  A/u);
  assert.equal((await history(root)).length, 6);
  await app.send("\x1b[5~", "DIALOGUE / IDEA");
  await app.send("\x1b[6~", "was not saved");
  assert.equal((await status(root)).revision, 0);
  await app.finish("q");
});

test("installed mock drafts, final screen, portable export, occupied path and cascading reopen", async () => {
  const root = await installed();
  const app = await open(root, "Describe your idea");
  for (const [id, content] of [["idea", VALID_IDEA_EN], ["requirements", VALID_REQUIREMENTS_EN], ["tasks", VALID_TASKS_EN]]) {
    const source = path.join(root, id + ".md");
    await writeFile(source, content);
    if (id !== "idea") {
      assert.deepEqual(await history(root, id), []);
      await app.send(enter, "Continue dialogue");
      await app.send(enter, "Send");
    }
    await app.send(paste("MOCK:WRITE " + source), filenameAtCursor(source));
    await app.send(enter, "Open document");
    await app.send(enter, content.split("\n")[0]);
    await app.send(esc, "Open document");
    if (id === "idea") {
      await app.send("\x1b[Z" + enter, "Describe the changes");
      await app.send("MOCK:ASK", "MOCK:ASK▏");
      await app.send(enter, "Answer the last question");
      await app.send(esc, "Continue dialogue");
      await app.send("v", "# Idea");
      await app.send(esc, "Continue dialogue");
      await app.send(enter, "Send");
      await app.send("MOCK:REPLY yes?", "yes?▏");
      await app.send(enter, "Open document");
    }
    await app.send("a", "Confirm");
    await app.send("y", id === "tasks" ? "Export specification" : "Start stage");
  }
  await app.finish("q");
  const final = await open(root, "Export specification", { cwd: path.join(root, "docs") });
  assert.match(final.first, /All stages approved[\s\S]*TASKS.md +Tasks 1[\s\S]*Export specification +Enter/u);
  const form = await final.send(enter, "./spec▏");
  assertDestination(form, path.join(root, "spec"));
  await final.send(esc, "Export specification");
  assert.ok(!(await readdir(root)).includes("spec"));
  const folder = "моя спецификация";
  const target = path.join(root, folder);
  await final.send(enter, "./spec▏");
  assertDestination(await final.send(paste(folder), folder + "▏"), target);
  await final.send(enter + keypadEnter, "Exported revision 3");
  const files = ["AGENTS.md", "IDEA.md", "MANIFEST.json", "REQUIREMENTS.md", "TASKS.md", "TRACE.json", "validate.mjs"];
  assert.deepEqual((await readdir(target)).sort(), files);
  const bytes = () => Promise.all(files.map(name => readFile(path.join(target, name))));
  const before = await bytes();
  await final.send(enter, "Export specification");
  await final.send(enter, "./spec▏");
  assertDestination(await final.send(paste(folder), folder + "▏"), target);
  const occupied = await final.send(enter, "The folder exists");
  assert.ok(occupied.includes(folder + "▏"));
  assert.deepEqual(await bytes(), before);
  await final.send("\x15" + paste("new"), "new▏");
  await final.send(enter, "Exported revision 3");
  assert.deepEqual((await readdir(path.join(root, "new"))).sort(), files);
  await final.send(enter, "Export specification");
  await final.send("2", "Back to export");
  await final.send("r", "need approval again: Tasks");
  await final.send(esc, "Back to export");
  await final.send("R", "Reopen the Requirements stage?");
  const reopened = await final.send("y", "Open document");
  assert.ok(!reopened.includes("Export specification"));
  const { stages, currentStage } = await status(root);
  assert.equal(currentStage, "requirements");
  assert.deepEqual([stages.idea.state, stages.requirements.state, stages.tasks.state], ["approved", "draft", "locked"]);
  await final.finish("q");
  const copy = await mkdtemp(path.join(os.tmpdir(), "idea2go-portable-"));
  onTestFinished(() => removeProject(copy));
  await cp(target, copy, { recursive: true });
  assert.match(execFileSync("node", ["validate.mjs"], { cwd: copy, encoding: "utf8" }), /OK/u);
  assert.ok((await readdir(copy)).includes("traceability.html"));
}, 20000);

async function approvedProject() {
  const root = await installed();
  for (const [name, content] of [["IDEA", VALID_IDEA_EN], ["REQUIREMENTS", VALID_REQUIREMENTS_EN], ["TASKS", VALID_TASKS_EN]]) {
    await writeArtifact(root, name + ".md", content);
    cli(root, "approve");
  }
  return root;
}

test("a rejected export refreshes the current stage after a CLI reopen", async () => {
  const root = await approvedProject();
  const app = await open(root, "Export specification");
  await app.send(enter, "./spec▏");
  cli(root, "requirements", "reject");
  const refused = (await app.send(enter, "Export failed")).split("›_ Idea2Go").at(-1);
  assert.match(refused, /× 3 Tasks[\s\S]*DIALOGUE \/ REQUIREMENTS/u);
  assert.doesNotMatch(refused, /All stages approved|Export specification|\.\/spec▏/u);
  assert.ok(!(await readdir(root)).includes("spec"));
  await app.send(esc, "");
  await Bun.sleep(80);
  const locked = await app.send("3", "Approve Requirements first");
  assert.doesNotMatch(locked, /All stages approved|Export specification/u);
  await app.finish("q");
}, 10000);

test("a rejected export offers refresh or recovery when the project cannot be read", async () => {
  const root = await approvedProject();
  const app = await open(root, "Export specification");
  await app.send(enter, "./spec▏");
  const file = path.join(root, ".agents/STATUS.json");
  const original = await readFile(file);
  await writeFile(file, "{");
  const unreadable = (await app.send(enter, "Refresh")).split("›_ Idea2Go").at(-1);
  assert.match(unreadable, /IDEA2GO-STATE-003/u);
  assert.doesNotMatch(unreadable, /All stages approved|Export specification/u);
  await writeFile(file, original);
  await app.send(enter, "Export specification");
  await app.send(enter, "./spec▏");
  await writeFile(path.join(root, ".agents/TRANSACTION.json.tmp"), "interrupted");
  const pending = (await app.send(enter, "Recover the interrupted decision")).split("›_ Idea2Go").at(-1);
  assert.doesNotMatch(pending, /All stages approved|Export specification/u);
  await app.send(enter, "rolled back");
  assert.ok(!(await readdir(root)).includes("spec"));
  await app.finish("q");
}, 10000);

test("an unreadable configuration keeps the request without calling the previous agent", async () => {
  const root = await installed();
  const app = await open(root, "Describe your idea");
  const file = path.join(root, ".agents/config.json");
  const original = await readFile(file);
  await writeFile(file, "{");
  await app.send("hello", "hello▏");
  const error = await app.send(enter, "Retry");
  assert.match(error, /Malformed JSON/u);
  assert.deepEqual(await history(root), []);
  await app.send("\x1b[Z" + enter, "hello▏");
  await app.send(esc, "Retry");
  await writeFile(file, original);
  await app.send(enter, "Mock reply to: hello");
  assert.equal((await history(root)).length, 2);
  await app.finish("q");
});

test("a CLI agent change applies to the next message and retry without restarting", async () => {
  const root = await installed();
  const app = await open(root, "Describe your idea", { env: { PATH: "" } });
  cli(root, "agents", "use", "codex");
  assert.match(cli(root, "status"), /Active agent: codex/u);
  await app.send("hello", "hello▏");
  const failed = await app.send(enter, "Agent codex is not available");
  assert.match(failed, /Agent Codex CLI/u);
  assert.deepEqual(await history(root), []);
  cli(root, "agents", "use", "mock");
  const retried = await app.send(enter, "Mock reply to: hello");
  assert.match(retried.split("›_ Idea2Go").at(-1), /Agent Mock Agent/u);
  const { runs } = await readSessions(root);
  assert.equal(runs.idea.agentId, "mock");
  assert.deepEqual(runs.idea.transcript.map(t => [t.role, t.text]),
    [["user", "hello"], ["agent", "Mock reply to: hello"]]);
  await app.finish("q");
}, 10000);

test("a retry of an empty stage start preserves a separate draft after success", async () => {
  const root = await installed();
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  cli(root, "approve");
  const app = await open(root, "Start stage", { env: { PATH: "" } });
  cli(root, "agents", "use", "codex");
  await app.send(enter, "Agent codex is not available");
  await app.send("\x1b[Z" + enter, "Send");
  await app.send("unsent", "unsent▏");
  await app.send(esc, "Retry");
  assert.deepEqual(await history(root, "requirements"), []);
  cli(root, "agents", "use", "mock");
  await app.send(enter, "Mock reply to: (Continue the stage work.)");
  const turns = await history(root, "requirements");
  assert.equal(turns.length, 2);
  assert.equal(turns[0].text, "(Continue the stage work.)");
  await app.send(enter, "unsent▏");
  await app.finish(cancel);
}, 10000);

test("a running request accepts cancellation, failures keep input and an edit conflict cannot overwrite a draft", async () => {
  const root = await installed();
  const app = await open(root, "Describe your idea", {
    launcher: "/bin/sh",
    args: ["-c", 'before=$(stty -g) && ./idea2go && test "$before" = "$(stty -g)"']
  });
  await app.send("MOCK:HANG", "MOCK:HANG▏");
  await app.send(enter + keypadEnter, "Wait for the agent");
  for (let i = 0; i < 80 && !(await history(root)).length; i++) await Bun.sleep(10);
  await app.send(cancel, "Turn cancelled");
  await app.send(enter, "Wait for the agent");
  await app.send(esc, "Turn cancelled");
  assert.equal((await history(root)).length, 1);
  await app.send("\x1b[Z" + enter, "MOCK:HANG▏");
  await app.send("\x15" + paste("MOCK:FAIL"), "MOCK:FAIL▏");
  await app.send(enter, "mock agent failure");
  await app.send("\x1b[Z" + enter, "MOCK:FAIL▏");
  const unsent = "MOCK:REPLY черновик";
  await app.send("\x15" + paste(unsent), unsent + "▏");
  await app.send(esc, "Retry");
  const failed = (await history(root)).map(t => t.text);
  assert.deepEqual(failed, ["MOCK:HANG", "MOCK:FAIL"]);
  await app.send(enter, "mock agent failure");
  assert.deepEqual((await history(root)).map(t => t.text), failed);
  await app.send("\x1b[Z" + enter, unsent + "▏");
  await app.send(enter, "Continue dialogue");
  assert.deepEqual((await history(root)).map(t => t.text), [...failed, unsent, "черновик"]);
  const editor = await app.send(enter, "› ▏");
  assert.ok(!editor.includes(unsent + "▏"));
  const source = path.join(root, "draft.md");
  await writeFile(source, VALID_IDEA_EN);
  await app.send(paste("MOCK:SLOWWRITE " + source), filenameAtCursor(source));
  await app.send(enter, "Wait for the agent");
  const run = (await readSessions(root)).runs.idea;
  const draft = path.join(run.workspace, "docs/IDEA.md");
  for (let i = 0; i < 100 && !await Bun.file(draft).exists(); i++) await Bun.sleep(10);
  assert.ok(await Bun.file(draft).exists(), JSON.stringify(await history(root)));
  await writeArtifact(root, "IDEA.md", "local edit");
  const conflict = await app.send("", "Nothing was saved");
  assert.ok(!conflict.includes("✓ Check passed"));
  assert.equal(await readFile(path.join(root, "docs/IDEA.md"), "utf8"), "local edit");
  assert.ok((await app.finish(cancel)).includes("\x1b[?25h"));
}, 15000);

test("in-place cleanup leaves an offline TUI with configured settings and no model query", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-in-place-"));
  onTestFinished(() => removeProject(root));
  await copyDistribution(root);
  const args = ["--locale", "ru", "--agent", "codex", "--model", "custom", "--reasoning-effort", "high", "--web-search", "false"];
  await terminal({ root, cwd: root, args }).finish();
  assert.ok(!(await readdir(root)).includes("tui"));
  const app = await open(root, "Модель custom", { env: { PATH: "" } });
  assert.match(app.first, /Агент Codex CLI +Модель custom +Уровень усилий high/u);
  await app.send("123", "123▏");
  await app.send(enter, "./idea2go doctor");
  await app.finish(cancel);
  const config = path.join(root, ".agents/config.json");
  const settings = await readJson(config);
  settings.agents.codex = {};
  await writeFile(config, JSON.stringify(settings));
  const defaults = await open(root, "Модель По умолчанию");
  assert.ok(defaults.first.includes("Уровень усилий По умолчанию"));
  await defaults.finish(cancel);
}, 15000);

test("without an agent a user can review and approve an existing draft", async () => {
  const root = await installed("en", null);
  const empty = await open(root, "./idea2go agents use <id>");
  await empty.finish("q");
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  const app = await open(root, "Open document");
  assert.ok(!app.first.includes("Revise"));
  await app.send("a", "Confirm");
  await app.send(paste("y") + esc, "Open document");
  assert.equal((await status(root)).revision, 0);
  await app.send("a", "Confirm");
  await app.send("y", "./idea2go agents use <id>");
  assert.equal((await status(root)).revision, 1);
  cli(root, "agents", "use", "mock");
  await app.send(enter, "Start stage");
  await app.finish("q");
});
