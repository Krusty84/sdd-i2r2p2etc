/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// The workspace boundary mechanism: every read and write the orchestrator
// performs inside an agent working directory must stay inside it, must not
// follow or write through symbolic links, must not read or replace special
// files or hard links, and must not lose that guarantee when the content of
// the directory changes while the operation runs. The last tests attack the
// mechanism with a concurrent substitution loop, the way a malicious agent
// process would.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { link, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { secureReadFile, secureWriteFile } from "../../core/storage/secure-fs.mjs";

const security = promise =>
  assert.rejects(promise, error => error.code === "IDEA2GO-SECURITY-002" && error.name === "Idea2GoError");

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "idea2go-secure-fs-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

// A file or directory outside the working directory, with its own cleanup.
async function outsideFile(content) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "idea2go-secure-fs-outside-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "outside.md");
  if (content !== undefined) await writeFile(file, content);
  return { directory, file };
}

test("normal reads and writes keep working inside the working directory", async () => {
  const root = await workspace();

  // A nested write creates the missing directories and round-trips.
  await secureWriteFile(root, path.join("docs", "IDEA.md"), "first version");
  assert.equal(await secureReadFile(root, path.join("docs", "IDEA.md")), "first version");

  // An existing file is replaced atomically; other files are untouched.
  await secureWriteFile(root, path.join("docs", "IDEA.md"), "second version\n");
  assert.equal(await secureReadFile(root, path.join("docs", "IDEA.md")), "second version\n");
  await secureWriteFile(root, "AGENTS.md", "instructions");
  assert.equal(await secureReadFile(root, path.join("docs", "IDEA.md")), "second version\n");
  assert.equal(await secureReadFile(root, "AGENTS.md"), "instructions");

  // Missing files and missing directories read as absence.
  assert.equal(await secureReadFile(root, "missing.md"), null);
  assert.equal(await secureReadFile(root, path.join("missing", "nested.md")), null);

  // A working directory that does not exist yet is created by a write.
  const fresh = path.join(root, "fresh");
  await secureWriteFile(fresh, path.join("a", "b", "c.md"), "deep");
  assert.equal(await secureReadFile(fresh, path.join("a", "b", "c.md")), "deep");
  // ...and reads as absence before that.
  assert.equal(await secureReadFile(path.join(root, "never-created"), "x.md"), null);
});

test("a path that leaves the working directory is refused and writes nothing", async () => {
  const root = await workspace();
  const { directory: outside } = await outsideFile();
  const escaped = path.join(outside, "escaped.txt");

  await security(secureWriteFile(root, "../escaped.txt", "no"));
  await security(secureWriteFile(root, path.join("docs", "..", "..", "escaped.txt"), "no"));
  await security(secureReadFile(root, "../escaped.txt"));
  assert.equal(await readFile(escaped, "utf8").catch(() => null), null, "nothing was written outside");
});

test("a symbolic link at the target is refused and never followed", async () => {
  const root = await workspace();
  const { file: outside } = await outsideFile("THE ORIGINAL SECRET");

  await symlink(outside, path.join(root, "draft.md"));
  await security(secureReadFile(root, "draft.md"));
  await security(secureWriteFile(root, "draft.md", "replaced through the link"));
  assert.equal(await readFile(outside, "utf8"), "THE ORIGINAL SECRET", "the substitute target is unchanged");
  assert.equal((await lstat(path.join(root, "draft.md"))).isSymbolicLink(), true, "the link itself is untouched");
});

test("a symbolic link in a parent directory is refused for reads and writes", async () => {
  const root = await workspace();
  const { directory: outside } = await outsideFile();
  await symlink(outside, path.join(root, "docs"));

  await security(secureWriteFile(root, path.join("docs", "IDEA.md"), "written through the parent link"));
  await security(secureReadFile(root, path.join("docs", "IDEA.md")));
  assert.equal(await readFile(path.join(outside, "IDEA.md"), "utf8").catch(() => null), null,
    "nothing was created through the parent link");
});

test("a hard link at the target is refused for reads and writes", async () => {
  const root = await workspace();
  const { file: outside } = await outsideFile("THE ORIGINAL");
  await link(outside, path.join(root, "draft.md"));

  await security(secureReadFile(root, "draft.md"));
  await security(secureWriteFile(root, "draft.md", "written through the hard link"));
  assert.equal(await readFile(outside, "utf8"), "THE ORIGINAL", "the shared inode is unchanged");
});

test("special files and non-directory components are refused without blocking", async () => {
  const root = await workspace();
  execFileSync("mkfifo", [path.join(root, "pipe.md")]);
  await writeFile(path.join(root, "plain"), "a file where a directory is needed");

  // A FIFO must not hang the read or be replaced by the write.
  await security(secureReadFile(root, "pipe.md"));
  await security(secureWriteFile(root, "pipe.md", "into the fifo"));
  // A regular file in a directory position must not be traversed.
  await security(secureReadFile(root, path.join("plain", "x.md")));
  await security(secureWriteFile(root, path.join("plain", "x.md"), "through the file"));
});

// Runs `body` while an attacker loop keeps swapping the target between the
// real entry and a substitute pointing outside. Returns nothing; every
// assertion is made by the caller against the outside entry afterwards.
async function underSubstitution(attack, body) {
  let stop = false;
  const attacker = (async () => {
    while (!stop) {
      await attack();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  })();
  try {
    await body();
  } finally {
    stop = true;
    await attacker;
  }
}

test("substitution of the target name during writes cannot reach outside", async () => {
  const root = await workspace();
  const { file: outside } = await outsideFile("THE OUTSIDE ORIGINAL");
  const target = path.join("docs", "IDEA.md");
  const real = path.join(root, "docs", "IDEA.md");
  const backup = path.join(root, "docs", "IDEA.md.real");
  await secureWriteFile(root, target, "version 0");

  await underSubstitution(async () => {
    // Plant a symlink to the outside file in place of the target, then
    // restore the real entry, so a write validated at one moment meets a
    // substitute at the next.
    try {
      await rename(real, backup);
      await symlink(outside, real);
    } catch { /* the write or the next attack iteration moved it first */ }
    try {
      await rm(real, { force: true });
      await rename(backup, real);
    } catch { /* the other side moved it first */ }
  }, async () => {
    for (let index = 1; index <= 30; index += 1) {
      // Every write either succeeds inside the boundary or aborts with the
      // boundary violation; both outcomes keep the outside entry intact.
      try {
        await secureWriteFile(root, target, `version ${index}`);
      } catch (error) {
        assert.equal(error.code, "IDEA2GO-SECURITY-002", `unexpected failure: ${error.message}`);
      }
    }
  });

  assert.equal(await readFile(outside, "utf8"), "THE OUTSIDE ORIGINAL",
    "no write followed a substituted name outside the boundary");
  const stored = await readFile(real, "utf8").catch(() => null);
  assert.ok(stored === null || /^version \d+$/u.test(stored), "successful writes landed inside the boundary");
});

test("substitution of the target name during reads never returns outside content", async () => {
  const root = await workspace();
  const { file: outside } = await outsideFile("THE OUTSIDE SECRET");
  const target = "draft.md";
  const real = path.join(root, "draft.md");
  await secureWriteFile(root, target, "the inside content");

  await underSubstitution(async () => {
    try {
      await rename(real, `${real}.real`);
      await symlink(outside, real);
    } catch { /* the read or the next attack iteration moved it first */ }
    try {
      await rm(real, { force: true });
      await rename(`${real}.real`, real);
    } catch { /* the other side moved it first */ }
  }, async () => {
    for (let index = 0; index < 30; index += 1) {
      const content = await secureReadFile(root, target).catch(error => {
        assert.equal(error.code, "IDEA2GO-SECURITY-002", `unexpected failure: ${error.message}`);
        return null;
      });
      assert.ok(content === null || content === "the inside content",
        `a read through a substituted name returned: ${JSON.stringify(content)}`);
    }
  });

  assert.equal(await readFile(outside, "utf8"), "THE OUTSIDE SECRET", "the outside entry was never touched");
});

test("substitution of a parent directory during writes cannot reach outside", async () => {
  const root = await workspace();
  const { directory: outside } = await outsideFile();
  const target = path.join("docs", "IDEA.md");
  const real = path.join(root, "docs");

  await underSubstitution(async () => {
    try {
      await rename(real, `${real}.real`);
      await symlink(outside, real);
    } catch { /* the write or the next attack iteration moved it first */ }
    try {
      await rm(real, { force: true });
      await rename(`${real}.real`, real);
    } catch { /* the other side moved it first */ }
  }, async () => {
    for (let index = 0; index < 30; index += 1) {
      try {
        await secureWriteFile(root, target, `version ${index}`);
      } catch (error) {
        assert.equal(error.code, "IDEA2GO-SECURITY-002", `unexpected failure: ${error.message}`);
      }
    }
  });

  assert.equal(await readFile(path.join(outside, "IDEA.md"), "utf8").catch(() => null), null,
    "no write followed a substituted parent directory outside the boundary");
});

// The low-level API may move fewer bytes than requested. These tests throttle
// it in a child process, the way transaction.test.mjs isolates its hooks.
// Never add fault injection switches to the runtime.

// Runs `body` in a child where one read or write moves at most `chunk` bytes,
// a read reports end of file at `stopAt`, and a write reports zero bytes at
// `stopAt`. Returns what `body` returned, plus the call counters.
function throttled(root, { chunk = Infinity, stopAt = Infinity }, body) {
  const moduleUrl = new URL("../../core/storage/secure-fs.mjs", import.meta.url).href;
  const script = `
    import { mock } from "bun:test";
    import * as fs from "node:fs/promises";
    const root = ${JSON.stringify(root)}, chunk = ${chunk}, stopAt = ${stopAt};
    const original = { ...fs }, calls = { read: 0, write: 0 };
    // Bun reports the count as a number: keep that contract in the child.
    const count = (result, field) => typeof result === "number" ? result : result[field];
    // A short operation moves a prefix of the offered bytes.
    const accepted = (offered, position) => Math.min(offered, chunk, stopAt - position);
    mock.module("node:fs/promises", () => ({
      ...original,
      async read(fd, buffer, offset, length, position) {
        calls.read += 1;
        const size = accepted(length, position);
        return size <= 0 ? 0 : count(await original.read(fd, buffer, offset, size, position), "bytesRead");
      },
      // (fd, buffer, offset, length, position) and (fd, string, position, encoding)
      async write(fd, data, third, fourth, position) {
        calls.write += 1;
        const [bytes, at] = Buffer.isBuffer(data)
          ? [data.subarray(third, third + fourth), position]
          : [Buffer.from(data, fourth), third ?? null];
        const size = accepted(bytes.length, at);
        if (size <= 0) return 0;
        return count(await original.write(fd, bytes, 0, size, at), "bytesWritten");
      }
    }));
    const { secureReadFile, secureWriteFile } = await import(${JSON.stringify(moduleUrl)});
    const observed = await (${body})(secureReadFile, secureWriteFile);
    process.stdout.write(JSON.stringify({ ...observed, calls }));
  `;
  const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.signal, null, `the child was killed by ${result.signal}: a loop did not terminate`);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("a read continues over short reads and decodes only the bytes it got", async () => {
  const root = await workspace();
  await writeFile(path.join(root, "draft.md"), "abcdefghij");
  const { content, calls } = await throttled(root, { chunk: 3 }, async read => ({ content: await read(root, "draft.md") }));
  assert.equal(content, "abcdefghij");
  assert.equal(calls.read, 4);
});

test("a write continues over short writes without repeating content", async () => {
  const root = await workspace();
  const { calls } = await throttled(root, { chunk: 3 }, async (read, write) => write(root, "draft.md", "abcdefghij"));
  assert.equal(calls.write, 4);
  assert.equal(await readFile(path.join(root, "draft.md"), "utf8"), "abcdefghij");
});

test("a read that meets the end of file early returns only what it read", async () => {
  const root = await workspace();
  await writeFile(path.join(root, "draft.md"), "abcdefghij");
  const { content, calls } = await throttled(root, { stopAt: 4 }, async read => ({ content: await read(root, "draft.md") }));
  assert.equal(content, "abcd");
  assert.equal(calls.read, 2);
});

test("a write that reports zero bytes fails and publishes nothing", async () => {
  const root = await workspace();
  await secureWriteFile(root, "draft.md", "the previous version");
  const { error, calls } = await throttled(root, { stopAt: 0 }, async (read, write) =>
    write(root, "draft.md", "the new version").then(() => ({}), error => ({ error: { code: error.code, name: error.name } })));
  assert.deepEqual(error, { code: "IDEA2GO-SECURITY-002", name: "Idea2GoError" });
  assert.equal(calls.write, 1);
  assert.equal(await readFile(path.join(root, "draft.md"), "utf8"), "the previous version");
});

test("empty files read and write as empty content", async () => {
  const root = await workspace();
  await writeFile(path.join(root, "empty.md"), "");
  const { content, calls } = await throttled(root, { chunk: 3 }, async (read, write) => {
    await write(root, "new.md", "");
    return { content: [await read(root, "empty.md"), await read(root, "new.md")] };
  });
  assert.deepEqual(content, ["", ""]);
  assert.deepEqual(calls, { read: 0, write: 0 });
  assert.equal((await lstat(path.join(root, "new.md"))).size, 0);
});

test("short reads and writes keep multi-byte characters intact", async () => {
  const root = await workspace();
  const content = "Идея: café ✓\n";
  // A chunk of 5 bytes cuts the two-byte "е" in "Идея".
  const { content: stored, calls } = await throttled(root, { chunk: 5 }, async (read, write) => {
    await write(root, "draft.md", content);
    return { content: await read(root, "draft.md") };
  });
  assert.equal((await lstat(path.join(root, "draft.md"))).size, 20);
  assert.equal(await readFile(path.join(root, "draft.md"), "utf8"), content);
  assert.equal(stored, content);
  assert.deepEqual(calls, { read: 4, write: 4 });
});
