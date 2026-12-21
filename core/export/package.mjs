/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

import { digest } from "../storage/project-root.mjs";
import { assertStoredTraceMatches, assertTraceIntegrity } from "../storage/trace-store.mjs";
import { buildTraceabilityLinks } from "../traceability/traceability.mjs";
import { validateDocument } from "../validation/document.mjs";

export const DOCUMENTS = { idea: "IDEA.md", requirements: "REQUIREMENTS.md", tasks: "TASKS.md" };
const REQUIRED = [...Object.values(DOCUMENTS), "AGENTS.md", "TRACE.json", "validate.mjs"];

async function readBytes(directory, name) {
  const file = path.join(directory, name);
  if (!(await lstat(file)).isFile()) throw new Error(`${name} must be a regular file`);
  return readFile(file);
}

function parseManifest(bytes, locale) {
  const manifest = JSON.parse(bytes.toString("utf8"));
  if (!Number.isSafeInteger(manifest?.revision) || manifest.revision < 0 ||
      manifest.locale !== locale || manifest.algorithm !== "sha256" ||
      Object.keys(manifest).length !== 4 || !manifest.files || typeof manifest.files !== "object") {
    throw new Error("invalid manifest");
  }
  for (const name of REQUIRED) {
    const hash = manifest.files[name];
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/u.test(hash)) {
      throw new Error(`missing or invalid SHA-256 for ${name}`);
    }
  }
  if (Object.keys(manifest.files).length !== REQUIRED.length) throw new Error("unexpected file entry");
  return manifest;
}

export async function validatePackage(directory, { stages, messages, traceSchema }, warn = () => {}, observe = () => {}) {
  let name = "MANIFEST.json";
  const contents = new Map();
  for (const file of [name, ...REQUIRED]) observe({ file, status: "NOT_CHECKED" });
  try {
    const manifest = parseManifest(await readBytes(directory, name), messages.locale);
    observe({ file: name, status: "OK", revision: manifest.revision });
    for (name of REQUIRED) {
      const bytes = await readBytes(directory, name);
      const mismatch = digest(bytes) !== manifest.files[name];
      if (mismatch) {
        if (!name.endsWith(".md")) throw new Error("checksum mismatch");
        warn(`${name}  checksum mismatch`);
      }
      observe({ file: name, status: mismatch ? "WARN" : "OK" });
      if (name !== "validate.mjs") {
        const text = bytes.toString("utf8");
        if (!Buffer.from(text).equals(bytes)) throw new Error("invalid UTF-8");
        contents.set(name, text);
      }
    }

    const models = {};
    for (const stage of stages) {
      name = DOCUMENTS[stage.id];
      validateDocument({ models, messages }, stage, contents.get(name), stage.template, stage.schema, true);
    }
    name = "TRACE.json";
    const trace = JSON.parse(contents.get(name));
    assertTraceIntegrity(trace, { stages }, traceSchema);
    if (trace.revision !== manifest.revision) throw new Error("revision differs from MANIFEST.json");
    assertStoredTraceMatches(trace, buildTraceabilityLinks(models));
    return models;
  } catch (error) {
    observe({ file: name, status: "ERROR" });
    const message = error.syscall ? `${error.code}: ${error.syscall} failed` : error.message;
    const id = message.match(/\b(?:EXP|REQ|TASK)-[0-9]+\b/u)?.[0];
    const line = id ? contents.get(name)?.split(/\r?\n/u).findIndex(text => text.startsWith(`### ${id} `)) : -1;
    throw Object.assign(new Error(`${name}  ${message}`), {
      code: error.code, file: name, id, line: line >= 0 ? line + 1 : undefined
    });
  }
}
