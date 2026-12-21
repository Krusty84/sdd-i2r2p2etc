/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkImplementation, printImplementation } from "./implementation.mjs";
import { validatePackage } from "./package.mjs";
import { buildTraceabilityGraph, buildTraceabilityLinks, compareIds } from "../traceability/traceability.mjs";
import { writeReport } from "./report.mjs";

function parseOptions(args) {
  let implementation;
  let strict = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--implementation" && !implementation) {
      implementation = args[++i];
      if (!implementation?.trim() || implementation.startsWith("-")) return;
    } else if (args[i] === "--strict" && !strict) {
      strict = true;
    } else {
      return;
    }
  }
  if (!strict || implementation) return { implementation, strict };
}

const options = parseOptions(process.argv.slice(2));
if (!options) {
  console.error("Usage: node validate.mjs [--implementation <directory> [--strict]]");
  process.exitCode = 2;
} else {
  const spec = path.dirname(fileURLToPath(import.meta.url));
  const result = {
    checkedAt: new Date().toISOString(), locale: SPEC_RULES.messages.locale, revision: null,
    mode: !options.implementation ? "specification" : options.strict ? "strict" : "implementation",
    status: "OK", files: [], diagnostics: [], models: null, graph: [], links: [],
    implementation: { state: "not-checked", sites: {}, counts: null }
  };
  try {
    if ((await lstat(process.argv[1])).isSymbolicLink()) throw new Error("validate.mjs must be a regular file");
    result.models = await validatePackage(spec, SPEC_RULES, message => {
      result.diagnostics.push({ level: "WARN", code: "CHECKSUM", file: message.split("  ")[0], message });
      console.log(`WARN  ${message}`);
    }, event => {
      if (event.revision !== undefined) result.revision = event.revision;
      const previous = result.files.find(item => item.file === event.file);
      if (previous) previous.status = event.status;
      else result.files.push({ file: event.file, status: event.status });
    });
    result.graph = buildTraceabilityGraph(result.models).sort((a, b) => compareIds(a.expectation, b.expectation));
    for (const node of result.graph) node.requirements.sort((a, b) => compareIds(a.requirement, b.requirement));
    result.links = buildTraceabilityLinks(result.models);
    if (!options.implementation) {
      console.log("OK    Specification");
    } else {
      result.implementation.state = "incomplete";
      const { diagnostics, ...implementation } = await checkImplementation(
        path.resolve(options.implementation), spec, result.models, options.strict);
      result.implementation = implementation;
      result.diagnostics.push(...diagnostics);
      printImplementation(result);
    }
  } catch (error) {
    // Filesystem errors include absolute host paths. Keep only the operation and code.
    const message = error.syscall ? `${error.code}: ${error.syscall} failed` : error.message;
    result.diagnostics.push({ level: "ERROR", code: error.code, file: error.file, line: error.line, id: error.id, message });
    console.error(`ERROR ${message}`);
  }
  result.status = result.diagnostics.some(item => item.level === "ERROR") ? "ERROR"
    : result.diagnostics.length ? "WARN" : "OK";
  process.exitCode = result.status === "ERROR" ? 1 : 0;
  try {
    const report = await writeReport(spec, result);
    console.log(`Report: ${report}`);
  } catch (error) {
    console.error(`ERROR Cannot write traceability.html: ${error.message}. Previous report, if present, is stale.`);
    process.exitCode = 1;
  }
}
