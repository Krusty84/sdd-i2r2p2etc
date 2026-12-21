/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { isUtf8 } from "node:buffer";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { buildTraceabilityGraph, compareIds } from "../traceability/traceability.mjs";
import { languageFor, parseMarkers } from "./markers.mjs";

const SKIP = new Set([
  ".agents", ".git", "node_modules", "vendor", ".venv", "dist", "build", ".build", "target", "coverage"
]);

async function collectSources(directory, spec, files) {
  if (directory === spec) return;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && !SKIP.has(entry.name)) {
      await collectSources(file, spec, files);
    } else if (entry.isFile()) {
      const language = languageFor(path.extname(entry.name).slice(1));
      if (language) files.set(file, language);
    }
  }
}

export async function checkImplementation(directory, spec, models, strict) {
  if (!(await lstat(directory)).isDirectory()) throw new Error(`Invalid implementation directory: ${directory}`);
  const root = await realpath(directory);
  const files = new Map();
  if (!root.startsWith(spec + path.sep)) await collectSources(root, spec, files);
  const tasks = new Map(models.tasks.tasks.map(({ id }) => [id, { "@implements": [], "@verifies": [] }]));
  let failed = false;
  for (const file of [...files.keys()].sort()) {
    const bytes = await readFile(file);
    if (bytes.includes(0) || !isUtf8(bytes)) continue;
    const relative = path.relative(root, file).split(path.sep).join("/");
    for (const { marker, id, line, valid } of parseMarkers(bytes.toString("utf8"), files.get(file))) {
      const location = `${relative}:${line}`;
      if (!valid || !tasks.has(id)) {
        console.log(`ERROR ${location}  ${marker}  ${valid ? "unknown" : "invalid"} task ID ${id}`);
        failed = true;
        continue;
      }
      tasks.get(id)[marker].push(location);
    }
  }

  const graph = buildTraceabilityGraph(models);
  for (const node of graph.sort((a, b) => compareIds(a.expectation, b.expectation))) {
    for (const edge of node.requirements.sort((a, b) => compareIds(a.requirement, b.requirement))) {
      for (const id of edge.tasks) {
        console.log(`${node.expectation} → ${edge.requirement} → ${id}`);
        for (const [marker, locations] of Object.entries(tasks.get(id))) {
          if (!locations.length) {
            console.log(`${strict ? "ERROR " : "WARN  "}${id}  missing ${marker}`);
            if (strict) failed = true;
          }
          for (const location of locations) console.log(`OK    ${marker}  ${location}`);
        }
      }
    }
  }
  let code = 0, tests = 0, both = 0;
  for (const links of tasks.values()) {
    if (links["@implements"].length) code++;
    if (links["@verifies"].length) tests++;
    if (links["@implements"].length && links["@verifies"].length) both++;
  }
  const total = tasks.size;
  console.log(`Tasks ${total} | Code ${code}/${total} | Tests ${tests}/${total} | Both ${both}/${total}`);
  return !failed;
}
