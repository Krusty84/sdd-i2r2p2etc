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

import { installToProject, SKILL_NAMES } from "../installer-lib.mjs";
import { copyDistribution, readJson, SOURCE_ROOT, VALID_IDEA_EN, writeArtifact } from "./helpers.mjs";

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

for (const relative of [".agents/idea2go", ".agents/TRANSACTION.json", ".agents/TRANSACTION.json.tmp",
  ...SKILL_NAMES.map(name => `.agents/skills/${name}`),
  ".agents/STATUS.json", ".agents/TRACE.json", ".agents/config.json", ".codex/config.toml", ".codex/hooks.json", "Idea2Go-Validator"]) {
  test(`create-only conflict preserves every byte: ${relative}`, async () => {
    const root = await fixture();
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await fs.writeFile(path.join(root, relative), "user-owned");
    const before = await snapshot(root);
    await assert.rejects(installToProject({ targetRoot: root, locale: "ru" }), error => error.code === "IDEA2GO-INSTALL-001");
    assert.deepEqual(await snapshot(root), before);
  });
}

for (const relative of [".agents", ".agents/skills", ".codex"]) {
  test(`rejects a symlink parent without touching its target: ${relative}`, async () => {
    const root = await fixture();
    const outside = await fixture();
    await fs.writeFile(path.join(outside, "keep"), "outside");
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await fs.symlink(outside, path.join(root, relative));
    const before = await snapshot(root);
    await assert.rejects(installToProject({ targetRoot: root, locale: "en" }), error => error.code === "IDEA2GO-INSTALL-002");
    assert.deepEqual(await snapshot(root), before);
    assert.deepEqual(await fs.readdir(outside), ["keep"]);
  });
}

test("a v1 project must be migrated explicitly before installation", async () => {
  const root = await fixture();
  await fs.mkdir(path.join(root, ".agents"));
  await fs.writeFile(path.join(root, ".agents/STATUS.json"), '{"schemaVersion":1}');
  const before = await snapshot(root);
  await assert.rejects(installToProject({ targetRoot: root, locale: "en" }), /requires migration/);
  assert.deepEqual(await snapshot(root), before);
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
    error.code === "IDEA2GO-INSTALL-007" && /disable the old Idea2Go plugin/u.test(error.message));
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
        if (${foreignFile}) await original.writeFile(${JSON.stringify(path.join(root, ".codex", "appeared.txt"))}, "keep");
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
  test(`late commit failure rolls back only installed objects${inPlace ? " and restores distribution config" : ""}`, async () => {
    const root = await fixture();
    if (inPlace) await copyDistribution(root);
    const marker = path.join(root, ".agents", "skills", "other", "SKILL.md");
    await fs.mkdir(path.dirname(marker), { recursive: true });
    await fs.writeFile(marker, "other skill");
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
  assert.deepEqual(await snapshot(root), { ".codex": { "appeared.txt": Buffer.from("keep").toString("base64") } });
});

test("canonical absolute hook commands quote Bun and handler paths and run from another cwd without PATH", async () => {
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
  const profile = path.join(base, "profile");
  await fs.mkdir(path.join(profile, "plugins", "cache"), { recursive: true });
  await fs.writeFile(path.join(profile, "config.toml"), "# untouched\n");
  await fs.writeFile(path.join(profile, "plugins", "cache", "keep"), "cached content");
  const before = await snapshot(profile);
  execFileSync(bun, [path.join(SOURCE_ROOT, "install.mjs"), "--target", alias,
    "--locale", "en", "--model", "gpt-5.6-sol", "--reasoning-effort", "high", "--web-search", "false"],
  { cwd: base, env: { ...process.env, PATH: "/nonexistent", CODEX_HOME: profile } });
  assert.deepEqual(await snapshot(profile), before);
  await writeArtifact(root, "IDEA.md", VALID_IDEA_EN);
  const hooks = await readJson(path.join(root, ".codex", "hooks.json"));
  const command = hooks.hooks.UserPromptSubmit[0].hooks[0].command;
  assert.ok(command.includes("'\"'\"'"));
  assert.ok(!command.includes(alias));
  const subdir = path.join(root, "nested");
  await fs.mkdir(subdir);
  const result = JSON.parse(execFileSync("/bin/sh", ["-c", command], {
    cwd: base, env: { PATH: "/nonexistent", PLUGIN_ROOT: "/incorrect" },
    input: JSON.stringify({ cwd: subdir, prompt: "$idea2go-approve", permission_mode: "default" }), encoding: "utf8",
  }));
  assert.equal((await readJson(path.join(root, ".agents", "STATUS.json"))).revision, 1, JSON.stringify(result));
  for (const cwd of [base, root]) for (const marker of ["substitution-marker", "backtick-marker"]) {
    await assert.rejects(fs.access(path.join(cwd, marker)), { code: "ENOENT" });
  }
});
