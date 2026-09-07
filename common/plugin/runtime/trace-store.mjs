import {
  open,
  readFile,
  rename,
  unlink
} from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "./errors.mjs";
import { assertSchema } from "./schema-validator.mjs";

function linkKey(link) {
  return `${link.source}\0${link.target}`;
}

function assertTraceIntegrity(trace, workflow) {
  const allowedPairs = new Set(
    workflow.stages.slice(0, -1).map((stage, index) =>
      `${stage.entityPrefix}\0${workflow.stages[index + 1].entityPrefix}`
    )
  );
  const seen = new Set();

  for (const link of trace.links) {
    const sourcePrefix = link.source.slice(0, link.source.indexOf("-"));
    const targetPrefix = link.target.slice(0, link.target.indexOf("-"));

    if (!allowedPairs.has(`${sourcePrefix}\0${targetPrefix}`)) {
      throw new Idea2GoError(
        "IDEA2GO-TRACE-009",
        `TRACE.json contains an invalid link: ${link.source} -> ${link.target}`
      );
    }

    const key = linkKey(link);
    if (seen.has(key)) {
      throw new Idea2GoError(
        "IDEA2GO-TRACE-009",
        `TRACE.json contains a duplicate link: ${link.source} -> ${link.target}`
      );
    }
    seen.add(key);
  }
}

async function loadTraceSchema(pluginRoot) {
  let raw;
  try {
    raw = await readFile(path.join(pluginRoot, "schemas", "trace.schema.json"), "utf8");
    return JSON.parse(raw);
  } catch (error) {
    throw new Idea2GoError("IDEA2GO-INTERNAL-003", `Cannot load TRACE schema: ${error.message}`);
  }
}

export async function readTrace(tracePath, { pluginRoot, workflow }) {
  let raw;
  try {
    raw = await readFile(tracePath, "utf8");
  } catch (error) {
    throw new Idea2GoError("IDEA2GO-TRACE-009", `Cannot read ${tracePath}: ${error.message}`);
  }

  let trace;
  try {
    trace = JSON.parse(raw);
  } catch (error) {
    throw new Idea2GoError("IDEA2GO-TRACE-009", `Malformed JSON in ${tracePath}: ${error.message}`);
  }

  const schema = await loadTraceSchema(pluginRoot);
  assertSchema(trace, schema, "IDEA2GO-TRACE-009");
  assertTraceIntegrity(trace, workflow);
  return trace;
}

export function assertStoredTraceMatches(trace, links) {
  const stored = trace.links.map(linkKey).sort();
  const expected = links.map(linkKey).sort();

  if (
    stored.length !== expected.length ||
    stored.some((key, index) => key !== expected[index])
  ) {
    throw new Idea2GoError(
      "IDEA2GO-TRACE-010",
      "TRACE.json does not match the validated artifact relationships."
    );
  }
}

export async function writeTraceAtomic(tracePath, trace, { pluginRoot, workflow, content }) {
  const schema = await loadTraceSchema(pluginRoot);
  assertSchema(trace, schema, "IDEA2GO-TRACE-009");
  assertTraceIntegrity(trace, workflow);

  const tempPath = `${tracePath}.tmp`;
  content ??= `${JSON.stringify(trace, null, 2)}\n`;
  let tempHandle;

  try {
    tempHandle = await open(tempPath, "wx", 0o600);
    await tempHandle.writeFile(content, "utf8");
    await tempHandle.sync();
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  } finally {
    await tempHandle?.close();
  }

  try {
    await rename(tempPath, tracePath);
    if (process.platform !== "win32") {
      const directoryHandle = await open(path.dirname(tracePath), "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    }
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}
