/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { dlopen } from "bun:ffi";
import { mkdir, mkdtemp, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "../errors.mjs";
import { digest, readProjectText, TRACE } from "../storage/project-root.mjs";
import { loadTraceSchema } from "../storage/trace-store.mjs";
import { withProjectLock } from "../storage/transaction.mjs";
import { readProject } from "../validation/validator.mjs";
import { DOCUMENTS, validatePackage } from "./package.mjs";

async function snapshot(root) {
  const pluginRoot = path.join(root, ".agents", "idea2go");
  const project = await readProject(root, pluginRoot);
  if (project.problems.length) {
    const { file, error } = project.problems[0];
    throw new Idea2GoError(error.code ?? "IDEA2GO-VALIDATION-002", `${file}: ${error.message}`);
  }
  const files = {};
  const stages = project.workflow.stages.map(({ id, artifact, entityPrefix }) => {
    if (project.status.stages[id].state !== "approved" || !project.files.has(artifact)) {
      throw new Idea2GoError("IDEA2GO-STATE-001", `Export requires an approved ${artifact}.`);
    }
    files[DOCUMENTS[id]] = project.files.get(artifact);
    const { template, schema } = project.documents[id];
    return { id, entityPrefix, artifact: DOCUMENTS[id], template, schema };
  });
  const { locale, requirementsTable, tasksTable, taskExpectations } = project.messages;
  const messages = { locale, requirementsTable, tasksTable, taskExpectations };
  files["AGENTS.md"] = await readProjectText(root, path.join(pluginRoot, "templates", "AGENTS.md"));
  files["TRACE.json"] = project.files.get(TRACE);
  const rules = { stages, messages, traceSchema: await loadTraceSchema(pluginRoot) };
  return { files, rules, revision: project.status.revision, locale };
}

async function buildValidator(rules) {
  const build = await Bun.build({
    entrypoints: [path.join(import.meta.dir, "validate.mjs")],
    root: path.resolve(import.meta.dir, ".."),
    target: "node",
    format: "esm",
    define: { SPEC_RULES: JSON.stringify(rules) }
  });
  if (!build.success || build.outputs.length !== 1) throw new Error("Cannot bundle validate.mjs");
  return "#!/usr/bin/env node\n" + await build.outputs[0].text();
}

// A normal rename can replace an empty directory created after an existence check.
async function publish(source, target) {
  const mac = process.platform === "darwin";
  const libc = mac
    ? dlopen("/usr/lib/libSystem.B.dylib", { renamex_np: { args: ["cstring", "cstring", "u32"], returns: "i32" } })
    : dlopen("libc.so.6", { renameat2: { args: ["i32", "cstring", "i32", "cstring", "u32"], returns: "i32" } });
  try {
    const result = mac
      ? libc.symbols.renamex_np(source, target, 4) // RENAME_EXCL
      : libc.symbols.renameat2(-100, source, -100, target, 1); // AT_FDCWD, RENAME_NOREPLACE
    if (result === 0) return;
  } finally {
    libc.close();
  }

  // Some filesystems (including WSL mounts) lack exclusive rename. Reserve
  // the name with mkdir, which also rejects empty directories and dangling links.
  await mkdir(target, { mode: 0o700 });
  try {
    await rename(source, target);
  } catch (error) {
    await rmdir(target);
    throw error;
  }
}

export async function exportSpecification(root, target) {
  const { files, rules, revision, locale } = await withProjectLock(root, () => snapshot(root), true);
  files["validate.mjs"] = await buildValidator(rules);
  const temporary = await mkdtemp(path.join(path.dirname(target), ".idea2go-export-"));
  try {
    const manifest = { revision, locale, algorithm: "sha256", files: {} };
    for (const [name, content] of Object.entries(files)) {
      manifest.files[name] = digest(content);
      await writeFile(path.join(temporary, name), content, {
        flag: "wx", mode: name === "validate.mjs" ? 0o755 : 0o644
      });
    }
    await writeFile(path.join(temporary, "MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    await validatePackage(temporary, rules, warning => { throw new Error(warning); });
    await publish(temporary, target);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
  return { revision, locale };
}
