/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import {
  assertSupportedBunRuntime,
  cleanupCopiedDistribution,
  distributionFileHash,
  preflightInstallation,
  validateDistributionManifest,
  installToProject
} from "../../installer-lib.mjs";
import { copyDistribution, readJson, SOURCE_ROOT } from "../helpers.mjs";
import { updateDistributionManifest } from "../../update-manifest.mjs";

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

test("installs the selected agent, locale, and web-search policy", async () => {
  const enRoot = await temporaryProject();
  const ruRoot = await temporaryProject();
  const en = await installToProject({
    targetRoot: enRoot,
    locale: "en",
    agentId: "codex",
    agentConfig: { model: "gpt-5.6-sol", reasoningEffort: "high" },
    webSearch: true
  });
  const ru = await installToProject({
    targetRoot: ruRoot,
    locale: "ru",
    agentId: "mock",
    agentConfig: {},
    webSearch: false
  });

  assert.deepEqual(await readJson(path.join(enRoot, ".agents", "config.json")), {
    locale: "en",
    webSearch: { idea: true, requirements: true, tasks: true },
    activeAgent: "codex",
    agents: { codex: { model: "gpt-5.6-sol", reasoningEffort: "high" } }
  });
  assert.deepEqual(await readJson(path.join(ruRoot, ".agents", "config.json")), {
    locale: "ru",
    webSearch: { idea: false, requirements: false, tasks: false },
    activeAgent: "mock",
    agents: { mock: {} }
  });
  // No agent-specific files are installed outside .agents; the kit never
  // writes the agent's own configuration directories.
  await missing(path.join(enRoot, ".codex"));
  await missing(path.join(ruRoot, ".codex"));
  assert.deepEqual(await readJson(path.join(enRoot, ".agents", "TRACE.json")), {
    revision: 0,
    links: []
  });
  assert.deepEqual(await readJson(path.join(ruRoot, ".agents", "TRACE.json")), {
    revision: 0,
    links: []
  });
  const status = await readJson(path.join(enRoot, ".agents", "STATUS.json"));
  const workflow = await readJson(path.join(en.resourceRoot, "core", "workflow", "workflow.json"));
  assert.deepEqual(Object.keys(status).sort(), ["currentStage", "revision", "stages"]);
  assert.deepEqual(Object.keys(workflow).sort(), ["stages", "states"]);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(status.stages)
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
  const launcher = await stat(en.cliPath);
  assert.equal(launcher.isFile(), true);
  assert.notEqual(launcher.mode & 0o111, 0);
  const launcherScript = await readFile(en.cliPath, "utf8");
  assert.match(launcherScript, /^#!\/bin\/sh\n/u);
  assert.ok(launcherScript.includes(path.join(".agents", "idea2go", "cli", "idea2go.mjs")));
  assert.ok(launcherScript.includes(process.execPath));
  assert.doesNotMatch(launcherScript, /\.idea2go-install-/u);

  for (const [result, locale] of [[en, "en"], [ru, "ru"]]) {
    const instructionsRoot = path.join(result.resourceRoot, "instructions");
    assert.deepEqual((await readdir(instructionsRoot)).sort(), ["idea.md", "requirements.md", "tasks.md"]);
    for (const stage of ["idea", "requirements", "tasks"]) {
      const guidance = await readFile(path.join(instructionsRoot, `${stage}.md`), "utf8");
      assert.match(guidance, /<!-- USER-EDITABLE:START -->/);
      assert.match(guidance, /<!-- USER-EDITABLE:END -->/);
      assert.doesNotMatch(guidance, /\$idea2go-|\.agents\/STATUS\.json|Codex/u);
      // Only the selected locale is installed.
      await missing(path.join(result.resourceRoot, "instructions", `${stage}-${locale === "en" ? "ru" : "en"}.md`));
    }
  }

  assert.equal(
    await readFile(path.join(en.resourceRoot, "core", "workflow", "controller.mjs"), "utf8"),
    await readFile(path.join(ru.resourceRoot, "core", "workflow", "controller.mjs"), "utf8")
  );
  assert.equal(
    await readFile(path.join(en.resourceRoot, "core", "workflow", "workflow.json"), "utf8"),
    await readFile(path.join(ru.resourceRoot, "core", "workflow", "workflow.json"), "utf8")
  );
  assert.notEqual(
    await readFile(path.join(en.resourceRoot, "instructions", "idea.md"), "utf8"),
    await readFile(path.join(ru.resourceRoot, "instructions", "idea.md"), "utf8")
  );
  assert.notEqual(
    await readFile(path.join(en.resourceRoot, "templates", "idea.md"), "utf8"),
    await readFile(path.join(ru.resourceRoot, "templates", "idea.md"), "utf8")
  );
  assert.notEqual(
    await readFile(path.join(en.resourceRoot, "messages", "messages.json"), "utf8"),
    await readFile(path.join(ru.resourceRoot, "messages", "messages.json"), "utf8")
  );

  await missing(path.join(enRoot, "docs"));
  await missing(path.join(ruRoot, "docs"));
  await missing(path.join(enRoot, ".agents", "skills"));
});

test("repository adapter manifests declare no forbidden agent", async () => {
  for (const agent of (await readdir(path.join(SOURCE_ROOT, "adapters"))).sort()) {
    try {
      await stat(path.join(SOURCE_ROOT, "adapters", agent, "manifest.json"));
    } catch {
      continue;
    }
    const manifest = await readJson(path.join(SOURCE_ROOT, "adapters", agent, "manifest.json"));
    assert.notEqual(manifest.id, "claude", "the forbidden agent must not ship an adapter");
  }
});

test("rejects unsupported agent selections before writing", async () => {
  const root = await temporaryProject();

  await assert.rejects(
    installToProject({
      targetRoot: root,
      locale: "en",
      agentId: "unknown-agent",
      webSearch: true
    }),
    error => error.code === "IDEA2GO-INSTALL-003"
  );
  await assert.rejects(
    installToProject({
      targetRoot: root,
      locale: "en",
      agentId: "codex",
      agentConfig: { reasoningEffort: 1 },
      webSearch: true
    }),
    error => error.code === "IDEA2GO-AGENT-004"
  );

  await missing(path.join(root, ".agents"));
});

test("IDEA guidance retains research and user-intent boundaries", async () => {
  const cases = [
    {
      locale: "en",
      patterns: [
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
      path.join(SOURCE_ROOT, "locales", locale, "instructions", "idea.md"),
      "utf8"
    );

    for (const pattern of patterns) {
      assert.match(guidance, pattern);
    }
  }
});

test("each authoring stage follows the stage's Internet-search policy", async () => {
  const cases = [
    { locale: "en", disabled: /policy is disabled, do not use Internet search during this stage/u },
    { locale: "ru", disabled: /политика интернет-поиска этапа запрещает поиск, не использовать его на этом этапе/u }
  ];

  for (const { locale, disabled } of cases) {
    for (const stage of ["idea", "requirements", "tasks"]) {
      const guidance = await readFile(
        path.join(SOURCE_ROOT, "locales", locale, "instructions", `${stage}.md`),
        "utf8"
      );

      assert.match(guidance, /\[Idea2Go stage context\]/u);
      assert.match(guidance, disabled);
      // The instructions never reference agent-specific mechanics.
      assert.doesNotMatch(guidance, /Codex|\$idea2go-|\.agents\/STATUS\.json/u);
    }
  }
});

test("installs only the agent-independent runtime kit without agent files", async () => {
  const root = await temporaryProject();
  const result = await installToProject({
    targetRoot: root, locale: "en", agentId: "mock", agentConfig: {}, webSearch: true
  });
  assert.equal(result.marketplacePath, undefined);
  assert.equal(result.resourceRoot, path.join(result.targetRoot, ".agents", "idea2go"));
  assert.deepEqual((await readdir(result.resourceRoot)).sort(),
    ["adapters", "cli", "core", "defaults", "instructions", "messages", "orchestrator", "schemas", "templates", "tui"]);
  const tui = path.join(result.resourceRoot, "tui");
  assert.deepEqual(await readdir(tui), ["dist"]);
  assert.deepEqual((await readdir(path.join(tui, "dist"))).sort(), ["orchestrator.mjs", "validator.mjs"]);
  assert.deepEqual((await readdir(path.join(result.resourceRoot, "adapters"))).sort(),
    ["cli-shared.mjs", "codex", "contract.mjs", "deepseek-harness", "mock", "opencode", "qwen-code", "registry.mjs", "zcode"]);
  await missing(path.join(root, ".agents", "plugins"));
  await missing(path.join(root, ".codex"));
});

test("preflight rejects a file as the project folder", async () => {
  const file = path.join(await temporaryProject(), "file");
  await writeFile(file, "keep");
  await assert.rejects(preflightInstallation(file), { code: "IDEA2GO-INSTALL-002" });
  assert.equal(await readFile(file, "utf8"), "keep");
});

test("a pre-existing plugin target aborts before any installation write", async () => {
  const root = await temporaryProject();
  const plugin = path.join(root, ".agents", "plugins", "idea2go-workflow");
  await mkdir(plugin, { recursive: true });
  await writeFile(path.join(plugin, "owner.txt"), "user-owned", "utf8");

  await assert.rejects(
    installToProject({ targetRoot: root, locale: "en" }),
    error => error.code === "IDEA2GO-INSTALL-007" && error.message.includes("No files were modified")
  );

  assert.equal(await readFile(path.join(plugin, "owner.txt"), "utf8"), "user-owned");
  await missing(path.join(root, ".agents", "STATUS.json"));
  await missing(path.join(root, ".agents", "TRACE.json"));
  await missing(path.join(root, ".agents", "config.json"));
});

test("complete preflight prevents partial copy when a later target conflicts", async () => {
  const root = await temporaryProject();
  const launcherPath = path.join(root, "idea2go");
  await writeFile(launcherPath, "user-owned", "utf8");

  await assert.rejects(
    installToProject({ targetRoot: root, locale: "ru", agentId: "mock", agentConfig: {} }),
    error => error.code === "IDEA2GO-INSTALL-001"
  );

  assert.equal(await readFile(launcherPath, "utf8"), "user-owned");
  await missing(path.join(root, ".agents", "STATUS.json"));
  await missing(path.join(root, ".agents", "TRACE.json"));
  await missing(path.join(root, ".agents", "config.json"));
  await missing(path.join(root, ".agents", "plugins", "idea2go-workflow"));
});

test("a pre-existing sessions file aborts before any installation write", async () => {
  const root = await temporaryProject();
  const sessions = path.join(root, ".agents", "sessions.json");
  await mkdir(path.dirname(sessions), { recursive: true });
  await writeFile(sessions, "{}", "utf8");

  await assert.rejects(
    installToProject({ targetRoot: root, locale: "en", agentId: "mock", agentConfig: {} }),
    error => error.code === "IDEA2GO-INSTALL-001" && error.message.includes(".agents/sessions.json")
  );

  assert.equal(await readFile(sessions, "utf8"), "{}");
  await missing(path.join(root, ".agents", "idea2go"));
});

test("preserves unrelated files in existing .agents and agent directories", async () => {
  const root = await temporaryProject();
  const agentsMarker = path.join(root, ".agents", "notes.txt");
  const codexMarker = path.join(root, ".codex", "existing.txt");
  await mkdir(path.dirname(agentsMarker), { recursive: true });
  await mkdir(path.dirname(codexMarker), { recursive: true });
  await writeFile(agentsMarker, "existing", "utf8");
  await writeFile(codexMarker, "existing", "utf8");

  await installToProject({
    targetRoot: root,
    locale: "en",
    agentId: "mock",
    agentConfig: {},
    sourceRoot: SOURCE_ROOT
  });

  assert.equal(await readFile(agentsMarker, "utf8"), "existing");
  assert.equal(await readFile(codexMarker, "utf8"), "existing");
  await access(path.join(root, ".agents", "STATUS.json"));
  await access(path.join(root, ".agents", "TRACE.json"));
});

const hash = content => createHash("sha256").update(content).digest("hex");
const referenceEntry = { path: "tests/package.test.mjs", sha256: hash("package file") };

async function cleanupFixture() {
  const root = await temporaryProject();
  await mkdir(path.join(root, "tests"));
  await writeFile(path.join(root, referenceEntry.path), "package file");
  await writeFile(path.join(root, "distribution-manifest.json"), JSON.stringify({
    files: [referenceEntry]
  }));
  return root;
}

test("cleanup removes matching files and empty distribution directories, retaining unknown content", async () => {
  const root = await cleanupFixture();
  const manifestPath = path.join(root, "distribution-manifest.json");
  const manifest = await readFile(manifestPath);
  await mkdir(path.join(root, "common", "user-empty-directory"), { recursive: true });
  await writeFile(path.join(root, "common", "user.txt"), "keep");
  const result = await cleanupCopiedDistribution(root, { sourceRoot: root });

  assert.deepEqual(result, {
    removed: [referenceEntry.path],
    preserved: ["common"],
    warnings: []
  });
  await missing(path.join(root, "tests"));
  assert.equal(await readFile(path.join(root, "common", "user.txt"), "utf8"), "keep");
  await access(path.join(root, "common", "user-empty-directory"));
  assert.deepEqual(await readFile(manifestPath), manifest);
});

test("the distribution ships the wizard without dependencies and cleanup protects local edits", async () => {
  const root = await temporaryProject();
  await copyDistribution(root);
  const manifest = await readJson(path.join(root, "distribution-manifest.json"));
  const bundle = "tui/dist/installer.mjs";
  const orchestrator = "tui/dist/orchestrator.mjs";
  const validator = "tui/dist/validator.mjs";
  assert.ok(manifest.files.some(entry => entry.path === bundle));
  assert.ok(manifest.files.some(entry => entry.path === orchestrator));
  assert.ok(manifest.files.some(entry => entry.path === validator));
  assert.ok(!manifest.files.some(entry => entry.path.startsWith("tui/node_modules/")));
  await missing(path.join(root, "tui", "node_modules"));
  const { runWizard } = await import(path.join(root, bundle));
  assert.equal(typeof runWizard, "function");
  assert.equal(typeof (await import(path.join(root, validator))).runValidator, "function");
  await writeFile(path.join(root, "tui", "build.mjs"), "edited");
  await writeFile(path.join(root, "tui", "dist", "other"), "unknown");
  const result = await cleanupCopiedDistribution(root, { sourceRoot: root });
  assert.ok(result.removed.includes(bundle));
  assert.ok(result.removed.includes(orchestrator));
  assert.ok(result.removed.includes(validator));
  await missing(path.join(root, validator));
  await missing(path.join(root, bundle));
  assert.equal(await readFile(path.join(root, "tui", "build.mjs"), "utf8"), "edited");
  assert.equal(await readFile(path.join(root, "tui", "dist", "other"), "utf8"), "unknown");
});

test("cleanup preserves a modified manifest-listed file and its directory", async () => {
  const root = await cleanupFixture();
  await writeFile(path.join(root, referenceEntry.path), "user edit");
  const result = await cleanupCopiedDistribution(root, { sourceRoot: root });
  assert.deepEqual(result, { removed: [], preserved: [referenceEntry.path], warnings: [] });
  assert.equal(await readFile(path.join(root, referenceEntry.path), "utf8"), "user edit");
});

test("cleanup ignores files already absent and keeps unknown empty directories", async () => {
  const root = await cleanupFixture();
  await rm(path.join(root, referenceEntry.path));
  await mkdir(path.join(root, "tests", "user-empty"));
  assert.deepEqual(await cleanupCopiedDistribution(root, { sourceRoot: root }), {
    removed: [], preserved: ["tests/user-empty"], warnings: []
  });
  await access(path.join(root, "tests", "user-empty"));
});

test("cleanup never deletes a directory in place of a listed regular file", async () => {
  const root = await cleanupFixture();
  await rm(path.join(root, referenceEntry.path));
  await mkdir(path.join(root, referenceEntry.path));
  assert.deepEqual(await cleanupCopiedDistribution(root, { sourceRoot: root }), {
    removed: [], preserved: [referenceEntry.path], warnings: []
  });
  await access(path.join(root, referenceEntry.path));
});

for (const kind of ["file", "dangling file", "parent directory", "nested parent directory"]) {
  test("cleanup keeps a " + kind + " symlink and its external target", async () => {
    const root = await cleanupFixture();
    const outside = await temporaryProject();
    const externalFile = path.join(outside, "package.test.mjs");
    await writeFile(externalFile, "package file");
    let relative = referenceEntry.path;
    if (kind === "parent directory") {
      await rm(path.join(root, "tests"), { recursive: true });
      relative = "tests";
      await symlink(outside, path.join(root, relative));
    } else if (kind === "nested parent directory") {
      relative = "tests/nested";
      await symlink(outside, path.join(root, relative));
      await writeFile(path.join(root, "distribution-manifest.json"), JSON.stringify({
        files: [referenceEntry, { ...referenceEntry, path: relative + "/package.test.mjs" }]
      }));
    } else {
      await rm(path.join(root, relative));
      await symlink(kind === "file" ? externalFile : path.join(outside, "absent"), path.join(root, relative));
    }

    const result = await cleanupCopiedDistribution(root, { sourceRoot: root });
    assert.ok(result.preserved.includes(relative));
    assert.equal((await lstat(path.join(root, relative))).isSymbolicLink(), true);
    assert.equal(await readFile(externalFile, "utf8"), "package file");
    assert.deepEqual(await readdir(outside), ["package.test.mjs"]);
  });
}

test("cleanup keeps special files without opening them", async () => {
  const root = await cleanupFixture();
  await rm(path.join(root, referenceEntry.path));
  execFileSync("mkfifo", [path.join(root, referenceEntry.path)]);
  assert.deepEqual(await cleanupCopiedDistribution(root, { sourceRoot: root }), {
    removed: [], preserved: [referenceEntry.path], warnings: []
  });
  assert.equal((await lstat(path.join(root, referenceEntry.path))).isFIFO(), true);
});

const invalidManifests = [
  ["malformed JSON", "{"],
  ["null", "null"],
  ["array", "[]"],
  ["missing files array", {}],
  ["non-array files", { files: {} }],
  ["extra top-level field", { files: [referenceEntry], extra: true }],
  ["duplicate paths", { files: [referenceEntry, referenceEntry] }],
  ...[
    ["bad hash", { path: "common/file", sha256: "invalid" }],
    ["non-string hash", { path: "common/file", sha256: 123 }],
    ["extra entry field", { ...referenceEntry, extra: true }],
    ["null entry", null],
    ["missing path", { sha256: referenceEntry.sha256 }],
    ["parent used as file", { ...referenceEntry, path: "tests/package.test.mjs/child" }],
    ...[
      "../outside.txt", "tests/../../outside.txt", "common/../package.json",
      "/tmp/outside.txt", "C:/outside.txt", "C:\\outside.txt", "\\\\server\\share\\file",
      "tests\\..\\outside.txt", "tests//file", "./package.json", "tests/./file",
      "tests/file/", "tests/file\0tail", "tests", "common-other/file",
      "package.json/child", ".agents/STATUS.json", ".codex/config.toml",
      ".git/config", "README.md", "LICENSE", "distribution-manifest.json"
    ].map(relative => ["unsafe path " + JSON.stringify(relative), { ...referenceEntry, path: relative }])
  ].map(([name, entry]) => [name, { files: [referenceEntry, entry] }])
];

for (const [name, manifest] of invalidManifests) {
  test("cleanup validates the whole manifest before deletion: " + name, async () => {
    const root = await cleanupFixture();
    const raw = typeof manifest === "string" ? manifest : JSON.stringify(manifest);
    await writeFile(path.join(root, "distribution-manifest.json"), raw);
    const result = await cleanupCopiedDistribution(root, { sourceRoot: root });

    assert.deepEqual(result.removed, []);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /cleanup skipped/u);
    assert.equal(await readFile(path.join(root, referenceEntry.path), "utf8"), "package file");
    assert.equal(await readFile(path.join(root, "distribution-manifest.json"), "utf8"), raw);
  });
}

for (const kind of ["missing", "symlink", "directory"]) {
  test("cleanup skips a " + kind + " manifest", async () => {
    const root = await cleanupFixture();
    const outside = await temporaryProject();
    const externalManifest = path.join(outside, "reference.json");
    await rename(path.join(root, "distribution-manifest.json"), externalManifest);
    const reference = await readFile(externalManifest);
    if (kind === "symlink") {
      await symlink(externalManifest, path.join(root, "distribution-manifest.json"));
    } else if (kind === "directory") {
      await mkdir(path.join(root, "distribution-manifest.json"));
    }
    const result = await cleanupCopiedDistribution(root, { sourceRoot: root });

    assert.deepEqual(result.removed, []);
    assert.equal(result.warnings.length, 1);
    assert.equal(await readFile(path.join(root, referenceEntry.path), "utf8"), "package file");
    assert.deepEqual(await readFile(externalManifest), reference);
  });
}

test("external-project cleanup leaves both source and target untouched", async () => {
  const sourceRoot = await cleanupFixture();
  const targetRoot = await cleanupFixture();
  assert.deepEqual(await cleanupCopiedDistribution(targetRoot, { sourceRoot }), {
    removed: [], preserved: [], warnings: []
  });
  for (const root of [sourceRoot, targetRoot]) {
    assert.equal(await readFile(path.join(root, referenceEntry.path), "utf8"), "package file");
  }
});

test("manifest:update includes only tracked regular distribution files with current content", async () => {
  const root = await temporaryProject();
  const git = args => execFileSync("git", args, { cwd: root });
  git(["init", "--quiet"]);
  for (const name of ["package.json", "installer-lib.mjs", "update-manifest.mjs", "distribution.mjs"]) {
    await cp(path.join(SOURCE_ROOT, name), path.join(root, name));
  }
  await mkdir(path.join(root, "common"));
  await mkdir(path.join(root, ".agents"));
  await writeFile(path.join(root, "common", "tracked file.txt"), "original");
  await writeFile(path.join(root, "README.md"), "keep");
  await writeFile(path.join(root, ".agents", "user.txt"), "keep");
  await symlink("tracked file.txt", path.join(root, "common", "link"));
  git(["add", "."]);
  await writeFile(path.join(root, "common", "untracked.txt"), "untracked");
  await writeFile(path.join(root, "common", "tracked file.txt"), "current content");
  execFileSync(process.execPath, ["run", "manifest:update"], { cwd: root, stdio: "pipe" });
  const manifestPath = path.join(root, "distribution-manifest.json");
  const first = await readFile(manifestPath);
  const manifest = validateDistributionManifest(JSON.parse(first));

  assert.deepEqual(Object.keys(manifest), ["files"]);
  assert.deepEqual(manifest.files.map(entry => entry.path), [
    "common/tracked file.txt", "distribution.mjs", "installer-lib.mjs", "package.json", "update-manifest.mjs"
  ]);
  assert.equal(manifest.files[0].sha256, hash("current content"));
  git(["add", "distribution-manifest.json"]);
  await updateDistributionManifest(root);
  assert.deepEqual(await readFile(manifestPath), first);
  await assert.rejects(updateDistributionManifest(path.join(root, "common")), /repository root/u);

  await rm(path.join(root, "common", "tracked file.txt"));
  await symlink("untracked.txt", path.join(root, "common", "tracked file.txt"));
  await assert.rejects(updateDistributionManifest(root), /not a regular file/u);
  assert.deepEqual(await readFile(manifestPath), first);
  await rm(path.join(root, "common", "tracked file.txt"));
  await assert.rejects(updateDistributionManifest(root), /missing/u);
  assert.deepEqual(await readFile(manifestPath), first);
});

test("checked-in distribution manifest matches the final distribution content", async () => {
  const manifest = validateDistributionManifest(await readJson(
    path.join(SOURCE_ROOT, "distribution-manifest.json")
  ));
  assert.ok(manifest.files.length > 0);
  assert.ok(manifest.files.every(entry => !/marketplace\.json|\.codex-plugin/u.test(entry.path)));
  for (const entry of manifest.files) {
    assert.equal(await distributionFileHash(SOURCE_ROOT, entry.path), entry.sha256, entry.path);
  }
});
