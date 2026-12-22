/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";
import { copyDistribution, fakeCodexCatalog, readJson } from "../../tests/helpers.mjs";
import { choices, messages, nextPage } from "../installer/wizard.mjs";
import { cancel, down, enter, esc, terminal, up } from "./terminal.mjs";

async function project() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "idea2go-wizard-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function start(options) {
  const app = terminal(options);
  const first = await app.send("", "Ctrl+C Cancel");
  assert.doesNotMatch(first, /Continue with interactive installation|Example with arguments/u);
  assert.match(first, /Step 1 \/ 5[\s\S]+Choose interface language[\s\S]+› English\s+Русский/u);
  // Ink enables raw input in an effect after printing the first frame.
  await Bun.sleep(50);
  return app;
}

test("both translations have the same non-empty keys", () => {
  assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.ru).sort());
  for (const locale of Object.values(messages)) {
    assert.ok(Object.values(locale).every(text => text.trim()));
  }
});

test("Russian system locale starts in English, Esc cancels and restores the cursor", async () => {
  const cwd = await project();
  const app = await start({ cwd });
  const out = await app.finish(esc);
  assert.match(out, /Installation cancelled/u);
  assert.ok(out.includes("\x1b[?25h"));
  assert.deepEqual(await readdir(cwd), []);
});

test("language changes keep the folder, preflight errors allow correction, Ctrl+C cancels", async () => {
  const cwd = await project();
  const app = await start({ cwd, direct: true });
  assert.ok((await app.send(down + enter, "Выберите папку проекта")).includes(cwd));
  await app.send("нет", "нет▏");
  await app.send(enter, "ENOENT");
  await app.send(esc, "Выберите язык интерфейса");
  await app.send(up + enter, "нет▏");
  await app.send(".", "› .▏");
  const agents = await app.send(enter, "Choose an AI agent");
  assert.doesNotMatch(agents, /mock/u);
  assert.match(agents, /› codex — not detected[\s\S]*\.\/idea2go doctor/u);
  const out = await app.finish(cancel);
  assert.match(out, /Installation cancelled/u);
  assert.doesNotMatch(out, /Installation complete|^cd /mu);
  assert.ok(out.includes("\x1b[?25h"));
  assert.deepEqual(await readdir(cwd), []);
});

test("fresh Codex catalog, nested backtracking and explicit confirmation match CLI output", async () => {
  const root = await project();
  const cwd = await project();
  const other = await project();
  const bin = await project();
  await fakeCodexCatalog(bin);
  await copyDistribution(root);
  const env = { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` };
  const app = await start({ root, cwd, env });
  await app.send(enter, "Choose project folder");
  await app.send(enter, "codex — available");
  const menu = await app.send(enter, "Orbit (test-orbit)");
  assert.match(menu, /test-wave/u);
  assert.doesNotMatch(menu, /secret/u);
  await app.send(down + enter, "Default (swift)");
  await app.send(down + down + enter, "Allow Internet search");
  await app.send(esc, "› deep");
  await app.send(esc, "› Orbit");
  await app.send(enter, "› deep");
  await app.send(enter, "Allow Internet search");
  const review = await app.send(down + enter, "Internet search: disabled");
  assert.match(review, /Step 5 \/ 5[\s\S]+Model: test-orbit[\s\S]+Reasoning effort: deep/u);
  await app.send(enter + esc, "› Disable for all stages");
  await app.send(enter, "Review installation settings");
  assert.deepEqual(await readdir(cwd), []);
  const out = await app.finish("YY");
  assert.equal(out.split("Installation complete.").length, 2);
  assert.ok(out.includes("./idea2go doctor"));
  assert.ok(out.includes("\x1b[?25h"));

  const args = ["--locale", "en", "--agent", "codex", "--model", "test-orbit",
    "--reasoning-effort", "deep", "--web-search", "false"];
  await terminal({ root, cwd: other, args }).finish();
  const config = dir => readJson(path.join(dir, ".agents", "config.json"));
  assert.deepEqual(await config(cwd), await config(other));
  const files = dir => readdir(dir, { recursive: true }).then(list => list.sort());
  assert.deepEqual(await files(cwd), await files(other));
  for (const file of ["idea2go", "Idea2Go-Validator"]) {
    const mode = async dir => (await stat(path.join(dir, file))).mode & 0o777;
    assert.equal(await mode(cwd), await mode(other));
    assert.ok((await mode(cwd)) & 0o111);
  }
});

test("manual ID, agent change, skipped model screen and Russian in-place cleanup", async () => {
  const cwd = await project();
  await copyDistribution(cwd);
  await writeFile(path.join(cwd, "tui", "build.mjs"), "edited");
  await writeFile(path.join(cwd, "tui", "mine"), "unknown");
  const app = await start({ root: cwd, cwd });
  await app.send(down + enter, "Выберите папку проекта");
  await app.send(enter, "Выберите ИИ-агента");
  await app.send(enter, "Список моделей недоступен");
  await app.send(down + enter, "Введите идентификатор модели");
  await app.send(enter, "непустой");
  await app.send("custom-id", "custom-id▏");
  await app.send(enter, "Разрешить интернет-поиск");
  await app.send(enter, "Модель: custom-id");
  await app.send(esc, "Разрешить интернет-поиск");
  await app.send(esc, "custom-id▏");
  await app.send(esc, "Выберите модель");
  await app.send(esc, "Выберите ИИ-агента");
  await app.send(down + enter, "Разрешить интернет-поиск");
  await app.send(esc, "› deepseek-harness");
  await app.send(enter, "Разрешить интернет-поиск");
  const review = await app.send(enter, "неизменённые файлы");
  assert.doesNotMatch(review, /custom-id/u);
  assert.match(review, /Язык проекта: Русский/u);
  const out = await app.finish("д");
  assert.match(out, /Установка завершена/u);
  assert.match(out, /Сохранено изменённых/u);
  assert.deepEqual(await readJson(path.join(cwd, ".agents", "config.json")), {
    locale: "ru", activeAgent: "deepseek-harness", agents: { "deepseek-harness": {} },
    webSearch: { idea: true, requirements: true, tasks: true }
  });
  assert.deepEqual((await readdir(path.join(cwd, "tui"))).sort(), ["build.mjs", "mine"]);
});

test("a late conflict fails once without success or cleanup", async () => {
  const cwd = await project();
  const app = await start({ cwd });
  await app.send(enter, "Choose project folder");
  await app.send(enter, "Choose an AI agent");
  await app.send(down + enter, "Allow Internet search");
  await app.send(enter, "Review installation settings");
  await writeFile(path.join(cwd, "idea2go"), "user-owned");
  const out = await app.finish("y", 1);
  assert.match(out, /IDEA2GO-INSTALL-001/u);
  assert.doesNotMatch(out, /Installation complete|files installed|^cd /mu);
  assert.ok(out.includes("\x1b[?25h"));
  assert.deepEqual(await readdir(cwd), ["idea2go"]);
  assert.equal(await readFile(path.join(cwd, "idea2go"), "utf8"), "user-owned");
});

test("changing folders refreshes a scrolling catalog in the new project", async () => {
  const cwd = await project();
  const target = path.join(cwd, "Мой проект");
  await mkdir(target);
  const bin = await project();
  await writeFile(path.join(bin, "opencode"), `#!/bin/sh
if [ "$1" = --version ]; then echo test; exit; fi
if [ "$PWD" = "$TARGET" ]; then echo vendor/new; exit; fi
for i in $(seq 1 32); do echo vendor/old-$i; done
`, { mode: 0o755 });
  const app = await start({ cwd, direct: true, env: { PATH: `${bin}:/bin:/usr/bin`, TARGET: target } });
  await app.send(enter, "Choose project folder");
  await app.send(enter, "› opencode — available");
  await app.send(enter, "vendor/old-1");
  const last = await app.send(up, "34 / 34");
  assert.match(last, /› Enter a model ID/u);
  assert.doesNotMatch(last, /old-1\s/u);
  await app.send(esc, "Choose an AI agent");
  await app.send(esc, "Choose project folder");
  await app.send(target, "Мой проект▏");
  await app.send(enter, "› opencode");
  const menu = await app.send(enter, "vendor/new");
  assert.doesNotMatch(menu, /vendor\/old/u);
  await app.send(down + enter, "Allow Internet search");
  await app.send(enter, "Model: vendor/new");
  await app.finish(cancel);
  assert.deepEqual(await readdir(target), []);
});

test("the first available agent is selected until the user chooses another", async () => {
  const cwd = await project();
  const bin = await project();
  await fakeCodexCatalog(bin);
  await writeFile(path.join(bin, "opencode"), "#!/bin/sh\necho test\n", { mode: 0o755 });
  const env = { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` };
  const app = await start({ cwd, env });
  await app.send(enter, "Choose project folder");
  const agents = await app.send(enter, "› codex — available");
  assert.match(agents, /opencode — available/u);
  assert.doesNotMatch(agents, /mock/u);
  await app.send(down + enter, "Allow Internet search");
  await app.send(esc, "› deepseek-harness — not detected");
  await app.send(esc, "Choose project folder");
  await app.send(await project(), "▏");
  await app.send(enter, "› deepseek-harness — not detected");
  await app.finish(cancel);
});

async function slowOpenCode() {
  const cwd = await project();
  const bin = await project();
  const executable = path.join(bin, "opencode");
  await writeFile(executable, `#!/bin/sh
if [ "$1" = --version ]; then echo test; exit; fi
[ "$1" = models ] || exit 1
if [ -f "$0.pid" ]; then echo vendor/retry; exit; fi
echo $$ > "$0.pid"
exec sleep 30
`, { mode: 0o755 });
  const app = await start({ cwd, direct: true, env: { PATH: `${bin}:/bin:/usr/bin` } });
  await app.send(enter, "Choose project folder");
  await app.send(enter, "› opencode — available");
  await app.send(enter, "Loading models");
  let pid;
  for (let i = 0; i < 200 && !pid; i++) {
    await Bun.sleep(10);
    pid = Number(await readFile(executable + ".pid", "utf8").catch(() => ""));
  }
  assert.ok(pid > 1);
  process.kill(pid, 0);
  return { app, cwd, pid };
}

test("Ctrl+C stops OpenCode and exits the installer within two seconds", async () => {
  const { app, cwd, pid } = await slowOpenCode();
  const start = performance.now();
  const out = await app.finish(cancel);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 2000, `Cancellation took ${elapsed} ms`);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.match(out, /Installation cancelled/u);
  assert.doesNotMatch(out, /Installation complete/u);
  assert.deepEqual(await readdir(cwd), []);
});

test("Esc stops the active catalog and allows a fresh request", async () => {
  const { app, cwd, pid } = await slowOpenCode();
  const menu = await app.send(esc, "› opencode — available");
  assert.doesNotMatch(menu, /Choose a model/u);
  await app.send(enter, "vendor/retry");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await app.send(down + enter, "Allow Internet search");
  await app.send(enter, "Model: vendor/retry");
  const out = await app.finish(cancel);
  assert.doesNotMatch(out, /Model list unavailable/u);
  assert.deepEqual(await readdir(cwd), []);
});

test("a ten-second OpenCode timeout keeps manual entry and agent settings", async () => {
  const { app, pid } = await slowOpenCode();
  const start = performance.now();
  const menu = await app.send("", "Model list unavailable", 13000);
  assert.ok(performance.now() - start >= 9500);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.match(menu, /› Use agent settings[\s\S]+Enter a model ID/u);
  await app.finish(cancel);
}, 16000);

test("the entire project path is accessible in a 24-row review", async () => {
  const cwd = await project();
  const folder = ("a".repeat(128) + "/").repeat(7) + "last-folder";
  const target = path.join(cwd, folder);
  await mkdir(target, { recursive: true });
  const app = await start({ cwd });
  await app.send(enter, "Choose project folder");
  await app.send(folder, "last-folder▏");
  await app.send(enter, "Choose an AI agent");
  await app.send(down + enter, "Allow Internet search");
  const first = await app.send(enter, "↑ ↓ Scroll");
  const width = 80 - 2 * 2; // PTY columns minus the two side margins
  const pathBlock = frame => frame.split("Review installation settings").at(-1)
    .split("Project language:")[0]
    .split(/\r?\n/u)
    .filter(line => line.trim().length > 0)
    .map(line => {
      const row = line.slice(2);
      return row + " ".repeat(Math.max(0, width - Bun.stringWidth(row)));
    })
    .join("").trimEnd();
  const startPath = pathBlock(first);
  assert.ok(startPath.startsWith(`Project folder: ${cwd}/aaaa`), first);
  assert.doesNotMatch(startPath, /last-folder/u);
  const limit = Math.ceil(Bun.stringWidth("Project folder: " + target) / width);
  let last;
  for (let step = 0; step < limit; step++) {
    last = await app.send(down, "↑ ↓ Scroll");
    if (pathBlock(last).endsWith("/last-folder") && last.includes("Internet search: allowed")) break;
  }
  assert.ok(pathBlock(last).endsWith("/last-folder"), last);
  assert.ok(last.includes("Internet search: allowed"), last);
  await app.finish(cancel);
});

test("agent settings and manual entry survive empty, failed and timed-out catalogs", async () => {
  for (const result of [[], null, new Error("timeout")]) {
    const adapter = {
      getCapabilities: async () => ({ modelSelection: true }),
      getModelOptions: async () => {
        if (result instanceof Error) throw result;
        return result;
      }
    };
    const state = { registry: { get: () => adapter }, target: "/project" };
    const step = await nextPage("agent", state, () => {});
    assert.equal(step.next, "model");
    assert.deepEqual(step.models, []);
    assert.deepEqual(choices("model", step, messages.en).map(([, label]) => label),
      ["Use agent settings", "Enter a model ID"]);
  }
});

test("reasoning effort requires support from both the adapter and the selected model", async () => {
  for (const [reasoningEffort, reasoningEfforts] of [[false, ["test"]], [true, []]]) {
    const state = {
      model: "custom", models: [{ id: "custom", reasoningEfforts }],
      capabilities: { reasoningEffort }, effort: "stale"
    };
    const step = await nextPage("model", state);
    assert.deepEqual(step, { next: "search", effort: null });
  }
});
