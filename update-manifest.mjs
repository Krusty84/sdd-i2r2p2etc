/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  DISTRIBUTION_MANIFEST,
  distributionFileHash,
  isDistributionPath,
  validateDistributionManifest,
} from "./installer-lib.mjs";

export async function updateDistributionManifest(sourceRoot = import.meta.dir) {
  const root = await realpath(sourceRoot);
  const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  if (await realpath(git(["rev-parse", "--show-toplevel"]).trim()) !== root) {
    throw new Error("Generate the distribution manifest only at its Git repository root.");
  }

  const files = [];
  for (const record of git(["ls-files", "--stage", "-z"]).split("\0").filter(Boolean)) {
    const [, mode, stage, relative] = /^(\d{6}) [a-f0-9]+ (\d)\t([\s\S]+)$/u.exec(record);
    if (!isDistributionPath(relative)) {
      continue;
    }
    if (stage !== "0") {
      throw new Error(`Resolve the Git conflict before generating the manifest: ${relative}`);
    }
    if (mode === "100644" || mode === "100755") {
      files.push({ path: relative, sha256: await distributionFileHash(root, relative) });
    }
  }
  files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const manifest = validateDistributionManifest({ schemaVersion: 1, files });
  await writeFile(path.join(root, DISTRIBUTION_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    mode: 0o644,
  });
  return manifest;
}

if (import.meta.main) {
  try {
    const manifest = await updateDistributionManifest();
    process.stdout.write(`Updated ${DISTRIBUTION_MANIFEST}: ${manifest.files.length} files.\n`);
  } catch (error) {
    process.stderr.write(`Manifest update failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
