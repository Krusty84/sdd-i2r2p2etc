/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { lstat, readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

import { Idea2GoError } from "../errors.mjs";

export const STATUS = ".agents/STATUS.json";
export const TRACE = ".agents/TRACE.json";
export const JOURNAL = ".agents/TRANSACTION.json";

export function digest(content) {
  return createHash("sha256").update(content).digest("hex");
}

export async function readProjectText(root, relative, optional = false) {
  try {
    const file = await resolveProjectPath(root, relative, { mustExist: true });
    if (!(await lstat(file)).isFile()) {
      throw new Idea2GoError("IDEA2GO-SECURITY-002", `Expected a regular file: ${relative}`);
    }
    const bytes = await readFile(file);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) {
      throw new Idea2GoError("IDEA2GO-VALIDATION-002", `Invalid UTF-8 in ${relative}.`);
    }
    return text;
  } catch (error) {
    if (error.code === "ENOENT" && optional) return null;
    throw error;
  }
}

export async function pendingTransaction(root) {
  let pending = null;
  for (const relative of [JOURNAL, `${JOURNAL}.tmp`]) {
    try {
      await resolveProjectPath(root, relative, { mustExist: true });
      if (pending) throw new Idea2GoError("IDEA2GO-STATE-006", "Conflicting transaction journals. Recovery stopped.");
      pending = relative;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return pending;
}

export async function assertNoTransaction(root) {
  if (await pendingTransaction(root)) {
    throw new Idea2GoError("IDEA2GO-STATE-006",
      "Unfinished transaction. The next Idea2Go decision will only recover state.");
  }
}

async function isSafeStatusAt(root) {
  const agentsPath = path.join(root, ".agents");
  const statusPath = path.join(agentsPath, "STATUS.json");

  try {
    const [agentsStat, statusStat] = await Promise.all([
      lstat(agentsPath),
      lstat(statusPath)
    ]);

    if (agentsStat.isSymbolicLink() || statusStat.isSymbolicLink()) {
      throw new Idea2GoError(
        "IDEA2GO-SECURITY-002",
        ".agents and .agents/STATUS.json must not be symbolic links."
      );
    }

    if (!agentsStat.isDirectory() || !statusStat.isFile()) {
      throw new Idea2GoError("IDEA2GO-STATE-003", "Invalid .agents/STATUS.json path.");
    }
    return true;
  } catch (error) {
    if (error instanceof Idea2GoError) {
      throw error;
    }

    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      if (await lstat(path.join(agentsPath, "idea2go")).catch(() => null)) {
        throw new Idea2GoError("IDEA2GO-STATE-003", "Incomplete Idea2Go project. Missing STATUS.json.");
      }
      return false;
    }

    throw error;
  }
}

export async function findProjectRoot(cwd) {
  let current = await realpath(path.resolve(cwd));

  while (true) {
    if (await isSafeStatusAt(current)) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      throw new Idea2GoError(
        "IDEA2GO-INTERNAL-002",
        "No Idea2Go project found. Expected .agents/STATUS.json in the project tree."
      );
    }

    current = parent;
  }
}

export function isPathInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== "..");
}

export async function resolveProjectPath(projectRoot, relativePath, { mustExist = false } = {}) {
  const root = await realpath(projectRoot);
  const candidate = path.resolve(root, relativePath);

  if (!isPathInside(root, candidate)) {
    throw new Idea2GoError("IDEA2GO-SECURITY-002", `Path escapes the project: ${relativePath}`);
  }

  const relativeParts = path.relative(root, candidate).split(path.sep).filter(Boolean);
  let current = root;

  for (const part of relativeParts) {
    current = path.join(current, part);

    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) {
        throw new Idea2GoError(
          "IDEA2GO-SECURITY-002",
          `Symbolic links are not allowed in Idea2Go paths: ${path.relative(root, current)}`
        );
      }
    } catch (error) {
      if (error instanceof Idea2GoError) {
        throw error;
      }

      if (error?.code === "ENOENT") {
        if (mustExist) {
          throw error;
        }
        break;
      }

      throw error;
    }
  }

  return candidate;
}
