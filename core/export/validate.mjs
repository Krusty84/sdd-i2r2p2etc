/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkImplementation } from "./implementation.mjs";
import { validatePackage } from "./package.mjs";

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
  try {
    const spec = path.dirname(fileURLToPath(import.meta.url));
    if ((await lstat(process.argv[1])).isSymbolicLink()) throw new Error("validate.mjs must be a regular file");
    const models = await validatePackage(spec, SPEC_RULES, warning => console.log(`WARN  ${warning}`));
    if (!options.implementation) {
      console.log("OK    Specification");
    } else if (!await checkImplementation(path.resolve(options.implementation), spec, models, options.strict)) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}
