/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";

// Standalone distribution-manifest logic: both the installer and the
// manifest generator import it without pulling in the runtime kit.

const DISTRIBUTION_DIRECTORIES = ["tests", "common", "locales", "core", "cli", "orchestrator", "adapters", "schemas", "docs", "tui"];
const DISTRIBUTION_FILES = [
  "distribution.mjs",
  "install.mjs",
  "install.sh",
  "installer-lib.mjs",
  "update-manifest.mjs",
  "package.json",
];
export { DISTRIBUTION_DIRECTORIES, DISTRIBUTION_FILES };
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
    Object.keys(manifest).length !== 1 || !Array.isArray(manifest.files)
  ) {
    throw new Error("expected an object containing only a files array");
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
export async function distributionPathStat(root, relative) {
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

export async function readDistributionFile(root, relative) {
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
