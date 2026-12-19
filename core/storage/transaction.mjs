/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { dlopen } from "bun:ffi";
import { randomUUID } from "node:crypto";
import { lstat, open, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "../errors.mjs";
import {
  digest, JOURNAL, pendingTransaction, readProjectText, resolveProjectPath, STATUS, TRACE
} from "./project-root.mjs";
import { assertProjectValid, inspectProject } from "../validation/validator.mjs";

const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  flock: { args: ["i32", "i32"], returns: "i32" }
});
const LOCK_SH = 1, LOCK_EX = 2, LOCK_NB = 4;

// Lock the stable directory inode. Closing the descriptor or exiting releases the lock.
export async function withProjectLock(root, operation, shared = false) {
  const directory = await resolveProjectPath(root, ".agents");
  return withDirectoryLock(directory, operation, {
    shared, code: "IDEA2GO-STATE-004",
    conflictMessage: "Cannot lock .agents. Another operation may be in progress."
  });
}

// The lock-conflict diagnostic thrown when the directory is busy: a
// distinct class so callers can tell lock contention from other
// IDEA2GO-STATE-004 failures (a changed draft, a changed file).
export class LockConflictError extends Idea2GoError {}

/**
 * The flock-based interprocess lock over a directory. Non-blocking: a busy
 * directory throws instead of waiting. Closing the descriptor, process
 * exit, or unexpected process death releases the lock, so a crashed owner
 * never blocks the next operation.
 */
export async function withDirectoryLock(directory, operation, { shared = false, code = "IDEA2GO-STATE-004", conflictMessage } = {}) {
  const handle = await open(directory, "r");
  try {
    if (libc.symbols.flock(handle.fd, (shared ? LOCK_SH : LOCK_EX) | LOCK_NB) !== 0) {
      throw new LockConflictError(code,
        conflictMessage ?? `Cannot lock ${directory}. Another operation may be in progress.`);
    }
    return await operation();
  } finally {
    await handle.close();
  }
}

function requireValid(condition, message) {
  if (!condition) throw new Idea2GoError("IDEA2GO-STATE-006", message);
}

async function syncParent(file) {
  const directory = await open(path.dirname(file), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function replace(root, relative, text, suffix, expected) {
  const file = await resolveProjectPath(root, relative);
  const temporary = file + suffix;
  const mode = expected ? (await lstat(file)).mode & 0o777 : 0o600;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(text, "utf8");
    await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (expected && digest(await readProjectText(root, relative)) !== expected) {
    throw new Idea2GoError("IDEA2GO-STATE-004", `${relative} changed during the decision.`);
  }
  await rename(temporary, file);
  await syncParent(file);
}

async function removeTemporary(root, relative) {
  const file = await resolveProjectPath(root, relative);
  try {
    requireValid((await lstat(file)).isFile(), `Unexpected transaction path: ${relative}`);
    await unlink(file);
    await syncParent(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function decodeJournal(raw, workflow) {
  const invalid = "Invalid transaction journal. Preserve TRANSACTION.json for manual recovery.";
  let envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    throw new Idea2GoError("IDEA2GO-STATE-006", invalid);
  }
  const data = envelope?.data;
  requireValid(data && Object.keys(data).length === 4 && digest(JSON.stringify(data)) === envelope.checksum &&
    typeof data.id === "string" && /^[a-f0-9-]{36}$/u.test(data.id) &&
    Number.isSafeInteger(data.revision) && data.revision >= 0 &&
    data.nextRevision === data.revision + 1 && Array.isArray(data.files), invalid);
  const allowed = new Set([STATUS, TRACE, ...workflow.stages.map(stage => stage.artifact)]);
  for (const entry of data.files) {
    requireValid(allowed.delete(entry?.file) && typeof entry.original === "string" &&
      digest(entry.original) === entry.before && typeof entry.after === "string" &&
      /^[a-f0-9]{64}$/u.test(entry.after), invalid);
  }
  requireValid(data.files.at(-1)?.file === STATUS && data.files.at(-2)?.file === TRACE, invalid);
  return data;
}

async function verifyAndFinish(context, data, committed) {
  const project = await inspectProject(context);
  assertProjectValid(project);
  requireValid(project.status.revision === (committed ? data.nextRevision : data.revision),
    "Unexpected project revision during transaction verification.");
  for (const entry of data.files) {
    requireValid(project.files.has(entry.file) &&
      digest(project.files.get(entry.file)) === (committed ? entry.after : entry.before),
      `Transaction verification failed for ${entry.file}.`);
  }
  const saved = decodeJournal(await readProjectText(context.projectRoot, JOURNAL), context.workflow);
  requireValid(JSON.stringify(saved) === JSON.stringify(data), "The transaction journal changed during verification.");
  const journal = path.join(context.projectRoot, JOURNAL);
  await unlink(journal);
  await syncParent(journal);
  return { status: project.status, result: committed ? "committed" : "rolledBack" };
}

export async function recoverTransaction(context) {
  const { projectRoot: root, workflow } = context;
  const pending = await pendingTransaction(root);
  if (!pending) return null;
  if (pending !== JOURNAL) {
    // No target can have changed before the journal was published.
    const project = await inspectProject(context);
    assertProjectValid(project);
    await removeTemporary(root, pending);
    return { status: project.status, result: "rolledBack" };
  }

  const data = decodeJournal(await readProjectText(root, JOURNAL), workflow);
  const current = new Map();
  for (const entry of data.files) {
    const hash = digest(await readProjectText(root, entry.file));
    requireValid(hash === entry.before || hash === entry.after,
      `Unknown contents of ${entry.file}. Recovery stopped. Preserve the journal.`);
    current.set(entry.file, hash);
  }
  const committed = current.get(STATUS) === data.files.at(-1).after;
  const suffix = `.${data.id}.tmp`;
  for (const entry of data.files) {
    await removeTemporary(root, entry.file + suffix);
    if (!committed && current.get(entry.file) !== entry.before) {
      await replace(root, entry.file, entry.original, suffix, entry.after);
    }
  }
  return verifyAndFinish(context, data, committed);
}

export async function commitDecision(context, project, changes, nextRevision) {
  const { projectRoot: root } = context;
  const revision = project.status.revision;
  if (nextRevision !== revision + 1 || !Number.isSafeInteger(nextRevision)) {
    throw new Idea2GoError("IDEA2GO-STATE-004", "Revision must increment exactly once.");
  }
  for (const [file, original] of project.files) {
    if (await readProjectText(root, file) !== original) {
      throw new Idea2GoError("IDEA2GO-STATE-004", `${file} changed before commit.`);
    }
  }
  const files = [];
  for (const [file, text] of changes) {
    const original = project.files.get(file);
    files.push({ file, original, before: digest(original), after: digest(text) });
  }
  const data = { id: randomUUID(), revision, nextRevision, files };
  const journal = JSON.stringify({ data, checksum: digest(JSON.stringify(data)) });
  try {
    await replace(root, JOURNAL, journal, ".tmp");
    for (const entry of files) {
      await replace(root, entry.file, changes.get(entry.file), `.${data.id}.tmp`, entry.before);
    }
    await verifyAndFinish(context, data, true);
  } catch (error) {
    const recovery = await recoverTransaction(context);
    if (recovery?.result !== "committed") throw error;
  }
}
