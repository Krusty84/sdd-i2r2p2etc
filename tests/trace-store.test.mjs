import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { loadWorkflow } from "../common/plugin/runtime/status-store.mjs";
import {
  assertStoredTraceMatches,
  readTrace,
  writeTraceAtomic
} from "../common/plugin/runtime/trace-store.mjs";
import { createInstalledProject, removeProject } from "./helpers.mjs";

test("reads the installed empty TRACE.json and writes links atomically", async () => {
  const project = await createInstalledProject();
  onTestFinished(() => removeProject(project.root));
  const tracePath = path.join(project.root, ".agents", "TRACE.json");
  const workflow = await loadWorkflow(project.pluginRoot);
  const options = { pluginRoot: project.pluginRoot, workflow };

  assert.deepEqual(await readTrace(tracePath, options), {
    schemaVersion: 1,
    links: []
  });

  const next = {
    schemaVersion: 1,
    links: [{ source: "EXP-001", target: "REQ-001" }]
  };
  await writeTraceAtomic(tracePath, next, options);

  assert.deepEqual(await readTrace(tracePath, options), next);
  await assert.rejects(readFile(`${tracePath}.tmp`, "utf8"), { code: "ENOENT" });
});

test("rejects malformed, duplicate, and non-adjacent links", async () => {
  for (const trace of [
    "{not json",
    JSON.stringify({
      schemaVersion: 1,
      links: [
        { source: "EXP-001", target: "REQ-001" },
        { target: "REQ-001", source: "EXP-001" }
      ]
    }),
    JSON.stringify({
      schemaVersion: 1,
      links: [{ source: "EXP-001", target: "TASK-001" }]
    })
  ]) {
    const project = await createInstalledProject();
    onTestFinished(() => removeProject(project.root));
    const tracePath = path.join(project.root, ".agents", "TRACE.json");
    const workflow = await loadWorkflow(project.pluginRoot);
    await writeFile(tracePath, trace, "utf8");

    await assert.rejects(
      readTrace(tracePath, { pluginRoot: project.pluginRoot, workflow }),
      error => error.code === "IDEA2GO-TRACE-009"
    );
  }
});

test("compares stored links without depending on order", () => {
  const links = [
    { source: "EXP-001", target: "REQ-001" },
    { source: "REQ-001", target: "TASK-001" }
  ];
  assert.doesNotThrow(() => assertStoredTraceMatches(
    { schemaVersion: 1, links: [...links].reverse() },
    links
  ));
  assert.throws(
    () => assertStoredTraceMatches({ schemaVersion: 1, links: links.slice(0, 1) }, links),
    error => error.code === "IDEA2GO-TRACE-010"
  );
});
