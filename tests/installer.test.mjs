import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  assertSupportedBunRuntime,
  installToProject
} from "../installer-lib.mjs";
import { readJson, SOURCE_ROOT } from "./helpers.mjs";

async function temporaryProject() {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-installer-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function missing(target) {
  await assert.rejects(access(target), { code: "ENOENT" });
}

test("requires Bun 1.4.0 or newer", () => {
  assert.throws(
    () => assertSupportedBunRuntime(null),
    error => error.code === "IDEA2GO-INSTALL-003" && error.message.includes("Bun 1.4.0")
  );
  assert.throws(() => assertSupportedBunRuntime("1.3.9"), { code: "IDEA2GO-INSTALL-003" });
  assert.doesNotThrow(() => assertSupportedBunRuntime("1.4.0"));
  assert.doesNotThrow(() => assertSupportedBunRuntime("2.0.0"));
});

test("installs the selected model, effort, locale, and web-search policy", async () => {
  const enRoot = await temporaryProject();
  const ruRoot = await temporaryProject();
  const en = await installToProject({
    targetRoot: enRoot,
    locale: "en",
    model: "gpt-5.6-sol",
    reasoningEffort: "high",
    webSearch: true
  });
  const ru = await installToProject({
    targetRoot: ruRoot,
    locale: "ru",
    model: "gpt-5.6-luna",
    reasoningEffort: "medium",
    webSearch: false
  });

  assert.deepEqual(await readJson(path.join(enRoot, ".agents", "config.json")), {
    schemaVersion: 1,
    locale: "en",
    webSearch: {
      idea: true,
      requirements: true,
      tasks: true
    }
  });
  assert.deepEqual(await readJson(path.join(ruRoot, ".agents", "config.json")), {
    schemaVersion: 1,
    locale: "ru",
    webSearch: {
      idea: false,
      requirements: false,
      tasks: false
    }
  });
  assert.match(
    await readFile(path.join(enRoot, ".codex", "config.toml"), "utf8"),
    /^model = "gpt-5\.6-sol"\nmodel_reasoning_effort = "high"$/mu
  );
  assert.match(
    await readFile(path.join(ruRoot, ".codex", "config.toml"), "utf8"),
    /^model = "gpt-5\.6-luna"\nmodel_reasoning_effort = "medium"$/mu
  );
  assert.deepEqual(await readJson(path.join(enRoot, ".agents", "TRACE.json")), {
    schemaVersion: 1,
    links: []
  });
  assert.deepEqual(await readJson(path.join(ruRoot, ".agents", "TRACE.json")), {
    schemaVersion: 1,
    links: []
  });
  assert.deepEqual(
    Object.fromEntries(
      Object.entries((await readJson(path.join(enRoot, ".agents", "STATUS.json"))).stages)
        .map(([id, stage]) => [id, stage.artifact])
    ),
    {
      idea: "docs/IDEA.md",
      requirements: "docs/REQUIREMENTS.md",
      tasks: "docs/TASKS.md"
    }
  );

  const validator = await stat(path.join(enRoot, "Idea2Go-Validator"));
  assert.equal(validator.isFile(), true);
  assert.notEqual(validator.mode & 0o111, 0);

  const skillColors = {
    "idea2go-idea": "#7C3AED",
    "idea2go-requirements": "#2563EB",
    "idea2go-tasks": "#16A34A",
    "idea2go-approve": "#16A34A",
    "idea2go-reject": "#DC2626"
  };

  const authoringSkills = new Set([
    "idea2go-idea",
    "idea2go-requirements",
    "idea2go-tasks"
  ]);

  for (const pluginRoot of [en.pluginRoot, ru.pluginRoot]) {
    for (const [skill, brandColor] of Object.entries(skillColors)) {
      const skillText = await readFile(
        path.join(pluginRoot, "skills", skill, "SKILL.md"),
        "utf8"
      );
      const metadata = await readFile(
        path.join(pluginRoot, "skills", skill, "agents", "openai.yaml"),
        "utf8"
      );
      if (authoringSkills.has(skill)) {
        assert.match(skillText, /<!-- USER-EDITABLE:START -->/);
        assert.match(skillText, /<!-- USER-EDITABLE:END -->/);
      }
      assert.match(metadata, /allow_implicit_invocation:\s*false/);
      assert.match(metadata, new RegExp(`brand_color:\\s*"${brandColor}"`));
      await missing(path.join(pluginRoot, "skills", `${skill}-en`));
      await missing(path.join(pluginRoot, "skills", `${skill}-ru`));
    }

    for (const oldSkill of ["sdd-idea", "sdd-requirements", "sdd-tasks"]) {
      await missing(path.join(pluginRoot, "skills", oldSkill));
    }
  }

  assert.equal(
    await readFile(path.join(en.pluginRoot, "runtime", "controller.mjs"), "utf8"),
    await readFile(path.join(ru.pluginRoot, "runtime", "controller.mjs"), "utf8")
  );
  assert.equal(
    await readFile(path.join(en.pluginRoot, "workflow", "workflow.json"), "utf8"),
    await readFile(path.join(ru.pluginRoot, "workflow", "workflow.json"), "utf8")
  );
  assert.notEqual(
    await readFile(path.join(en.pluginRoot, "skills", "idea2go-idea", "SKILL.md"), "utf8"),
    await readFile(path.join(ru.pluginRoot, "skills", "idea2go-idea", "SKILL.md"), "utf8")
  );
  assert.notEqual(
    await readFile(path.join(en.pluginRoot, "templates", "idea.md"), "utf8"),
    await readFile(path.join(ru.pluginRoot, "templates", "idea.md"), "utf8")
  );
  assert.notEqual(
    await readFile(path.join(en.pluginRoot, "messages", "messages.json"), "utf8"),
    await readFile(path.join(ru.pluginRoot, "messages", "messages.json"), "utf8")
  );

  const hooks = await readJson(path.join(en.pluginRoot, "hooks", "hooks.json"));
  for (const event of ["UserPromptSubmit", "PreToolUse"]) {
    const hook = hooks.hooks[event][0].hooks[0];
    assert.match(hook.command, /^bun /u);
    assert.match(hook.commandWindows, /^bun /u);
  }

  await missing(path.join(enRoot, "docs"));
  await missing(path.join(ruRoot, "docs"));
});

test("repository Codex config selects the model and reasoning effort", async () => {
  const config = await readFile(path.join(SOURCE_ROOT, ".codex", "config.toml"), "utf8");

  assert.match(config, /^model = "gpt-5\.6-sol"$/mu);
  assert.match(config, /^model_reasoning_effort = "high"$/mu);
});

test("rejects unsupported model and reasoning selections before writing", async () => {
  const root = await temporaryProject();

  await assert.rejects(
    installToProject({
      targetRoot: root,
      locale: "en",
      model: "gpt-5.6",
      reasoningEffort: "high",
      webSearch: true
    }),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
  await assert.rejects(
    installToProject({
      targetRoot: root,
      locale: "en",
      model: "gpt-5.4",
      reasoningEffort: "max",
      webSearch: true
    }),
    error => error.code === "IDEA2GO-INSTALL-003"
  );

  await missing(path.join(root, ".agents"));
  await missing(path.join(root, ".codex"));
});

test("IDEA guidance starts from the user's free-form idea and researches context", async () => {
  const cases = [
    {
      locale: "en",
      patterns: [
        /make the first user-facing message a single request/u,
        /at least one focused Internet search/u,
        /The user, not the agent, opens this topic/u,
        /Considered Alternatives/u,
        /do not express the user's intent or create user requirements/u,
        /Critique the idea and its assumptions, not the user/u
      ]
    },
    {
      locale: "ru",
      patterns: [
        /первым пользовательским сообщением попросить/u,
        /как минимум один целевой поиск в интернете/u,
        /Пользователь открывает эту тему, не агент/u,
        /Рассмотренные варианты/u,
        /не выражают намерения пользователя и не создают его требования/u,
        /Проверять замысел и допущения, а не оценивать пользователя/u
      ]
    }
  ];

  for (const { locale, patterns } of cases) {
    const guidance = await readFile(
      path.join(SOURCE_ROOT, "locales", locale, "skills", "idea2go-idea", "SKILL.md"),
      "utf8"
    );

    for (const pattern of patterns) {
      assert.match(guidance, pattern);
    }
  }
});

test("each authoring stage follows its web-search setting", async () => {
  const cases = [
    { locale: "en", disabled: /is `false`, do not use Internet search/u },
    { locale: "ru", disabled: /равен `false`, не использовать интернет-поиск/u }
  ];

  for (const { locale, disabled } of cases) {
    for (const stage of ["idea", "requirements", "tasks"]) {
      const guidance = await readFile(
        path.join(SOURCE_ROOT, "locales", locale, "skills", `idea2go-${stage}`, "SKILL.md"),
        "utf8"
      );

      assert.match(guidance, /Read `\.agents\/config\.json`|Прочитать `\.agents\/config\.json`/u);
      assert.match(guidance, new RegExp(`webSearch\\.${stage}`, "u"));
      assert.match(guidance, disabled);
    }
  }
});

test("marketplace retains the mandatory one-service-directory source path", async () => {
  const root = await temporaryProject();
  await installToProject({ targetRoot: root, locale: "en" });
  const marketplace = await readJson(path.join(root, ".agents", "plugins", "marketplace.json"));

  assert.equal(
    marketplace.plugins[0].source.path,
    "./.agents/plugins/idea2go-workflow"
  );
  assert.equal(marketplace.plugins[0].policy.products[0], "CODEX");
});

test("a pre-existing plugin target aborts before any installation write", async () => {
  const root = await temporaryProject();
  const plugin = path.join(root, ".agents", "plugins", "idea2go-workflow");
  await mkdir(plugin, { recursive: true });
  await writeFile(path.join(plugin, "owner.txt"), "user-owned", "utf8");

  await assert.rejects(
    installToProject({ targetRoot: root, locale: "en" }),
    error => error.code === "IDEA2GO-INSTALL-001" && error.message.includes("No files were modified")
  );

  assert.equal(await readFile(path.join(plugin, "owner.txt"), "utf8"), "user-owned");
  await missing(path.join(root, ".agents", "STATUS.json"));
  await missing(path.join(root, ".agents", "TRACE.json"));
  await missing(path.join(root, ".agents", "config.json"));
});

test("complete preflight prevents partial copy when a later target conflicts", async () => {
  const root = await temporaryProject();
  const marketplace = path.join(root, ".agents", "plugins", "marketplace.json");
  await mkdir(path.dirname(marketplace), { recursive: true });
  await writeFile(marketplace, "user-owned", "utf8");

  await assert.rejects(
    installToProject({ targetRoot: root, locale: "ru" }),
    error => error.code === "IDEA2GO-INSTALL-001"
  );

  assert.equal(await readFile(marketplace, "utf8"), "user-owned");
  await missing(path.join(root, ".agents", "STATUS.json"));
  await missing(path.join(root, ".agents", "TRACE.json"));
  await missing(path.join(root, ".agents", "config.json"));
  await missing(path.join(root, ".agents", "plugins", "idea2go-workflow"));
});

test("a pre-existing Codex config aborts before any installation write", async () => {
  const root = await temporaryProject();
  const config = path.join(root, ".codex", "config.toml");
  await mkdir(path.dirname(config), { recursive: true });
  await writeFile(config, "model = \"user-owned\"\n", "utf8");

  await assert.rejects(
    installToProject({ targetRoot: root, locale: "en" }),
    error => error.code === "IDEA2GO-INSTALL-001" && error.message.includes(".codex/config.toml")
  );

  assert.equal(await readFile(config, "utf8"), "model = \"user-owned\"\n");
  await missing(path.join(root, ".agents"));
});

test("preserves unrelated files in existing .agents and .codex directories", async () => {
  const root = await temporaryProject();
  const agentsMarker = path.join(root, ".agents", "skills", "existing", "SKILL.md");
  const codexMarker = path.join(root, ".codex", "existing.txt");
  await mkdir(path.dirname(agentsMarker), { recursive: true });
  await mkdir(path.dirname(codexMarker), { recursive: true });
  await writeFile(agentsMarker, "existing", "utf8");
  await writeFile(codexMarker, "existing", "utf8");

  await installToProject({
    targetRoot: root,
    locale: "en",
    sourceRoot: SOURCE_ROOT
  });

  assert.equal(await readFile(agentsMarker, "utf8"), "existing");
  assert.equal(await readFile(codexMarker, "utf8"), "existing");
  await access(path.join(root, ".agents", "STATUS.json"));
  await access(path.join(root, ".agents", "TRACE.json"));
  await access(path.join(root, ".codex", "config.toml"));
});
