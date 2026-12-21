/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { isUtf8 } from "node:buffer";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { languageFor, parseMarkers } from "./markers.mjs";

const SKIP = new Set([
  ".agents", ".git", "node_modules", "vendor", ".venv", "dist", "build", ".build", "target", "coverage",
  "examples", "samples", "docs"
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
  const diagnostics = [];
  try {
    if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid implementation directory");
    const root = await realpath(directory);
    const files = new Map();
    if (!root.startsWith(spec + path.sep)) await collectSources(root, spec, files);
    const tasks = new Map(models.tasks.tasks.map(({ id }) => [id, { "@implements": [], "@verifies": [] }]));
    for (const file of [...files.keys()].sort()) {
      const bytes = await readFile(file);
      if (bytes.includes(0) || !isUtf8(bytes)) continue;
      const relative = path.relative(root, file).split(path.sep).join("/");
      for (const { marker, id, line, valid } of parseMarkers(bytes.toString("utf8"), files.get(file))) {
        const location = `${relative}:${line}`;
        if (!valid || !tasks.has(id)) {
          diagnostics.push({ level: "ERROR", code: "MARKER_ID", file: relative, line, id,
            message: `${location}  ${marker}  ${valid ? "unknown" : "invalid"} task ID ${id}` });
          continue;
        }
        tasks.get(id)[marker].push({ path: relative, line });
      }
    }

    for (const [id, links] of tasks) {
      for (const [marker, locations] of Object.entries(links)) {
        if (!locations.length) {
          diagnostics.push({ level: strict ? "ERROR" : "WARN", code: "MISSING_LINK", id, marker,
            message: `${id}  missing ${marker}` });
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
    return { state: "complete", sites: Object.fromEntries(tasks), diagnostics,
      counts: { total, code, tests, both, gaps: total - both } };
  } catch (error) {
    const file = error.path ? path.relative(directory, error.path).split(path.sep).join("/") || "." : undefined;
    const message = error.syscall ? `${error.code}: ${error.syscall} failed` : error.message;
    diagnostics.push({ level: "ERROR", code: error.code ?? "SCAN_FAILED", file,
      message: [file, message].filter(Boolean).join("  ") });
    return { state: "incomplete", sites: {}, counts: null, diagnostics };
  }
}

export function printImplementation(result) {
  const { implementation: { sites, counts }, diagnostics, graph } = result;
  const printed = new Set();
  for (const diagnostic of diagnostics.filter(item => item.level === "ERROR" && item.code !== "MISSING_LINK")) {
    console.log(`ERROR ${diagnostic.message}`);
  }
  if (!counts) return;
  for (const node of graph) {
    for (const edge of node.requirements) {
      for (const id of edge.tasks) {
        console.log(`${node.expectation} → ${edge.requirement} → ${id}`);
        for (const [marker, locations] of Object.entries(sites[id])) {
          const gap = diagnostics.find(item => item.id === id && item.marker === marker);
          if (gap && !printed.has(gap)) {
            console.log(`${gap.level.padEnd(6)}${gap.message}`);
            printed.add(gap);
          }
          for (const { path, line } of locations) console.log(`OK    ${marker}  ${path}:${line}`);
        }
      }
    }
  }
  const { total, code, tests, both } = counts;
  console.log(`Tasks ${total} | Code ${code}/${total} | Tests ${tests}/${total} | Both ${both}/${total}`);
}
