/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { createHash } from "node:crypto";
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { isAgentId } from "./adapters/contract.mjs";
import { createRegistry } from "./adapters/registry.mjs";
import {
  distributionFileHash,
  DISTRIBUTION_DIRECTORIES,
  DISTRIBUTION_FILES,
  DISTRIBUTION_MANIFEST,
  distributionPathStat,
  isDistributionPath,
  readDistributionFile,
  validateDistributionManifest
} from "./distribution.mjs";

const SOURCE_ROOT = import.meta.dir;

export {
  distributionFileHash,
  DISTRIBUTION_DIRECTORIES,
  DISTRIBUTION_FILES,
  DISTRIBUTION_MANIFEST,
  distributionPathStat,
  isDistributionPath,
  validateDistributionManifest
};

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

// Everything the installer owns inside the target project.
export const OWNED_TARGETS = [
  ".agents/STATUS.json",
  ".agents/STATUS.json.tmp",
  ".agents/STATUS.json.lock",
  ".agents/TRANSACTION.json",
  ".agents/TRANSACTION.json.tmp",
  ".agents/STATUS",
  ".agents/TRACE.json",
  ".agents/TRACE.json.tmp",
  ".agents/config.json",
  ".agents/sessions.json",
  ".agents/sessions.json.tmp",
  ".agents/idea2go",
  ".agents/runs",
  "idea2go",
  "Idea2Go-Validator",
];

export async function preflightInstallation(
  targetRoot,
  { ignoredTargets = [] } = {},
) {
  const root = await realpath(targetRoot);
  if (!(await lstat(root)).isDirectory()) {
    throw new InstallError("IDEA2GO-INSTALL-002", `Expected a project directory: ${root}`);
  }
  const conflicts = [];
  const ignored = new Set(ignoredTargets);

  await assertSafeParent(path.join(root, ".agents"), ".agents");
  const legacyPlugins = path.join(root, ".agents", "plugins");
  if (await exists(path.join(legacyPlugins, "idea2go-workflow"))) {
    throw new InstallError(
      "IDEA2GO-INSTALL-007",
      "A legacy local Idea2Go plugin installation was found. " +
        "No files were modified. Preserve STATUS, TRACE and documents, remove the legacy plugin, " +
        "and install into a fresh directory or checkout.",
    );
  }

  for (const relative of OWNED_TARGETS) {
    if (!ignored.has(relative) && (await exists(path.join(root, relative)))) {
      conflicts.push(relative);
    }
  }

  if (conflicts.length > 0) {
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

/**
 * Validates selections for the installer and `idea2go init`. Agent parameters
 * are validated by the agent's own adapter (validateConfig),
 * never by generic installer code.
 */
export async function validateInstallationSelections({
  locale,
  webSearch,
  agentId = null,
  agentConfig = null,
  sourceRoot = SOURCE_ROOT,
}) {
  if (!new Set(["en", "ru"]).has(locale)) {
    throw new InstallError("IDEA2GO-INSTALL-003", `Unsupported locale: ${locale}`);
  }
  if (typeof webSearch !== "boolean") {
    throw new InstallError("IDEA2GO-INSTALL-003", "Web-search permission must be true or false.");
  }
  if (agentId !== null) {
    if (!isAgentId(agentId)) {
      throw new InstallError("IDEA2GO-INSTALL-003", `Invalid agent id: ${agentId}`);
    }
    const registry = await createRegistry({
      adaptersRoot: path.join(sourceRoot, "adapters"),
      config: { agents: agentConfig ? { [agentId]: agentConfig } : {} }
    });
    if (!registry.has(agentId)) {
      throw new InstallError(
        "IDEA2GO-INSTALL-003",
        `Unknown agent: ${agentId}. Installed adapters: ${registry.ids().join(", ") || "none"}.`
      );
    }
    await registry.get(agentId).validateConfig();
  }
}

export function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

function launcherScript(bunPath, cliPath) {
  return [
    "#!/bin/sh",
    "# Idea2Go CLI launcher. Installed by install.sh; paths are canonical.",
    `exec ${shellQuote(bunPath)} ${shellQuote(cliPath)} "$@"`,
    "",
  ].join("\n");
}

async function copyKit(sourceRoot, stagingRoot) {
  const resourceRoot = path.join(stagingRoot, ".agents", "idea2go");
  await mkdir(resourceRoot, { recursive: true });
  for (const directory of ["core", "cli", "orchestrator", "adapters", "schemas"]) {
    await cp(path.join(sourceRoot, directory), path.join(resourceRoot, directory), {
      recursive: true, errorOnExist: true, force: false,
      filter: source => path.basename(source) !== ".DS_Store"
    });
  }
  for (const bundle of ["tui/dist/orchestrator.mjs", "tui/dist/validator.mjs"]) {
    await cp(path.join(sourceRoot, bundle), path.join(resourceRoot, bundle), { errorOnExist: true, force: false });
  }
  await mkdir(path.join(resourceRoot, "defaults"), { recursive: true });
  for (const file of ["STATUS.json", "TRACE.json"]) {
    await cp(path.join(sourceRoot, "common", "config", file), path.join(resourceRoot, "defaults", file), {
      errorOnExist: true, force: false,
    });
  }
  return resourceRoot;
}

async function stageInstallation({
  sourceRoot,
  targetRoot,
  locale,
  webSearch,
  agentId,
  agentConfig,
}) {
  const stagingRoot = await mkdtemp(path.join(targetRoot, ".idea2go-install-"));
  const agentsRoot = path.join(stagingRoot, ".agents");

  try {
    const resourceRoot = await copyKit(sourceRoot, stagingRoot);
    const { initializeProjectState } = await import("./core/storage/project-init.mjs");
    await initializeProjectState({
      projectRoot: stagingRoot,
      pluginRoot: resourceRoot,
      locale,
      webSearch,
      activeAgent: agentId ?? undefined,
      agents: agentId ? { [agentId]: agentConfig ?? {} } : undefined
    });

    for (const directory of ["templates", "messages", "instructions"]) {
      await cp(
        path.join(sourceRoot, "locales", locale, directory),
        path.join(resourceRoot, directory),
        { recursive: true, errorOnExist: true, force: false,
          filter: source => path.basename(source) !== ".DS_Store" }
      );
    }

    const bunPath = await realpath(process.execPath);
    await writeFile(
      path.join(stagingRoot, "idea2go"),
      launcherScript(bunPath, path.join(targetRoot, ".agents", "idea2go", "cli", "idea2go.mjs")),
      { encoding: "utf8", flag: "wx", mode: 0o755 }
    );
    await cp(
      path.join(sourceRoot, "common", "utility", "Idea2Go-Validator"),
      path.join(stagingRoot, "Idea2Go-Validator"),
      { errorOnExist: true, force: false }
    );
    await chmod(path.join(stagingRoot, "Idea2Go-Validator"), 0o755);

    return stagingRoot;
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

async function commitInstallation(targetRoot, stagingRoot) {
  const targetAgents = path.join(targetRoot, ".agents");
  const committed = [];
  const createdParents = [];

  try {
    await preflightInstallation(targetRoot);
    try {
      await mkdir(targetAgents);
      createdParents.push(targetAgents);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await assertSafeParent(targetAgents, ".agents");
    }

    const moves = [
      [path.join(stagingRoot, ".agents", "idea2go"), path.join(targetAgents, "idea2go")],
      [path.join(stagingRoot, "idea2go"), path.join(targetRoot, "idea2go")],
      [path.join(stagingRoot, "Idea2Go-Validator"), path.join(targetRoot, "Idea2Go-Validator")],
      [path.join(stagingRoot, ".agents", "config.json"), path.join(targetAgents, "config.json")],
      [path.join(stagingRoot, ".agents", "TRACE.json"), path.join(targetAgents, "TRACE.json")],
      [path.join(stagingRoot, ".agents", "STATUS.json"), path.join(targetAgents, "STATUS.json")],
    ];

    for (const [source, target] of moves) {
      if (await exists(target)) {
        throw new Error(`Target appeared during installation: ${target}`);
      }
      await rename(source, target);
      committed.push(target);
    }
  } catch (error) {
    for (const target of committed.reverse()) {
      await rm(target, { recursive: true, force: true });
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
  agentId = null,
  agentConfig = null,
  webSearch = true,
  sourceRoot = SOURCE_ROOT,
}) {
  assertSupportedBunRuntime();
  await validateInstallationSelections({
    locale, webSearch, agentId, agentConfig, sourceRoot
  });

  const root = await preflightInstallation(targetRoot);
  const stagingRoot = await stageInstallation({
    sourceRoot,
    targetRoot: root,
    locale,
    webSearch,
    agentId,
    agentConfig,
  });

  try {
    await commitInstallation(root, stagingRoot);
  } catch (error) {
    throw new InstallError(
      "IDEA2GO-INSTALL-004",
      `Installation failed; newly created targets were rolled back: ${error.message}`,
      { cause: error },
    );
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }

  return {
    targetRoot: root,
    resourceRoot: path.join(root, ".agents", "idea2go"),
    cliPath: path.join(root, "idea2go"),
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

export function installerSourceRoot() {
  return SOURCE_ROOT;
}
