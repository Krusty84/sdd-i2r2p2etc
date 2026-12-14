/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

const SOURCE_ROOT = import.meta.dir;
export const MODEL_OPTIONS = [
  {
    id: "gpt-5.6-sol",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  },
  {
    id: "gpt-5.6-terra",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  },
  {
    id: "gpt-5.6-luna",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
  },
  { id: "gpt-5.5", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.4", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.4-mini", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  {
    id: "gpt-5.3-codex-spark",
    reasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gpt-6-astra",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  },
];
export const SKILL_NAMES = ["idea", "requirements", "tasks", "approve", "reject"]
  .map((stage) => `idea2go-${stage}`);
const OWNED_TARGETS = [
  ".agents/STATUS.json",
  ".agents/STATUS.json.tmp",
  ".agents/STATUS.json.lock",
  ".agents/TRANSACTION.json",
  ".agents/TRANSACTION.json.tmp",
  ".agents/STATUS",
  ".agents/TRACE.json",
  ".agents/TRACE.json.tmp",
  ".agents/config.json",
  ".agents/idea2go",
  ...SKILL_NAMES.map((name) => `.agents/skills/${name}`),
  ".codex/hooks.json",
  ".codex/config.toml",
  ".codex/config.toml.idea2go-source",
  "Idea2Go-Validator",
];
const DISTRIBUTION_DIRECTORIES = ["tests", "common", "locales"];
const DISTRIBUTION_FILES = [
  "install.mjs",
  "install.sh",
  "installer-lib.mjs",
  "update-manifest.mjs",
  "package.json",
  "ARCHITECTURE.md",
  "HOW_TO_ADD_A_NEW_STAGE.md",
];
export const DISTRIBUTION_MANIFEST = "distribution-manifest.json";

export function isDistributionPath(relative) {
  if (typeof relative !== "string" || /[\\:\x00-\x1f\x7f]/u.test(relative)) {
    return false;
  }
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    return false;
  }
  return DISTRIBUTION_FILES.includes(relative) ||
    (parts.length > 1 && DISTRIBUTION_DIRECTORIES.includes(parts[0]));
}

export function validateDistributionManifest(manifest) {
  if (
    !manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
    Object.keys(manifest).length !== 2 || manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.files)
  ) {
    throw new Error("expected schemaVersion: 1 and a files array");
  }
  const paths = new Set();
  for (const entry of manifest.files) {
    if (
      !entry || typeof entry !== "object" || Array.isArray(entry) ||
      Object.keys(entry).length !== 2 || !isDistributionPath(entry.path) ||
      typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256)
    ) {
      throw new Error("each file must have an allowed relative path and a lowercase SHA-256 hash");
    }
    if (paths.has(entry.path)) {
      throw new Error(`duplicate path: ${entry.path}`);
    }
    paths.add(entry.path);
  }
  for (const relative of paths) {
    for (let parent = path.posix.dirname(relative); parent !== "."; parent = path.posix.dirname(parent)) {
      if (paths.has(parent)) {
        throw new Error(`file also used as a parent directory: ${relative}`);
      }
    }
  }
  return manifest;
}

// Inspect each parent before accessing a child; lstat never follows a link.
async function distributionPathStat(root, relative) {
  let current = root;
  for (const part of relative.split("/")) {
    const parent = await exists(current);
    if (!parent) {
      return null;
    }
    if (!parent.isDirectory() || parent.isSymbolicLink()) {
      throw new Error(`parent is not a real directory: ${current}`);
    }
    current = path.join(current, part);
  }
  return exists(current);
}

async function readDistributionFile(root, relative) {
  const stat = await distributionPathStat(root, relative);
  if (!stat?.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${relative} is missing or is not a regular file`);
  }
  const file = await open(path.join(root, relative), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await file.stat()).isFile()) {
      throw new Error(`${relative} is not a regular file`);
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
}

export async function distributionFileHash(root, relative) {
  return createHash("sha256").update(await readDistributionFile(root, relative)).digest("hex");
}

export class InstallError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "InstallError";
    this.code = code;
  }
}

export function assertSupportedBunRuntime(version = process.versions.bun) {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version ?? "");
  const major = Number(match?.[1] ?? 0);
  const minor = Number(match?.[2] ?? 0);

  if (!match || major < 1 || (major === 1 && minor < 4)) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      "Bun 1.4.0 or newer is required.",
    );
  }
}

export function validateInstallationSelections({
  locale,
  model,
  reasoningEffort,
  webSearch,
}) {
  if (!new Set(["en", "ru"]).has(locale)) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      `Unsupported locale: ${locale}`,
    );
  }

  const modelOption = MODEL_OPTIONS.find((option) => option.id === model);
  if (!modelOption) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      `Unsupported model: ${model}`,
    );
  }
  if (!modelOption.reasoningEfforts.includes(reasoningEffort)) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      `Unsupported reasoning effort for ${model}: ${reasoningEffort}`,
    );
  }
  if (typeof webSearch !== "boolean") {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      "Web-search permission must be true or false.",
    );
  }
}

function formatCodexConfig(model, reasoningEffort) {
  return [
    "# Relevant model IDs available to ChatGPT-account users in Codex:",
    "# gpt-6-astra, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5, gpt-5.4,",
    "# gpt-5.4-mini, gpt-5.3-codex-spark",
    `model = "${model}"`,
    `model_reasoning_effort = "${reasoningEffort}"`,
    "",
  ].join("\n");
}

async function exists(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      return null;
    }
    throw error;
  }
}

async function assertSafeParent(target, label) {
  const stat = await exists(target);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new InstallError(
      "IDEA2GO-INSTALL-002",
      `${label} must be a real directory when it already exists: ${target}`,
    );
  }
}

export async function preflightInstallation(
  targetRoot,
  { ignoredTargets = [] } = {},
) {
  const root = await realpath(targetRoot);
  const conflicts = [];
  const ignored = new Set(ignoredTargets);

  await assertSafeParent(path.join(root, ".agents"), ".agents");
  const legacyPlugins = path.join(root, ".agents", "plugins");
  if (await exists(path.join(legacyPlugins, "idea2go-workflow"))) {
    throw new InstallError(
      "IDEA2GO-INSTALL-007",
      "An old local Idea2Go plugin installation was found. Automatic migration is not supported. " +
      "No files were modified. Preserve STATUS, TRACE and documents, disable the old Idea2Go plugin " +
      "in the Codex profile you use, and follow the manual transition instructions in README.md. " +
      "Do not enable old and new hooks together: one command could run twice.",
    );
  }
  await assertSafeParent(path.join(root, ".agents", "skills"), ".agents/skills");
  await assertSafeParent(path.join(root, ".codex"), ".codex");

  for (const relative of OWNED_TARGETS) {
    if (!ignored.has(relative) && (await exists(path.join(root, relative)))) {
      conflicts.push(relative);
    }
  }

  if (conflicts.length > 0) {
    for (const file of [".agents/STATUS.json", ".agents/TRACE.json"]) {
      if (!conflicts.includes(file)) continue;
      const target = path.join(root, file);
      if (!(await lstat(target)).isFile()) continue;
      let state;
      try { state = JSON.parse(await readFile(target, "utf8")); } catch { continue; }
      if (state?.schemaVersion === 1) {
        throw new InstallError("IDEA2GO-INSTALL-001", `${file} v1 requires migration to v2. No files were modified.`);
      }
    }
    throw new InstallError(
      "IDEA2GO-INSTALL-001",
      [
        "Idea2Go installation conflict.",
        "",
        "Existing target(s):",
        ...conflicts.map((item) => `- ${item}`),
        "",
        "No files were modified.",
        "Resolve the conflict manually and run the installer again.",
      ].join("\n"),
    );
  }

  return root;
}

async function stageInstallation({
  sourceRoot,
  targetRoot,
  locale,
  model,
  reasoningEffort,
  webSearch,
}) {
  const stagingRoot = await mkdtemp(path.join(targetRoot, ".idea2go-install-"));
  const agentsRoot = path.join(stagingRoot, ".agents");
  const codexRoot = path.join(stagingRoot, ".codex");
  const resourceRoot = path.join(agentsRoot, "idea2go");

  try {
    await mkdir(resourceRoot, { recursive: true });
    await mkdir(path.join(agentsRoot, "skills"));
    await mkdir(codexRoot, { recursive: true });
    await cp(
      path.join(sourceRoot, "common", "config", "STATUS.json"),
      path.join(agentsRoot, "STATUS.json"),
      { errorOnExist: true, force: false },
    );
    await cp(
      path.join(sourceRoot, "common", "config", "TRACE.json"),
      path.join(agentsRoot, "TRACE.json"),
      { errorOnExist: true, force: false },
    );
    await writeFile(
      path.join(agentsRoot, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          locale,
          webSearch: {
            idea: webSearch,
            requirements: webSearch,
            tasks: webSearch,
          },
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    await writeFile(
      path.join(codexRoot, "config.toml"),
      formatCodexConfig(model, reasoningEffort),
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    for (const directory of ["runtime", "schemas", "workflow"]) {
      await cp(path.join(sourceRoot, "common", "plugin", directory), path.join(resourceRoot, directory), {
        recursive: true, errorOnExist: true, force: false,
      });
    }
    const hooks = JSON.parse(await readFile(path.join(sourceRoot, "common", "plugin", "hooks", "hooks.json"), "utf8"));
    const bunPath = await realpath(process.execPath);
    for (const groups of Object.values(hooks.hooks)) {
      for (const group of groups) {
        for (const hook of group.hooks) {
          // The definition contains a path relative to the final resource root.
          const handler = path.join(targetRoot, ".agents", "idea2go", hook.command);
          hook.command = `${shellQuote(bunPath)} ${shellQuote(handler)}`;
        }
      }
    }
    await writeFile(path.join(codexRoot, "hooks.json"), `${JSON.stringify(hooks, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await cp(
      path.join(sourceRoot, "common", "utility", "Idea2Go-Validator"),
      path.join(stagingRoot, "Idea2Go-Validator"),
      { errorOnExist: true, force: false },
    );

    for (const directory of ["templates", "messages"]) {
      await cp(
        path.join(sourceRoot, "locales", locale, directory),
        path.join(resourceRoot, directory),
        { recursive: true, errorOnExist: true, force: false },
      );
    }
    for (const name of SKILL_NAMES) {
      await cp(path.join(sourceRoot, "locales", locale, "skills", name), path.join(agentsRoot, "skills", name), {
        recursive: true, errorOnExist: true, force: false,
      });
    }

    return stagingRoot;
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

async function commitInstallation(
  targetRoot,
  stagingRoot,
  { replaceCodexConfig = false } = {},
) {
  const targetAgents = path.join(targetRoot, ".agents");
  const skillsPath = path.join(targetAgents, "skills");
  const codexPath = path.join(targetRoot, ".codex");
  const codexConfig = path.join(codexPath, "config.toml");
  const codexConfigBackup = path.join(codexPath, "config.toml.idea2go-source");
  const committed = [];
  const createdParents = [];
  let codexConfigBackedUp = false;

  try {
    await preflightInstallation(targetRoot, {
      ignoredTargets: replaceCodexConfig ? [".codex/config.toml"] : [],
    });
    for (const directory of [targetAgents, skillsPath, codexPath]) {
      try {
        await mkdir(directory);
        createdParents.push(directory);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        await assertSafeParent(directory, path.relative(targetRoot, directory));
      }
    }
    if (replaceCodexConfig && (await exists(codexConfig))) {
      await rename(codexConfig, codexConfigBackup);
      codexConfigBackedUp = true;
    }

    const moves = [
      [
        path.join(stagingRoot, ".agents", "config.json"),
        path.join(targetAgents, "config.json"),
      ],
      [
        path.join(stagingRoot, ".agents", "idea2go"),
        path.join(targetAgents, "idea2go"),
      ],
      ...SKILL_NAMES.map((name) => [path.join(stagingRoot, ".agents", "skills", name), path.join(skillsPath, name)]),
      [path.join(stagingRoot, ".codex", "hooks.json"), path.join(codexPath, "hooks.json")],
      [path.join(stagingRoot, ".codex", "config.toml"), codexConfig],
      [
        path.join(stagingRoot, "Idea2Go-Validator"),
        path.join(targetRoot, "Idea2Go-Validator"),
      ],
      [
        path.join(stagingRoot, ".agents", "TRACE.json"),
        path.join(targetAgents, "TRACE.json"),
      ],
      [
        path.join(stagingRoot, ".agents", "STATUS.json"),
        path.join(targetAgents, "STATUS.json"),
      ],
    ];

    for (const [source, target] of moves) {
      if (await exists(target)) {
        throw new Error(`Target appeared during installation: ${target}`);
      }
      await rename(source, target);
      committed.push(target);
    }
    if (codexConfigBackedUp) {
      await rm(codexConfigBackup);
      codexConfigBackedUp = false;
    }
  } catch (error) {
    for (const target of committed.reverse()) {
      await rm(target, { recursive: true, force: true });
    }
    if (codexConfigBackedUp) {
      await rename(codexConfigBackup, codexConfig);
    }
    for (const directory of createdParents.reverse()) {
      await rmdir(directory).catch(() => {});
    }
    throw error;
  }
}

export async function installToProject({
  targetRoot,
  locale,
  model = "gpt-5.6-sol",
  reasoningEffort = "high",
  webSearch = true,
  sourceRoot = SOURCE_ROOT,
}) {
  assertSupportedBunRuntime();
  validateInstallationSelections({ locale, model, reasoningEffort, webSearch });

  const inPlace = await realpath(targetRoot) === await realpath(sourceRoot);
  const root = await preflightInstallation(targetRoot, {
    ignoredTargets: inPlace ? [".codex/config.toml"] : [],
  });
  const stagingRoot = await stageInstallation({
    sourceRoot,
    targetRoot: root,
    locale,
    model,
    reasoningEffort,
    webSearch,
  });
  const targetAgents = path.join(root, ".agents");

  try {
    await commitInstallation(root, stagingRoot, {
      replaceCodexConfig: inPlace,
    });
  } catch (error) {
    throw new InstallError(
      "IDEA2GO-INSTALL-004",
      `Installation failed; newly created extension targets were rolled back: ${error.message}`,
      { cause: error },
    );
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }

  return {
    targetRoot: root,
    resourceRoot: path.join(targetAgents, "idea2go"),
    skillsRoot: path.join(targetAgents, "skills"),
    hooksPath: path.join(root, ".codex", "hooks.json"),
    codexConfigPath: path.join(root, ".codex", "config.toml"),
    validatorPath: path.join(root, "Idea2Go-Validator"),
  };
}

export async function cleanupCopiedDistribution(
  targetRoot,
  { sourceRoot = SOURCE_ROOT } = {},
) {
  const root = await realpath(targetRoot);
  const result = { removed: [], preserved: [], warnings: [] };
  if (root !== await realpath(sourceRoot)) {
    return result;
  }

  let manifest;
  try {
    manifest = validateDistributionManifest(JSON.parse(
      (await readDistributionFile(root, DISTRIBUTION_MANIFEST)).toString("utf8"),
    ));
  } catch (error) {
    result.warnings.push(
      `Distribution cleanup skipped: ${DISTRIBUTION_MANIFEST} is missing, unreadable, or invalid (${error.message}). Installed package and distribution files were kept.`,
    );
    return result;
  }

  const hashes = new Map(manifest.files.map((entry) => [entry.path, entry.sha256]));
  const directories = new Set();
  for (const relative of hashes.keys()) {
    for (let parent = path.posix.dirname(relative); parent !== "."; parent = path.posix.dirname(parent)) {
      directories.add(parent);
    }
  }

  async function clean(relative) {
    const target = path.join(root, relative);
    try {
      const stat = await distributionPathStat(root, relative);
      if (!stat) {
        return;
      }
      if (stat.isDirectory() && directories.has(relative)) {
        for (const child of (await readdir(target)).sort()) {
          await clean(`${relative}/${child}`);
        }
        const current = await distributionPathStat(root, relative);
        if (current?.isDirectory() && (await readdir(target)).length === 0) {
          await rmdir(target);
        }
        return;
      }
      if (
        stat.isFile() && hashes.has(relative) &&
        await distributionFileHash(root, relative) === hashes.get(relative)
      ) {
        const current = await distributionPathStat(root, relative);
        if (current?.isFile() && current.dev === stat.dev && current.ino === stat.ino &&
          current.size === stat.size && current.mtimeMs === stat.mtimeMs &&
          current.ctimeMs === stat.ctimeMs) {
          await unlink(target);
          result.removed.push(relative);
          return;
        }
      }
      result.preserved.push(relative);
    } catch (error) {
      result.preserved.push(relative);
      result.warnings.push(`Distribution cleanup kept ${relative}: ${error.message}`);
    }
  }

  for (const relative of [...DISTRIBUTION_DIRECTORIES, ...DISTRIBUTION_FILES]) {
    await clean(relative);
  }
  return result;
}

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

export function installerSourceRoot() {
  return SOURCE_ROOT;
}
