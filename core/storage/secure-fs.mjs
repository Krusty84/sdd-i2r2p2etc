/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { dlopen } from "bun:ffi";
import { close, fchmod, fstat, fsync, lstat, mkdir, read, write } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { Idea2GoError } from "../errors.mjs";
import { isPathInside } from "./project-root.mjs";

/**
 * The single mechanism every orchestrator read and write of agent workspace
 * files goes through. The working directory is an untrusted surface: the
 * agent process runs concurrently in it and can plant symlinks, hard links,
 * and special files at any time. Therefore this module never resolves a
 * path after validating it (that TOCTOU window would let a substitution
 * redirect the access). Instead it opens every directory component itself
 * with openat(O_NOFOLLOW) and holds the descriptor, so later name
 * substitution cannot move an already-verified location. All writes create
 * a fresh temporary file in the pinned directory and rename it into place;
 * rename never writes through a symlink or into another inode.
 */

const AT_FDCWD = -100;
const O_RDONLY = 0, O_WRONLY = 1;
const FLAGS = process.platform === "darwin"
  ? { O_CREAT: 0x200, O_EXCL: 0x800, O_NOFOLLOW: 0x100, O_NONBLOCK: 0x4 }
  : { O_CREAT: 0x40, O_EXCL: 0x80, O_NOFOLLOW: 0x20000, O_NONBLOCK: 0x800 };

const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  openat: { args: ["i32", "cstring", "i32", "i32"], returns: "i32" },
  mkdirat: { args: ["i32", "cstring", "i32"], returns: "i32" },
  renameat: { args: ["i32", "cstring", "i32", "cstring"], returns: "i32" },
  unlinkat: { args: ["i32", "cstring", "i32"], returns: "i32" }
});

function violation(message) {
  return new Idea2GoError("IDEA2GO-SECURITY-002", message);
}

// Signals a plain missing path on a read: no component violated the
// boundary, there is simply nothing at the path.
class PathAbsent extends Error {}

function components(relative) {
  return relative.split(path.sep).filter(part => part !== "" && part !== ".");
}

// Absolute target must stay inside the working directory lexically; the
// openat walk below enforces the same boundary against symlinks.
function lexicallyInside(root, relative) {
  const candidate = path.resolve(root, relative);
  if (!isPathInside(root, candidate)) {
    throw violation(`Path escapes the working directory: ${relative}`);
  }
  return candidate;
}

// Opens one component of a verified directory chain. O_NOFOLLOW makes a
// symbolic link at this position fail instead of being followed. `pathSoFar`
// is only used to tell a missing component (read as absence) from a
// substituted or unopenable one (a boundary violation).
async function openComponent(parentFd, name, pathSoFar, { create = false } = {}) {
  const flags = O_RDONLY | FLAGS.O_NOFOLLOW | FLAGS.O_NONBLOCK;
  let fd = libc.symbols.openat(parentFd, name, flags, 0);
  if (fd < 0) {
    if (create) {
      // The component is absent (or unopenable): create it as a directory
      // and retry. Anything else already occupying the name is diagnosed by
      // the probe below.
      if (libc.symbols.mkdirat(parentFd, name, 0o755) === 0) {
        fd = libc.symbols.openat(parentFd, name, flags, 0);
      } else {
        try {
          await throwAbsentOrViolation(pathSoFar, `directory component ${name}`);
        } catch (error) {
          if (!(error instanceof PathAbsent)) throw error;
        }
      }
    } else {
      await throwAbsentOrViolation(pathSoFar, `directory component ${name}`);
    }
  }
  if (fd < 0) {
    throw violation(`Cannot open directory component inside the working directory: ${name}`);
  }
  return fd;
}

// A name that openat(O_NOFOLLOW) refused is absent when nothing occupies it
// now, and a violation when something does (a symlink, an unopenable file).
// The probe never opens the entry, so a substitution cannot redirect any
// access through it.
async function throwAbsentOrViolation(fullPath, what) {
  let present;
  try {
    present = await lstat(fullPath);
  } catch (error) {
    if (error.code === "ENOENT") throw new PathAbsent();
    throw error;
  }
  throw violation(present.isSymbolicLink()
    ? `Symbolic links are not allowed in the working directory: ${what}`
    : `Cannot access ${what} inside the working directory`);
}

/**
 * Opens the chain of directories from `root` down to the parent of
 * `relative`, creating missing directories when `create` is set (the write
 * path; a fresh run has no workspace directories yet). Returns the pinned
 * parent directory descriptor, the final component name, and the chain of
 * descriptors to close. Throws PathAbsent on a read (create unset) when a
 * component is simply missing.
 */
async function openParent(root, relative, { create }) {
  lexicallyInside(root, relative);
  let rootFd = libc.symbols.openat(AT_FDCWD, root, O_RDONLY | FLAGS.O_NOFOLLOW, 0);
  if (rootFd < 0) {
    if (create) {
      // The working directory itself may not exist yet on a fresh run. Its
      // parent (.agents/runs/<runId>) is orchestrator-owned and never
      // agent-writable, so creating it by path stays inside the boundary.
      await mkdir(path.resolve(root), { recursive: true });
      rootFd = libc.symbols.openat(AT_FDCWD, root, O_RDONLY | FLAGS.O_NOFOLLOW, 0);
    } else {
      await throwAbsentOrViolation(path.resolve(root), "the working directory");
    }
  }
  if (rootFd < 0) {
    throw violation(`Cannot open the working directory: ${root}`);
  }
  const chain = [rootFd];
  let current = rootFd;
  try {
    if (!(await fstat(current)).isDirectory()) {
      throw violation("The working directory is not a directory.");
    }
    let currentPath = path.resolve(root);
    const parts = components(relative);
    for (const part of parts.slice(0, -1)) {
      currentPath = path.join(currentPath, part);
      current = await openComponent(current, part, currentPath, { create });
      chain.push(current);
      if (!(await fstat(current)).isDirectory()) {
        throw violation(`Expected a directory inside the working directory: ${part}`);
      }
    }
    const name = parts.at(-1);
    if (name === undefined) throw violation("Empty path inside the working directory.");
    return { directoryFd: current, name, chain };
  } catch (error) {
    await closeChain(chain);
    throw error;
  }
}

async function closeChain(chain) {
  for (const fd of chain.reverse()) await close(fd).catch(() => {});
}

// A regular file with no other names: the only kind this module reads or
// replaces. Special files are refused (a FIFO or device must never block
// or redirect orchestrator I/O), and a hard link shares its inode with
// names outside the working directory.
async function assertRegularFile(fd, name) {
  const stat = await fstat(fd);
  if (!stat.isFile()) {
    throw violation(`Expected a regular file inside the working directory: ${name}`);
  }
  if (stat.nlink !== 1) {
    throw violation(`Refusing a file with hard links inside the working directory: ${name}`);
  }
}

/**
 * Reads a file inside the working directory. Returns null when it does
 * not exist. Symlinks, special files, hard links, and paths leaving the
 * working directory are refused with IDEA2GO-SECURITY-002.
 */
export async function secureReadFile(root, relative) {
  let opened;
  try {
    opened = await openParent(root, relative, { create: false });
  } catch (error) {
    if (error instanceof PathAbsent) return null;
    throw error;
  }
  const { directoryFd, name, chain } = opened;
  try {
    const fd = libc.symbols.openat(directoryFd, name, O_RDONLY | FLAGS.O_NOFOLLOW | FLAGS.O_NONBLOCK, 0);
    if (fd < 0) {
      // absent: nothing was opened, so nothing was accessed
      try {
        await throwAbsentOrViolation(lexicallyInside(root, relative), `file ${relative}`);
      } catch (error) {
        if (error instanceof PathAbsent) return null;
        throw error;
      }
    }
    try {
      await assertRegularFile(fd, name);
      const size = (await fstat(fd)).size;
      const buffer = Buffer.allocUnsafe(size);
      let total = 0;
      while (total < size) {
        const result = await read(fd, buffer, total, size - total, total);
        // Bun reports the count as a number; Node wraps it in an object.
        const bytesRead = typeof result === "number" ? result : result.bytesRead;
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      return buffer.subarray(0, total).toString("utf8");
    } finally {
      await close(fd);
    }
  } finally {
    await closeChain(chain);
  }
}

/**
 * Atomically writes a file inside the working directory: a fresh 0600
 * temporary file in the same pinned directory, fsync, rename over the
 * target, directory fsync. A pre-existing symlink, special file, or hard
 * link at the target aborts the write; the substitute entry itself is
 * never followed or written through.
 */
export async function secureWriteFile(root, relative, content) {
  const { directoryFd, name, chain } = await openParent(root, relative, { create: true });
  try {
    const existing = libc.symbols.openat(directoryFd, name, O_RDONLY | FLAGS.O_NOFOLLOW | FLAGS.O_NONBLOCK, 0);
    if (existing < 0) {
      // Absent is fine (rename will create the entry); anything that occupies
      // the name now is refused before the write.
      try {
        await throwAbsentOrViolation(lexicallyInside(root, relative), `file ${relative}`);
      } catch (error) {
        if (!(error instanceof PathAbsent)) throw error;
      }
    } else {
      try {
        await assertRegularFile(existing, name);
      } finally {
        await close(existing);
      }
    }

    const temporary = `${name}.idea2go-tmp`;
    // A stale temporary file from a crash would block the exclusive create.
    libc.symbols.unlinkat(directoryFd, temporary, 0);
    const fd = libc.symbols.openat(directoryFd, temporary,
      O_WRONLY | FLAGS.O_CREAT | FLAGS.O_EXCL | FLAGS.O_NOFOLLOW, 0o600);
    if (fd < 0) {
      throw violation(`Cannot create a temporary file inside the working directory: ${name}`);
    }
    try {
      // The creation mode argument alone is not trusted: a restrictive umask
      // must not produce a file this module cannot re-read on the next turn.
      await fchmod(fd, 0o600);
      await assertRegularFile(fd, temporary);
      // With a string the third argument is the file position, so a short
      // write would repeat the whole content from that position.
      const contentBytes = Buffer.from(content, "utf8");
      let written = 0;
      while (written < contentBytes.length) {
        const result = await write(fd, contentBytes, written, contentBytes.length - written, written);
        const bytesWritten = typeof result === "number" ? result : result.bytesWritten;
        if (bytesWritten === 0) {
          throw violation(`Cannot write the temporary file inside the working directory: ${name}`);
        }
        written += bytesWritten;
      }
      await fsync(fd);
    } finally {
      await close(fd);
    }
    if (libc.symbols.renameat(directoryFd, temporary, directoryFd, name) !== 0) {
      libc.symbols.unlinkat(directoryFd, temporary, 0);
      throw violation(`Cannot publish the file inside the working directory: ${name}`);
    }
    await fsync(directoryFd);
  } finally {
    await closeChain(chain);
  }
}
