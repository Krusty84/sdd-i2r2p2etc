/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  formatPostInstallHelp,
  parseInstallerArguments,
  parseLocaleArgument
} from "../install.mjs";
import { copyDistribution, SOURCE_ROOT } from "./helpers.mjs";
import { MODEL_OPTIONS } from "../installer-lib.mjs";

const INSTALL_SCRIPT = path.join(SOURCE_ROOT, "install.sh");
const BUN_INSTALLER = path.join(SOURCE_ROOT, "install.mjs");
const INSTALL_EXAMPLE = String.raw`./install.sh \
  --target /path/to/target-project \
  --locale en \
  --model gpt-5.6-sol \
  --reasoning-effort high \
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

  await executable(
    path.join(bin, "codex"),
    "#!/bin/sh\nprintf '%s\\n' 'codex-cli test'\n"
  );

  return { root, bin };
}

async function targetEnvironment(directory = "B") {
  const { root, bin } = await environment();
  const parent = await realpath(root);
  const cwd = path.join(parent, "A");
  const target = path.join(parent, directory);
  const capture = path.join(parent, "codex-calls.txt");
  for (const project of [cwd, target]) {
    await mkdir(project);
    await writeFile(path.join(project, "user-owned.txt"), "keep", "utf8");
  }
  await executable(path.join(bin, "codex"), [
    "#!/bin/sh",
    "printf '%s\\n' \"$PWD\" \"$@\" >> \"$IDEA2GO_TEST_CAPTURE\"",
    ""
  ].join("\n"));
  return {
    cwd,
    target,
    capture,
    env: {
      PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: parent,
      BUN_INSTALL: "",
      IDEA2GO_TEST_CAPTURE: capture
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
  "--model", "gpt-5.6-sol",
  "--reasoning-effort", "high",
  "--web-search", "false"
];

for (const targetCase of TARGET_CASES) {
  for (const selection of [
    { name: "non-interactive", args: COMPLETE_SELECTION_ARGS, input: "" },
    { name: "one interactive setting", args: COMPLETE_SELECTION_ARGS.slice(0, -2), input: "n\n" },
    { name: "all interactive settings", args: [], input: "1\n1\n3\nn\n" }
  ]) {
    test(`preserves ${targetCase.name} target with ${selection.name}`, async () => {
      const fixture = await targetEnvironment(targetCase.directory);
      const { cwd, target, capture } = fixture;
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
        ".agents", ".codex", "Idea2Go-Validator", "user-owned.txt"
      ]);
      assert.equal(await readFile(path.join(installed, "user-owned.txt"), "utf8"), "keep");
      assert.match(
        await readFile(path.join(installed, ".codex", "config.toml"), "utf8"),
        /^model = "gpt-5\.6-sol"\nmodel_reasoning_effort = "high"$/mu
      );
      assert.deepEqual(
        JSON.parse(await readFile(path.join(installed, ".agents", "config.json"), "utf8")),
        {
          schemaVersion: 1,
          locale: "en",
          webSearch: { idea: false, requirements: false, tasks: false }
        }
      );
      await assert.rejects(access(capture), { code: "ENOENT" });
    });
  }

  for (const input of ["", "1\n", "1\n1\n", "1\n1\n3\n"]) {
    test(`EOF after ${input.split("\n").length - 1} answers leaves ${targetCase.name} target untouched`, async () => {
      const fixture = await targetEnvironment(targetCase.directory);
      const { cwd, target, capture } = fixture;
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
      await assert.rejects(access(capture), { code: "ENOENT" });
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
      "--model", "gpt-5.6-terra",
      "--reasoning-effort", "xhigh",
      "--web-search", "false"
    ]),
    {
      target: "./example",
      locale: "ru",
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
    () => parseInstallerArguments([
      "--model", "gpt-5.4",
      "--reasoning-effort", "max"
    ]),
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
    assert.match(help, /\/hooks/u);
    assert.doesNotMatch(help, /idea2go status/u);
    assert.match(help, /STATUS\.json/u);
    assert.match(help, /\.\/Idea2Go-Validator/u);
    assert.match(help, /\$idea2go-idea/u);
    assert.match(help, /\$idea2go-requirements/u);
    assert.match(help, /\$idea2go-tasks/u);
    assert.match(help, /\$idea2go-approve/u);
    assert.match(help, /\$idea2go-reject/u);
    assert.doesNotMatch(help, /idea2go review <stage>/u);
    assert.doesNotMatch(help, /idea2go approve <stage>/u);
    assert.doesNotMatch(help, /idea2go reject <stage>/u);
    assert.match(help, /idea -> requirements -> tasks/u);
  }

  assert.match(english, /Installation complete/u);
  assert.match(russian, /Установка завершена/u);
  assert.match(english, /Codex chat.*separate message.*not.*terminal/isu);
  assert.match(russian, /чат Codex.*отдельным сообщением.*не.*терминал/isu);
  assert.match(english, /\$idea2go-approve.*\$idea2go-reject/su);
  assert.match(russian, /\$idea2go-approve.*\$idea2go-reject/su);
});

test("prints the localized help after a successful installation", async () => {
  const { root, bin } = await environment();
  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: [
      "--locale", "ru",
      "--model", "gpt-5.6-sol",
      "--reasoning-effort", "high",
      "--web-search", "true"
    ]
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Файлы Idea2Go установлены в .+\./u);
  assert.match(result.stdout, /Hooks: .*\.codex\/hooks\.json/u);
  assert.match(result.stdout, /Установка завершена\. Что делать дальше:/u);
  assert.doesNotMatch(result.stdout, /idea2go status/u);
  assert.match(result.stdout, /STATUS\.json/u);
  assert.match(result.stdout, /\$idea2go-reject/u);
  assert.match(
    result.stdout,
    /Для обычной работы не требуются danger-full-access или обход разрешений\./u
  );
  assert.doesNotMatch(result.stdout, /Idea2Go files installed in/u);
  assert.doesNotMatch(result.stdout, /Codex registration completed/u);
  assert.doesNotMatch(result.stdout, /Normal operation does not require/u);
});

test("asks for model, reasoning effort, and Internet-search permission", async () => {
  const { root, bin } = await environment();
  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: ["--locale", "ru"],
    input: "2\n3\nn\n"
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Выберите модель Codex/u);
  assert.match(result.stdout, /Выберите уровень усилий/u);
  assert.match(result.stdout, /Разрешить интернет-поиск.+\[Y\/n\]/u);
  assert.doesNotMatch(result.stdout, /\[д\/н\]/u);
  assert.match(result.stdout, /Параметры установки:/u);
  assert.match(result.stdout, /- Модель: gpt-5\.6-terra/u);
  assert.match(result.stdout, /- Уровень усилий: high/u);
  assert.match(result.stdout, /- Интернет-поиск: отключён/u);
  assert.match(
    await readFile(path.join(root, ".codex", "config.toml"), "utf8"),
    /^model = "gpt-5\.6-terra"\nmodel_reasoning_effort = "high"$/mu
  );
  assert.deepEqual(
    JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8")),
    {
      schemaVersion: 1,
      locale: "ru",
      webSearch: {
        idea: false,
        requirements: false,
        tasks: false
      }
    }
  );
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
  assert.doesNotMatch(result.stdout, /Codex: /u);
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
      "--model", "gpt-5.6-luna",
      "--reasoning-effort", "max",
      "--web-search", "false"
    ],
    input: ""
  });

  assert.equal(result.code, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Select language/u);
  assert.match(result.stdout, new RegExp(`- Target project: ${target}`, "u"));
  assert.match(
    await readFile(path.join(target, ".codex", "config.toml"), "utf8"),
    /^model = "gpt-5\.6-luna"\nmodel_reasoning_effort = "max"$/mu
  );
  await assert.rejects(access(path.join(root, ".agents", "config.json")), {
    code: "ENOENT"
  });
});

for (const [locale, languageChoice] of [["en", 1], ["ru", 2]]) {
  for (const mode of ["non-interactive", "interactive", "model argument", "effort argument"]) {
    test(`installs gpt-6-astra in ${mode} mode (${locale})`, async () => {
      const { root, bin } = await environment();
      const modelChoice = MODEL_OPTIONS.findIndex(option => option.id === "gpt-6-astra") + 1;
      const ultraChoice = MODEL_OPTIONS.filter(option => option.reasoningEfforts.includes("ultra"))
        .findIndex(option => option.id === "gpt-6-astra") + 1;
      const selections = {
        "non-interactive": {
          args: ["--locale", locale, "--model", "gpt-6-astra", "--reasoning-effort", "high", "--web-search", "false"], input: ""
        },
        "interactive": { args: [], input: `y\n${languageChoice}\n${modelChoice}\n3\nn\n` },
        "model argument": { args: ["--model", "gpt-6-astra"], input: `${languageChoice}\n3\nn\n` },
        "effort argument": { args: ["--reasoning-effort", "ultra"], input: `${languageChoice}\n${ultraChoice}\nn\n` }
      };
      const result = await runInstaller({
        cwd: root,
        env: { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, BUN_INSTALL: "" },
        ...selections[mode]
      });

      assert.equal(result.code, 0, result.stderr || result.stdout);
      const config = Bun.TOML.parse(await readFile(path.join(root, ".codex", "config.toml"), "utf8"));
      assert.equal(config.model, "gpt-6-astra");
      assert.equal(config.model_reasoning_effort, mode === "effort argument" ? "ultra" : "high");
      const settings = JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8"));
      assert.equal(settings.locale, locale);
      assert.deepEqual(settings.webSearch, { idea: false, requirements: false, tasks: false });
    });
  }
}

test("the full shell installer applies every interactive selection", async () => {
  const { root, bin } = await environment();
  const result = await runInstaller({
    cwd: root,
    env: {
      PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      BUN_INSTALL: ""
    },
    input: "y\n2\n2\n3\nn\n"
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Select language \/ Выберите язык/u);
  assert.match(result.stdout, /Разрешить интернет-поиск.+\[Y\/n\]/u);
  assert.doesNotMatch(result.stdout, /Введите Y или n\./u);
  assert.match(result.stdout, /- Язык: ru/u);
  assert.match(result.stdout, /- Модель: gpt-5\.6-terra/u);
  assert.match(result.stdout, /- Уровень усилий: high/u);
  assert.match(result.stdout, /- Интернет-поиск: отключён/u);
  assert.match(
    await readFile(path.join(root, ".codex", "config.toml"), "utf8"),
    /^model = "gpt-5\.6-terra"\nmodel_reasoning_effort = "high"$/mu
  );
  assert.deepEqual(
    JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8")),
    {
      schemaVersion: 1,
      locale: "ru",
      webSearch: {
        idea: false,
        requirements: false,
        tasks: false
      }
    }
  );
  assert.match(
    await readFile(
      path.join(
        root,
        ".agents",
        "skills",
        "idea2go-idea",
        "SKILL.md"
      ),
      "utf8"
    ),
    /Прочитать `\.agents\/STATUS\.json`/u
  );
});

test("an in-place copied distribution leaves only the installed locale and Codex layout", async () => {
  const { root, bin } = await environment();
  await copyDistribution(root);
  await writeFile(path.join(root, "user-owned.txt"), "keep", "utf8");

  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: [
      "--locale", "ru",
      "--model", "gpt-5.6-terra",
      "--reasoning-effort", "xhigh",
      "--web-search", "false"
    ],
    installerPath: path.join(root, "install.mjs")
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Удалено неизменённых файлов дистрибутива: \d+\./u);

  for (const removed of [
    "tests",
    "common",
    "locales",
    "install.mjs",
    "install.sh",
    "installer-lib.mjs",
    "update-manifest.mjs",
    "package.json",
    "ARCHITECTURE.md",
    "HOW_TO_ADD_A_NEW_STAGE.md"
  ]) {
    await assert.rejects(access(path.join(root, removed)), { code: "ENOENT" });
  }

  assert.equal(await readFile(path.join(root, "user-owned.txt"), "utf8"), "keep");
  await access(path.join(root, "README.md"));
  await access(path.join(root, "LICENSE"));
  await access(path.join(root, "distribution-manifest.json"));

  await assert.rejects(access(path.join(root, ".agents", "plugins")), { code: "ENOENT" });
  await access(path.join(root, ".codex", "hooks.json"));

  const expectedSkills = [
    "idea2go-approve",
    "idea2go-idea",
    "idea2go-reject",
    "idea2go-requirements",
    "idea2go-tasks"
  ];
  const skillsRoot = path.join(root, ".agents", "skills");
  assert.deepEqual((await readdir(skillsRoot)).sort(), expectedSkills);
  for (const skill of expectedSkills) {
    await access(path.join(skillsRoot, skill, "SKILL.md"));
    await access(path.join(skillsRoot, skill, "agents", "openai.yaml"));
  }
  assert.match(
    await readFile(path.join(skillsRoot, "idea2go-idea", "SKILL.md"), "utf8"),
    /Прочитать `\.agents\/STATUS\.json`/u
  );
  assert.match(
    await readFile(path.join(root, ".codex", "config.toml"), "utf8"),
    /^model = "gpt-5\.6-terra"\nmodel_reasoning_effort = "xhigh"$/mu
  );
});

test("an in-place conflict keeps distribution sources", async () => {
  const { root, bin } = await environment();
  await copyDistribution(root);
  await writeFile(path.join(root, ".codex", "hooks.json"), "user-owned");

  const result = await runBunInstaller({
    cwd: root,
    env: { PATH: `${bin}:/usr/bin:/bin` },
    args: [
      "--locale", "en",
      "--model", "gpt-5.6-sol",
      "--reasoning-effort", "high",
      "--web-search", "true"
    ],
    installerPath: path.join(root, "install.mjs")
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /IDEA2GO-INSTALL-001/u);
  assert.doesNotMatch(result.stdout, /distribution files removed/u);
  for (const retained of ["tests", "common", "locales", "install.mjs", "install.sh"]) {
    await access(path.join(root, retained));
  }
});

test("in-place cleanup reports preserved user content", async () => {
  const { root, bin } = await environment();
  await copyDistribution(root);
  const preserved = {
    "tests/user.test.mjs": "// user test\n",
    "common/user.txt": "user common file",
    "locales/user.txt": "user locale file",
    "package.json": "{\"private\":true}\n",
    "ARCHITECTURE.md": "# User architecture\n",
    "HOW_TO_ADD_A_NEW_STAGE.md": "# User documentation\n"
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
  assert.match(result.stdout, /distribution paths kept: 6\./u);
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
    assert.doesNotMatch(result.stdout, /Codex registration/u);
    assert.match(result.stdout, /Installation complete/u);
    assert.match(result.stderr, /Cleanup warning: Distribution cleanup skipped: distribution-manifest.json/u);
    assert.doesNotMatch(result.stdout, /distribution files removed/u);
    for (const relative of ["tests", "common", "locales", "package.json", "install.mjs"]) {
      await access(path.join(root, relative));
    }
    await access(path.join(root, ".agents", "idea2go", "runtime", "controller.mjs"));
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
    input: "1\n1\n\n"
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Allow Internet search.+\[Y\/n\]/u);
  assert.deepEqual(
    JSON.parse(await readFile(path.join(root, ".agents", "config.json"), "utf8"))
      .webSearch,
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
  await access(path.join(root, ".codex", "hooks.json"));
  assert.doesNotMatch(result.stdout + result.stderr, /registration|Codex CLI is required/u);
});
