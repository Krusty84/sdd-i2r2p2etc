#!/usr/bin/env bun

import process from "node:process";

import { formatError, Idea2GoError } from "./.agents/plugins/idea2go-workflow/runtime/errors.mjs";
import { validateExistingArtifacts } from "./.agents/plugins/idea2go-workflow/runtime/standalone-validator.mjs";

async function main() {
  if (process.argv.length > 2) {
    throw new Idea2GoError(
      "IDEA2GO-VALIDATION-003",
      "Idea2Go-Validator does not accept arguments."
    );
  }

  const result = await validateExistingArtifacts({ cwd: process.cwd() });
  const artifacts = result.artifacts.map(item => `- ${item.stage}: ${item.path}`);

  process.stdout.write([
    "Idea2Go-Validator: validation succeeded.",
    `Project: ${result.projectRoot}`,
    "Artifacts:",
    ...artifacts,
    ""
  ].join("\n"));
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${formatError(error)}\n`);
  process.exitCode = 1;
}
