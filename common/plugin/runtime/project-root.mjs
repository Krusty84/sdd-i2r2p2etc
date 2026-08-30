import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "./errors.mjs";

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

    return agentsStat.isDirectory() && statusStat.isFile();
  } catch (error) {
    if (error instanceof Idea2GoError) {
      throw error;
    }

    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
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
