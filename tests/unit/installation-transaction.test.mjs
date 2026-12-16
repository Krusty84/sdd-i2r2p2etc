/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { installToProject, OWNED_TARGETS } from "../../installer-lib.mjs";
import { copyDistribution, readJson, SOURCE_ROOT, VALID_IDEA_EN, writeArtifact } from "../helpers.mjs";

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "idea2go-transaction-")));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshot(root) {
  const result = {};
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    result[entry.name] = entry.isSymbolicLink() ? { link: await fs.readlink(target) }
      : entry.isDirectory() ? await snapshot(target) : await fs.readFile(target, "base64");
  }
  return result;
}

for (const relative of OWNED_TARGETS) {
  test(`create-only conflict preserves every byte: ${relative}`, async () => {
    const root = await fixture();
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await fs.writeFile(path.join(root, relative), "user-owned");
    const before = await snapshot(root);
    await assert.rejects(installToProject({ targetRoot: root, locale: "ru" }), error => error.code === "IDEA2GO-INSTALL-001");
    assert.deepEqual(await snapshot(root), before);
  });
}

test("rejects a symlink .agents parent without touching its target", async () => {
  const root = await fixture();
  const outside = await fixture();
  await fs.writeFile(path.join(outside, "keep"), "outside");
  await fs.mkdir(path.dirname(path.join(root, ".agents")), { recursive: true });
  await fs.symlink(outside, path.join(root, ".agents"));
  const before = await snapshot(root);
  await assert.rejects(installToProject({ targetRoot: root, locale: "en" }), error => error.code === "IDEA2GO-INSTALL-002");
  assert.deepEqual(await snapshot(root), before);
  assert.deepEqual(await fs.readdir(outside), ["keep"]);
});

test("unrelated old plugins paths are not owned by a project installation", async () => {
  for (const kind of ["directory", "file", "symlink"]) {
    const root = await fixture();
    const outside = await fixture();
    await fs.mkdir(path.join(root, ".agents"));
    const legacyPath = path.join(root, ".agents", "plugins");
    if (kind === "directory") {
      await fs.mkdir(legacyPath);
      await fs.writeFile(path.join(legacyPath, "marketplace.json"), "unrelated marketplace");
    } else if (kind === "file") {
      await fs.writeFile(legacyPath, "unrelated file");
    } else {
      await fs.writeFile(path.join(outside, "keep"), "other plugin");
      await fs.symlink(outside, legacyPath);
    }
    const before = (await snapshot(path.join(root, ".agents"))).plugins;
    await installToProject({ targetRoot: root, locale: "en" });
    assert.deepEqual((await snapshot(path.join(root, ".agents"))).plugins, before);
    if (kind === "symlink") assert.deepEqual(await fs.readdir(outside), ["keep"]);
  }
});

test("legacy local plugin and its state, trace and documents are preserved", async () => {
  const root = await fixture();
  for (const relative of [".agents/plugins/idea2go-workflow/runtime/controller.mjs", ".agents/plugins/marketplace.json",
    ".agents/STATUS.json", ".agents/TRACE.json", "docs/IDEA.md", ".codex/config.toml"]) {
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await fs.writeFile(path.join(root, relative), `legacy ${relative}`);
  }
  const before = await snapshot(root);
  await assert.rejects(installToProject({ targetRoot: root, locale: "en" }), error =>
    error.code === "IDEA2GO-INSTALL-007" && /remove the legacy plugin/u.test(error.message));
  assert.deepEqual(await snapshot(root), before);
});

function failCommit(root, sourceRoot, foreignFile = false) {
  // Isolate the Bun module mock in a subprocess so later tests use real filesystem APIs.
  const script = `
    import { mock } from "bun:test";
    import * as filesystem from "node:fs/promises";
    const original = { ...filesystem };
    mock.module("node:fs/promises", () => ({ ...original, rename: async (source, target) => {
      if (target === ${JSON.stringify(path.join(root, "Idea2Go-Validator"))}) {
        if (${foreignFile}) await original.writeFile(${JSON.stringify(path.join(root, ".agents", "appeared.txt"))}, "keep");
        throw new Error("injected late commit failure");
      }
      return original.rename(source, target);
    }}));
    const { installToProject } = await import(${JSON.stringify(path.join(SOURCE_ROOT, "installer-lib.mjs"))});
    try {
      await installToProject({ targetRoot: ${JSON.stringify(root)}, sourceRoot: ${JSON.stringify(sourceRoot)}, locale: "en" });
      throw new Error("Expected installation failure");
    } catch (error) {
      if (error.code !== "IDEA2GO-INSTALL-004" || !error.message.includes("injected late commit failure")) throw error;
    }
  `;
  execFileSync(process.execPath, ["-e", script], { cwd: root, stdio: "pipe" });
}

for (const inPlace of [false, true]) {
  test(`late commit failure rolls back only installed objects${inPlace ? " and keeps the in-place distribution" : ""}`, async () => {
    const root = await fixture();
    if (inPlace) await copyDistribution(root);
    const marker = path.join(root, ".agents", "notes.txt");
    await fs.mkdir(path.dirname(marker), { recursive: true });
    await fs.writeFile(marker, "user note");
    await fs.mkdir(path.join(root, ".codex"), { recursive: true });
    await fs.writeFile(path.join(root, ".codex", "other.json"), "other config");
    const before = await snapshot(root);
    failCommit(root, inPlace ? root : SOURCE_ROOT);
    assert.deepEqual(await snapshot(root), before);
  });
}

test("failed commit preserves a foreign file created in a newly created parent", async () => {
  const root = await fixture();
  failCommit(root, SOURCE_ROOT, true);
  assert.deepEqual(await snapshot(root), { ".agents": { "appeared.txt": Buffer.from("keep").toString("base64") } });
});

test("the installed launcher quotes absolute paths and approves without PATH from another cwd", async () => {
  const base = await fixture();
  const root = path.join(base, "Проект ' $HOME $(touch substitution-marker) `touch backtick-marker`");
  const bin = path.join(base, "Bun's каталог");
  await fs.mkdir(root);
  await fs.mkdir(bin);
  const bun = path.join(bin, "bun executable");
  await fs.copyFile(process.execPath, bun);
  await fs.chmod(bun, 0o755);
  const alias = path.join(base, "alias");
  await fs.symlink(root, alias);
  const home = path.join(base, "home");
  await fs.mkdir(home);
  execFileSync(bun, [path.join(SOURCE_ROOT, "install.mjs"), "--target", alias,
    "--locale", "en", "--agent", "mock", "--web-search", "false"],
  { cwd: base, env: { ...process.env, PATH: "/nonexistent", HOME: home } });
  // Idea2Go never writes into HOME. Bun itself keeps its transpiler cache in
  // ~/Library/Caches/bun; that runtime cache is the only permitted content.
  assert.deepEqual((await fs.readdir(home)).filter(name => name !== "Library"), []);
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);

  const launcherScript = await fs.readFile(path.join(root, "idea2go"), "utf8");
  assert.ok(launcherScript.includes("'\"'\"'"), "hostile characters must be shell-quoted");
  assert.ok(!launcherScript.includes(alias), "the launcher must not use the alias path");
  const execLine = launcherScript.split("\n").find(line => line.startsWith("exec "));
  assert.ok(execLine?.includes("idea2go.mjs"), "the launcher must call the installed CLI");

  const subdir = path.join(root, "nested");
  await fs.mkdir(subdir);
  execFileSync("/bin/sh", [path.join(root, "idea2go"), "approve"], {
    cwd: subdir, env: { ...process.env, PATH: "/nonexistent" }, encoding: "utf8"
  });
  assert.equal((await readJson(path.join(root, ".agents", "STATUS.json"))).revision, 1);
  for (const cwd of [base, root]) for (const marker of ["substitution-marker", "backtick-marker"]) {
    await assert.rejects(fs.access(path.join(cwd, marker)), { code: "ENOENT" });
  }
});
