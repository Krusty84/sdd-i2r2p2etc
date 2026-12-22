/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  formatPostInstallHelp,
  parseInstallerArguments,
  parseLocaleArgument
} from "../../install.mjs";
import { copyDistribution, fakeCodexCatalog, SOURCE_ROOT } from "../helpers.mjs";
import { down, enter, terminal } from "../../tui/tests/terminal.mjs";

const INSTALL_SCRIPT = path.join(SOURCE_ROOT, "install.sh");
const BUN_INSTALLER = path.join(SOURCE_ROOT, "install.mjs");
const INSTALL_EXAMPLE = String.raw`./install.sh \
  --target /path/to/target-project \
  --locale en \
  --agent codex \
  --web-search true`;

async function executable(filePath, content) {
  await writeFile(filePath, content, "utf8");
  await chmod(filePath, 0o755);
}

function runInstaller({ cwd, env, args = [], input }) {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", [INSTALL_SCRIPT, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

function runBunInstaller({ cwd, env, args, input = "", installerPath = BUN_INSTALLER }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [installerPath, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

async function environment() {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-install-sh-test-"));
  const bin = path.join(root, "bin");
  await mkdir(bin);
  onTestFinished(() => rm(root, { recursive: true, force: true }));

  await fakeCodexCatalog(bin);

  return { root, bin };
}

async function targetEnvironment(directory = "B") {
  const { root, bin } = await environment();
  const parent = await realpath(root);
  const cwd = path.join(parent, "A");
  const target = path.join(parent, directory);
  for (const project of [cwd, target]) {
    await mkdir(project);
    await writeFile(path.join(project, "user-owned.txt"), "keep", "utf8");
  }
  return {
    cwd,
    target,
    env: {
      PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: parent,
      BUN_INSTALL: ""
    }
  };
}

async function assertUnchangedProject(project) {
  assert.deepEqual(await readdir(project), ["user-owned.txt"]);
  assert.equal(await readFile(path.join(project, "user-owned.txt"), "utf8"), "keep");
}

const TARGET_CASES = [
  { name: "absolute", relative: false },
  { name: "relative", relative: true },
  { name: "absolute with spaces", relative: false, directory: "B with spaces" },
  { name: "relative with spaces", relative: true, directory: "B with spaces" },
  { name: "default cwd", omitted: true }
];
const COMPLETE_SELECTION_ARGS = [
  "--locale", "en",
  "--agent", "mock",
  "--web-search", "false"
];

test("a terminal needs the bundle only for the zero-argument wizard", async () => {
  const { root } = await environment();
  await copyDistribution(root);
  const cwd = path.join(root, "project");
  await mkdir(cwd);
  const bundle = path.join(root, "tui", "dist", "installer.mjs");
  await rm(bundle);
  const missing = await terminal({ root, cwd }).finish("", 1);
  assert.match(missing, /installer\.mjs/u);
  assert.match(missing, /\.\/install\.sh --target \./u);
  await writeFile(bundle, 'throw new Error("broken build");');
  const broken = await terminal({ root, cwd, direct: true }).finish("", 1);
  assert.match(broken, /broken build/u);
  assert.doesNotMatch(broken, /Select language/u);
  assert.deepEqual(await readdir(cwd), []);
  await rm(bundle);
  const cli = terminal({ root, cwd, args: ["--target", "."] });
  await cli.send("", "Select language");
  await cli.send("1" + enter, "Select the AI agent");
  await cli.send("2" + enter, "Allow Internet search");
  assert.match(await cli.finish("n" + enter), /Installation complete/u);
});

for (const [args, direct, prompt, skipped] of [
  [["--locale", "ru"], false, "Выберите AI-агента", "Select language"],
  [["--agent", "codex"], true, "Select language", "Select the AI agent"]
]) {
  test(`one argument selects the CLI in a terminal: ${args[0]}`, async () => {
    const { cwd, env } = await targetEnvironment();
    const cli = terminal({ cwd, env, args, direct });
    await cli.send("", prompt);
    if (direct) {
      await cli.send("1" + enter, "Select model");
      await cli.send("0" + enter, "Allow Internet search");
    } else {
      await cli.send("2" + enter, "Разрешить интернет-поиск");
    }
    const out = await cli.finish("n" + enter);
    assert.ok(!out.includes(skipped));
    assert.doesNotMatch(out, /Choose interface language|Continue with interactive installation/u);
  });
}

test("TERM=dumb keeps the shell example and confirmation in a PTY", async () => {
  const { cwd } = await targetEnvironment();
  const cli = terminal({ cwd, env: { TERM: "dumb" } });
  await cli.send("", "Continue with interactive installation?");
  assert.match(await cli.finish("n" + enter), /Example with arguments/u);
  await assertUnchangedProject(cwd);
});

for (const args of [["--unknown", "x"], ["--target"], ["--locale", "en", "--locale", "ru"]]) {
  test(`invalid arguments in a PTY skip the wizard: ${args.join(" ")}`, async () => {
    const { cwd } = await targetEnvironment();
    const out = await terminal({ cwd, args }).finish("", 1);
    assert.match(out, /IDEA2GO-INSTALL-003/u);
    assert.doesNotMatch(out, /Choose interface language|Select language/u);
    await assertUnchangedProject(cwd);
  });
}

test("complete terminal CLI with false skips Ink, prompts and model discovery", async () => {
  const { cwd, env } = await targetEnvironment();
  const args = ["--target", ".", "--locale", "en", "--agent", "codex", "--web-search", "false"];
  const out = await terminal({ cwd, env, args }).finish();
  assert.doesNotMatch(out, /\x1b|Select |Allow Internet search|Choose interface language/u);
  assert.match(out, /Internet search: disabled/u);
  await assert.rejects(access(path.join(env.HOME, "bin", "codex.pid")), { code: "ENOENT" });
});

for (const targetCase of TARGET_CASES) {
  for (const selection of [
    { name: "non-interactive", args: COMPLETE_SELECTION_ARGS, input: "", agent: "mock" },
    { name: "one interactive setting", args: ["--locale", "en", "--agent", "mock"], input: "n\n", agent: "mock" },
    { name: "all interactive settings", args: [], input: "1\n2\nn\n", agent: "deepseek-harness" }
  ]) {
    test(`preserves ${targetCase.name} target with ${selection.name}`, async () => {
      const fixture = await targetEnvironment(targetCase.directory);
      const { cwd, target } = fixture;
      const targetArgument = targetCase.relative ? path.relative(cwd, target) : target;
      const result = await runInstaller({
        ...fixture,
        args: [
          ...(targetCase.omitted ? [] : ["--target", targetArgument]),
          ...selection.args
        ],
        input: `${targetCase.omitted && selection.args.length === 0 ? "y\n" : ""}${selection.input}`
      });
      const installed = targetCase.omitted ? cwd : target;

      assert.equal(result.code, 0, result.stderr);
      assert.ok(result.stdout.includes(`- Target project: ${installed}\n`));
      assert.equal(result.stdout.includes("Allow Internet search"), selection.input !== "");
      assert.equal(result.stdout.includes("Select language /"), selection.args.length === 0);
      assert.equal(result.stdout.includes(INSTALL_EXAMPLE), targetCase.omitted === true && selection.args.length === 0);
      await assertUnchangedProject(targetCase.omitted ? target : cwd);
      assert.deepEqual((await readdir(installed)).sort(), [
        ".agents", "Idea2Go-Validator", "idea2go", "user-owned.txt"
      ]);
      assert.equal(await readFile(path.join(installed, "user-owned.txt"), "utf8"), "keep");
      assert.deepEqual(
        JSON.parse(await readFile(path.join(installed, ".agents", "config.json"), "utf8")),
        {
          locale: "en",
          webSearch: { idea: false, requirements: false, tasks: false },
          activeAgent: selection.agent,
          agents: { [selection.agent]: {} }
        }
      );
    });
  }

  for (const input of ["", "1\n", "1\n2\n"]) {
    test(`EOF after ${input.split("\n").length - 1} answers leaves ${targetCase.name} target untouched`, async () => {
      const fixture = await targetEnvironment(targetCase.directory);
      const { cwd, target } = fixture;
      const targetArgument = targetCase.relative ? path.relative(cwd, target) : target;
      const result = await runInstaller({
        ...fixture,
        args: targetCase.omitted ? [] : ["--target", targetArgument],
        input: `${targetCase.omitted ? "y\n" : ""}${input}`
      });

      assert.equal(result.code, 1);
      assert.match(result.stderr, /IDEA2GO-INSTALL-003/u);
      assert.match(result.stderr, /Installation selection cancelled/u);
      await assertUnchangedProject(cwd);
      await assertUnchangedProject(target);
    });
  }
}

for (const [answer, input] of [["declined", "n\n"], ["blank", "\n"], ["EOF", ""]]) {
  test(`no arguments show the example and exit before setup when interactive mode is ${answer}`, async () => {
    const { root, bin } = await environment();
    const capture = path.join(root, "environment-check.txt");
    const command = '#!/bin/sh\nprintf "called\\n" > "$IDEA2GO_TEST_CAPTURE"\nexit 1\n';
    await executable(path.join(bin, "bun"), command);
    await executable(path.join(bin, "uname"), command);
    const before = await readdir(root);
    const result = await runInstaller({
      cwd: root,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, BUN_INSTALL: "", IDEA2GO_TEST_CAPTURE: capture },
      input
    });

    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(INSTALL_EXAMPLE));
    assert.ok(result.stdout.indexOf(INSTALL_EXAMPLE) < result.stdout.indexOf("Continue with interactive installation?"));
    assert.match(result.stdout, /Перейти в интерактивный режим установки\? \[y\/N\]/u);
    assert.match(result.stdout, /Interactive installation cancelled/u);
    assert.doesNotMatch(result.stdout, /Environment:|Bun:|Select language/u);
    assert.deepEqual(await readdir(root), before);
    await assert.rejects(access(capture), { code: "ENOENT" });
  });
}

test("accepts only the supported locale argument", () => {
  assert.equal(parseLocaleArgument([]), null);
  assert.equal(parseLocaleArgument(["--locale", "en"]), "en");
  assert.equal(parseLocaleArgument(["--locale", "ru"]), "ru");
  assert.throws(
    () => parseLocaleArgument(["--locale", "de"]),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
  assert.throws(
    () => parseLocaleArgument(["ru"]),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
});

test("parses validated non-interactive installer selections", () => {
  assert.deepEqual(
    parseInstallerArguments([
      "--target", "./example",
      "--locale", "ru",
      "--agent", "codex",
      "--model", "gpt-5.6-terra",
      "--reasoning-effort", "xhigh",
      "--web-search", "false"
    ]),
    {
      target: "./example",
      locale: "ru",
      agent: "codex",
      model: "gpt-5.6-terra",
      reasoningEffort: "xhigh",
      webSearch: false
    }
  );
  assert.throws(
    () => parseInstallerArguments(["--target", ""]),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
  assert.throws(
    () => parseInstallerArguments(["--model", "gpt-5.6"]),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
  assert.throws(
    () => parseInstallerArguments(["--reasoning-effort", "xhigh"]),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
  assert.throws(
    () => parseInstallerArguments(["--agent", "Bad_Name"]),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
  assert.throws(
    () => parseInstallerArguments(["--web-search", "yes"]),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
});

test("post-install help describes the workflow and commands in the selected locale", () => {
  const english = formatPostInstallHelp("en");
  const russian = formatPostInstallHelp("ru");

  for (const help of [english, russian]) {
    assert.doesNotMatch(help, /^cd /mu);
    assert.match(help, /idea2go start/u);
    assert.match(help, /idea2go approve/u);
    assert.match(help, /idea2go reject/u);
    assert.match(help, /idea2go doctor/u);
    assert.match(help, /idea2go agents use/u);
    assert.match(help, /\.\/Idea2Go-Validator/u);
    assert.match(help, /idea -> requirements -> tasks/u);
    assert.doesNotMatch(help, /\$idea2go-|\/hooks|Codex chat/u);
  }

  assert.match(english, /Installation complete/u);
  assert.match(russian, /Установка завершена/u);
  assert.match(english, /never approves or rejects anything/u);
  assert.match(russian, /агент ничего не утверждает и не отклоняет/u);
});

test("prints the localized help after a successful installation", async () => {
  const { root, bin } = await environment();
  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: ["--locale", "ru", "--agent", "mock", "--web-search", "true"]
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Файлы Idea2Go установлены в .+\./u);
  assert.match(result.stdout, /Лаунчер CLI: .*\/idea2go/u);
  assert.match(result.stdout, /Установка завершена\. Что делать дальше:/u);
  assert.doesNotMatch(result.stdout, /^cd /mu);
  assert.match(result.stdout, /STATUS\.json/u);
  assert.doesNotMatch(result.stdout, /Hooks:|\.codex/u);
  assert.match(
    result.stdout,
    /Для обычной работы не требуются режимы полного доступа или обхода разрешений\./u
  );
  assert.doesNotMatch(result.stdout, /Idea2Go files installed in/u);
  assert.doesNotMatch(result.stdout, /Normal operation does not require/u);
});

test("post-install help skips cd for an alias of the current folder", async () => {
  const { cwd, env, target } = await targetEnvironment();
  const alias = path.join(target, "alias");
  await symlink(cwd, alias);
  const result = await runInstaller({ cwd: alias, env, args: ["--target", cwd, ...COMPLETE_SELECTION_ARGS] });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes(formatPostInstallHelp("en")));
  assert.doesNotMatch(result.stdout, /^cd /mu);
});

for (const locale of ["en", "ru"]) {
  for (const mode of ["CLI", "TUI"]) {
    test(`${mode} help changes to the chosen folder before doctor (${locale})`, async () => {
      const { cwd, target, env } = await targetEnvironment("Мой проект O'Brien");
      const ru = locale === "ru";
      let output;
      if (mode === "CLI") {
        const args = ["--target", target, "--locale", locale, "--agent", "mock", "--web-search", "false"];
        const result = await runInstaller({ cwd, env, args });
        assert.equal(result.code, 0, result.stderr);
        output = result.stdout;
      } else {
        const app = terminal({ cwd, env });
        await app.send("", "Ctrl+C Cancel");
        await Bun.sleep(50);
        await app.send(ru ? down + enter : enter, ru ? "Выберите папку проекта" : "Choose project folder");
        await app.send(target, "O'Brien▏");
        await app.send(enter, "› codex");
        await app.send(enter, "test-orbit");
        await app.send(enter, ru ? "Разрешить интернет-поиск" : "Allow Internet search");
        await app.send(enter, ru ? "Проверьте параметры установки" : "Review installation settings");
        output = Bun.stripANSI(await app.finish("Y"));
      }
      const commands = output.match(/^cd .+$/gmu) ?? [];
      assert.equal(commands.length, 1);
      assert.ok(output.indexOf(ru ? "Установка завершена" : "Installation complete") >= 0);
      assert.ok(output.indexOf(commands[0]) < output.indexOf("./idea2go doctor"));
      assert.ok(output.indexOf("./idea2go doctor") < output.indexOf("./idea2go start"));
      const actual = execFileSync("/bin/sh", ["-c", commands[0] + " && pwd -P"], { cwd, encoding: "utf8" });
      assert.equal(actual.trimEnd(), target);
      await assertUnchangedProject(cwd);
    });
  }
}

test("asks for the agent, model, reasoning effort, and Internet-search permission", async () => {
  const { root, bin } = await environment();
  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: ["--locale", "ru"],
    input: "1\n1\n2\nn\n"
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Выберите AI-агента/u);
  assert.match(result.stdout, /Выберите модель/u);
  assert.match(result.stdout, /1\. Orbit \(test-orbit\) — По умолчанию/u);
  assert.match(result.stdout, /Выберите уровень рассуждения/u);
  assert.match(result.stdout, /0\. По умолчанию \(swift\)/u);
  assert.doesNotMatch(result.stdout, /secret|ocean/u);
  assert.match(result.stdout, /Разрешить интернет-поиск.+\[Y\/n\]/u);
  assert.doesNotMatch(result.stdout, /\[д\/н\]/u);
  assert.match(result.stdout, /Параметры установки:/u);
  assert.match(result.stdout, /- Агент: codex/u);
  assert.match(result.stdout, /- Модель: test-orbit/u);
  assert.match(result.stdout, /- Уровень усилий: deep/u);
  assert.match(result.stdout, /- Интернет-поиск: отключён/u);
  assert.deepEqual(
    JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8")),
    {
      locale: "ru",
      webSearch: { idea: false, requirements: false, tasks: false },
      activeAgent: "codex",
      agents: { codex: { model: "test-orbit", reasoningEffort: "deep" } }
    }
  );
  await assert.rejects(access(path.join(root, ".codex")), { code: "ENOENT" });
});

test("reports the environment after interactive opt-in and leaves selections to Bun", async () => {
  const { root, bin } = await environment();
  const capture = path.join(root, "bun-arguments.txt");
  await executable(
    path.join(bin, "bun"),
    [
      "#!/bin/sh",
      "if [ \"${1:-}\" = \"--version\" ]; then",
      "  printf '%s\\n' '1.4.0'",
      "  exit 0",
      "fi",
      "printf '%s\\n' \"$@\" > \"$IDEA2GO_TEST_CAPTURE\"",
      ""
    ].join("\n")
  );

  const result = await runInstaller({
    cwd: root,
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      BUN_INSTALL: "",
      IDEA2GO_TEST_CAPTURE: capture
    },
    input: "y\n"
  });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes(INSTALL_EXAMPLE));
  assert.ok(result.stdout.indexOf(INSTALL_EXAMPLE) < result.stdout.indexOf("Continue with interactive installation?"));
  assert.match(result.stdout, /Bun: .*bun \(1\.4\.0\)/u);
  assert.deepEqual(
    (await readFile(capture, "utf8")).trim().split("\n"),
    [path.join(SOURCE_ROOT, "install.mjs")]
  );
});

test("the shell installer forwards command-line selections and installs into --target", async () => {
  const { root, bin } = await environment();
  const target = path.join(root, "target project");
  await mkdir(target);

  const result = await runInstaller({
    cwd: root,
    env: {
      PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      BUN_INSTALL: ""
    },
    args: [
      "--target", target,
      "--locale", "en",
      "--agent", "codex",
      "--model", "gpt-5.6-luna",
      "--reasoning-effort", "max",
      "--web-search", "false"
    ],
    input: ""
  });

  assert.equal(result.code, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Select language/u);
  assert.match(result.stdout, new RegExp(`- Target project: ${target}`, "u"));
  assert.deepEqual(
    JSON.parse(await readFile(path.join(target, ".agents", "config.json"), "utf8")).agents,
    { codex: { model: "gpt-5.6-luna", reasoningEffort: "max" } }
  );
  await assert.rejects(access(path.join(root, ".agents", "config.json")), {
    code: "ENOENT"
  });
});

for (const [locale, languageChoice] of [["en", 1], ["ru", 2]]) {
  test(`agent menu excludes mock and preserves numbered selection (${locale})`, async () => {
    const { root, bin } = await environment();
    const result = await runBunInstaller({
      cwd: root, env: { PATH: bin, HOME: root },
      args: ["--locale", locale], input: "3\n1\nn\n"
    });

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(
      [...result.stdout.matchAll(/^(\d+\. [a-z-]+)(?: —.*)?$/gmu)].map(match => match[1]),
      ["1. codex", "2. deepseek-harness", "3. opencode", "4. qwen-code", "5. zcode"]
    );
    const settings = JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8"));
    assert.equal(settings.locale, locale);
    assert.equal(settings.activeAgent, "opencode");
    assert.deepEqual(settings.agents, { opencode: {} });
  });

  for (const mode of ["non-interactive", "interactive", "model argument", "effort argument"]) {
    test(`installs Codex in ${mode} mode (${locale})`, async () => {
      const { root, bin } = await environment();
      const selections = {
        "non-interactive": {
          args: ["--locale", locale, "--agent", "codex", "--model", "custom", "--reasoning-effort", "instant", "--web-search", "false"],
          input: "",
          expected: { model: "custom", reasoningEffort: "instant" }
        },
        interactive: {
          args: [], input: `y\n${languageChoice}\n1\n2\n1\nn\n`,
          expected: { model: "test-wave", reasoningEffort: "ocean" }
        },
        "model argument": {
          args: ["--agent", "codex", "--model", "custom"], input: `${languageChoice}\nn\n`,
          expected: { model: "custom" }
        },
        "effort argument": {
          args: ["--agent", "codex", "--reasoning-effort", "instant"], input: `${languageChoice}\nn\n`,
          expected: { reasoningEffort: "instant" }
        }
      };
      const result = await runInstaller({
        cwd: root,
        env: { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, BUN_INSTALL: "" },
        ...selections[mode]
      });

      assert.equal(result.code, 0, result.stderr || result.stdout);
      const settings = JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8"));
      assert.equal(settings.locale, locale);
      assert.equal(settings.activeAgent, "codex");
      assert.deepEqual(settings.agents.codex, selections[mode].expected);
      if (mode !== "interactive") {
        await assert.rejects(access(path.join(bin, "codex.pid")), { code: "ENOENT" });
      }
      assert.deepEqual(settings.webSearch, { idea: false, requirements: false, tasks: false });
    });
  }
}

for (const [name, input, expected] of [
  ["agent settings", "0\n", {}],
  ["default effort", "1\n0\n", { model: "test-orbit" }],
  ["no efforts", "3\n", { model: "test-plain" }],
  ["manual ID", "4\nmanual-model\n", { model: "manual-model" }]
]) {
  test(`Codex menu supports ${name}`, async () => {
    const { root, bin } = await environment();
    const result = await runBunInstaller({
      cwd: root, env: { PATH: bin },
      args: ["--locale", "en", "--agent", "codex"], input: input + "n\n"
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.includes("Select reasoning effort"), name === "default effort");
    const settings = JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8"));
    assert.deepEqual(settings.agents.codex, expected);
  });
}

for (const [name, command, input, expected] of [
  ["missing", null, "1\n", {}],
  ["empty", "exit 0", "2\ncustom\n", { model: "custom" }],
  ["malformed", "echo invalid", "1\n", {}],
  ["RPC error", `echo '{"id":1,"error":{"message":"failed"}}'`, "2\ncustom\n", { model: "custom" }]
]) {
  test(`installer continues when the Codex catalog is unavailable (${name})`, async () => {
    const { root, bin } = await environment();
    const cli = path.join(bin, "codex");
    if (command) await executable(cli, `#!/bin/sh\n${command}\n`);
    else await rm(cli);
    const result = await runBunInstaller({
      cwd: root, env: { PATH: bin },
      args: ["--locale", "en", "--agent", "codex"], input: input + "n\n"
    });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Could not retrieve the model list/u);
    assert.doesNotMatch(result.stdout, /Select reasoning effort/u);
    const settings = JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8"));
    assert.deepEqual(settings.agents.codex, expected);
  });
}

test("OpenCode runs models in --target and skips reasoning effort", async () => {
  const { root, bin } = await environment();
  const target = path.join(root, "other project");
  await mkdir(target);
  await executable(path.join(bin, "opencode"), `#!/bin/sh
[ "$1" = models ] && [ "$PWD" = "$TARGET" ] || exit 1
echo vendor/A#test
`);
  const result = await runBunInstaller({
    cwd: root, env: { PATH: bin, TARGET: target },
    args: ["--locale", "en", "--agent", "opencode", "--target", "other project"], input: "1\nn\n"
  });
  assert.equal(result.code, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Select reasoning effort/u);
  const settings = JSON.parse(await readFile(path.join(target, ".agents", "config.json"), "utf8"));
  assert.deepEqual(settings.agents.opencode, { model: "vendor/A#test" });
});

test("the full shell installer applies every interactive selection", async () => {
  const { root, bin } = await environment();
  const result = await runInstaller({
    cwd: root,
    env: {
      PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      BUN_INSTALL: ""
    },
    input: "y\n2\n2\nn\n"
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Select language \/ Выберите язык/u);
  assert.match(result.stdout, /Разрешить интернет-поиск.+\[Y\/n\]/u);
  assert.doesNotMatch(result.stdout, /Введите Y или n\./u);
  assert.match(result.stdout, /- Язык: ru/u);
  assert.match(result.stdout, /- Агент: deepseek-harness/u);
  assert.match(result.stdout, /- Модель: \(по умолчанию агента\)/u);
  assert.match(result.stdout, /- Интернет-поиск: отключён/u);
  assert.deepEqual(
    JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8")),
    {
      locale: "ru",
      webSearch: { idea: false, requirements: false, tasks: false },
      activeAgent: "deepseek-harness",
      agents: { "deepseek-harness": {} }
    }
  );
  assert.match(
    await readFile(path.join(root, ".agents", "idea2go", "instructions", "idea.md"), "utf8"),
    /# Idea2Go IDEA/u
  );
});

test("help still points to the project when cleanup removes the launch folder", async () => {
  const { root } = await environment();
  await copyDistribution(root);
  const cwd = path.join(root, "tui");
  const result = await runBunInstaller({
    cwd, installerPath: path.join(root, "install.mjs"), args: ["--target", "..", ...COMPLETE_SELECTION_ARGS]
  });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes(formatPostInstallHelp("en", await realpath(root))));
  await assert.rejects(access(cwd), { code: "ENOENT" });
});

test("an in-place copied distribution leaves only the installed kit and locale", async () => {
  const { root, bin } = await environment();
  await copyDistribution(root);
  await writeFile(path.join(root, "user-owned.txt"), "keep", "utf8");

  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: ["--locale", "ru", "--agent", "mock", "--web-search", "false"],
    installerPath: path.join(root, "install.mjs")
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Удалено неизменённых файлов дистрибутива: \d+\./u);

  for (const removed of [
    "tests", "common", "locales", "core", "cli", "orchestrator", "adapters", "schemas", "docs", "tui",
    "install.mjs", "install.sh", "installer-lib.mjs", "update-manifest.mjs", "package.json"
  ]) {
    await assert.rejects(access(path.join(root, removed)), { code: "ENOENT" }, removed);
  }

  assert.equal(await readFile(path.join(root, "user-owned.txt"), "utf8"), "keep");
  await access(path.join(root, "README.md"));
  await access(path.join(root, "LICENSE"));
  await access(path.join(root, "distribution-manifest.json"));

  await assert.rejects(access(path.join(root, ".agents", "plugins")), { code: "ENOENT" });
  await assert.rejects(access(path.join(root, ".codex")), { code: "ENOENT" });
  await access(path.join(root, "idea2go"));
  const instructionsRoot = path.join(root, ".agents", "idea2go", "instructions");
  assert.deepEqual((await readdir(instructionsRoot)).sort(), ["idea.md", "requirements.md", "tasks.md"]);
  assert.match(
    await readFile(path.join(instructionsRoot, "idea.md"), "utf8"),
    /Idea2Go stage context/u
  );
});

test("an in-place conflict keeps distribution sources", async () => {
  const { root, bin } = await environment();
  await copyDistribution(root);
  await mkdir(path.join(root, ".agents"));
  await writeFile(path.join(root, ".agents", "sessions.json"), "user-owned");

  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: ["--locale", "en", "--agent", "mock", "--web-search", "true"],
    installerPath: path.join(root, "install.mjs")
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /IDEA2GO-INSTALL-001/u);
  assert.doesNotMatch(result.stdout, /distribution files removed/u);
  for (const retained of ["tests", "common", "locales", "core", "adapters", "install.mjs", "install.sh"]) {
    await access(path.join(root, retained));
  }
  assert.equal(await readFile(path.join(root, ".agents", "sessions.json"), "utf8"), "user-owned");
});

test("in-place cleanup reports preserved user content", async () => {
  const { root, bin } = await environment();
  await copyDistribution(root);
  const preserved = {
    "tests/user.test.mjs": "// user test\n",
    "common/user.txt": "user common file",
    "locales/user.txt": "user locale file",
    "docs/user.md": "# User documentation\n",
    "package.json": "{\"private\":true}\n"
  };
  for (const [relative, content] of Object.entries(preserved)) {
    await writeFile(path.join(root, relative), content);
  }
  const manifest = await readFile(path.join(root, "distribution-manifest.json"));
  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: COMPLETE_SELECTION_ARGS,
    installerPath: path.join(root, "install.mjs")
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Unchanged distribution files removed: \d+\./u);
  assert.match(result.stdout, /distribution paths kept: 5\./u);
  for (const [relative, content] of Object.entries(preserved)) {
    assert.equal(await readFile(path.join(root, relative), "utf8"), content);
  }
  assert.deepEqual(await readFile(path.join(root, "distribution-manifest.json")), manifest);
  await assert.rejects(access(path.join(root, "install.mjs")), { code: "ENOENT" });
});

for (const manifestCase of ["missing", "invalid"]) {
  test(`a ${manifestCase} manifest skips cleanup without failing installation`, async () => {
    const { root, bin } = await environment();
    await copyDistribution(root);
    const manifestPath = path.join(root, "distribution-manifest.json");
    if (manifestCase === "missing") {
      await rm(manifestPath);
    } else {
      await writeFile(manifestPath, "{invalid");
    }
    const result = await runBunInstaller({
      cwd: root,
      env: { PATH: `${bin}:/usr/bin:/bin` },
      args: COMPLETE_SELECTION_ARGS,
      installerPath: path.join(root, "install.mjs")
    });

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Installation complete/u);
    assert.match(result.stderr, /Cleanup warning: Distribution cleanup skipped: distribution-manifest.json/u);
    assert.doesNotMatch(result.stdout, /distribution files removed/u);
    for (const relative of ["tests", "common", "locales", "package.json", "install.mjs"]) {
      await access(path.join(root, relative));
    }
    await access(path.join(root, ".agents", "idea2go", "core", "workflow", "controller.mjs"));
    if (manifestCase === "missing") {
      await assert.rejects(access(manifestPath), { code: "ENOENT" });
    } else {
      assert.equal(await readFile(manifestPath, "utf8"), "{invalid");
    }
  });
}

test("Y is the default Internet-search answer in English", async () => {
  const { root, bin } = await environment();
  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: ["--locale", "en"],
    input: "2\n\n"
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Allow Internet search.+\[Y\/n\]/u);
  assert.deepEqual(
    JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8")).webSearch,
    { idea: true, requirements: true, tasks: true }
  );
});

test("asks before installing a missing Bun and stops when declined", async () => {
  const { root, bin } = await environment();
  const result = await runInstaller({
    cwd: root,
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      BUN_INSTALL: ""
    },
    input: "y\nn\n"
  });

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Bun: not found/u);
  assert.match(result.stdout, /Bun is required\. Install it now\? \[y\/N\]/u);
  assert.match(result.stdout, /Bun installation cancelled\./u);
});

test("the shell installer succeeds with no Codex executable in PATH", async () => {
  const { root, bin } = await environment();
  await rm(path.join(bin, "codex"));
  await executable(path.join(bin, "bun"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\"'\"'")}' "$@"\n`);
  const result = await runInstaller({ cwd: root, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, BUN_INSTALL: "" }, args: COMPLETE_SELECTION_ARGS, input: "" });
  assert.equal(result.code, 0, result.stderr);
  await access(path.join(root, "idea2go"));
  assert.doesNotMatch(result.stdout + result.stderr, /registration|Codex CLI is required/u);
});
