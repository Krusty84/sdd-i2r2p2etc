#!/usr/bin/env bun
/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Test-only CLI emulator for the mock adapter. It imitates the interaction
// surface Idea2Go expects from an agent CLI: one JSON result on stdout, a
// persisted session in the workspace, and scripted behaviour driven by the
// user message so tests stay deterministic:
//
//   MOCK:ASK               -> replies with a question
//   MOCK:REPLY <text>      -> replies with <text>
//   MOCK:WRITE <file>      -> copies <file> into the workspace artifact
//   MOCK:FAIL              -> exits 1 with a stderr message
//   MOCK:HANG              -> sleeps until killed (timeout/cancel tests)
//
// Everything else echoes the user message.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

function argument(args, name) {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

const args = process.argv.slice(2);
const workspace = argument(args, "--workspace") ?? process.cwd();
const stateDirectory = path.join(workspace, ".idea2go-mock");
const stateFile = path.join(stateDirectory, "state.json");

async function readState() {
  try {
    return JSON.parse(await readFile(stateFile, "utf8"));
  } catch {
    return { counter: 0, sessions: {} };
  }
}

const message = await readFile(argument(args, "--message-file"), "utf8");
const userSection = message.split("[User message]").at(-1) ?? "";
const userMessage = userSection.replace(/^\s*\n?/, "").trim();
const artifactMatch = message.match(/^Artifact: (.+)$/mu);
const artifact = artifactMatch?.[1]?.trim();

const state = await readState();
const requestedId = argument(args, "--session-id");
const sessionId = requestedId && state.sessions[requestedId]
  ? requestedId
  : `mock-session-${++state.counter}`;

state.sessions[sessionId] = (state.sessions[sessionId] ?? 0) + 1;
await mkdir(stateDirectory, { recursive: true });
await writeFile(stateFile, JSON.stringify(state, null, 2), "utf8");

if (userMessage.includes("MOCK:HANG")) {
  await new Promise(() => setTimeout(() => {}, 2147483647));
}
if (userMessage.includes("MOCK:FAIL")) {
  process.stderr.write("mock agent failure\n");
  process.exit(1);
}

let type = "message";
let content = `Mock reply to: ${userMessage.slice(0, 200)}`;

if (userMessage.includes("MOCK:ASK")) {
  type = "question";
  content = "Mock question: which requirements must the artifact cover?";
} else if (userMessage.startsWith("MOCK:REPLY ")) {
  content = userMessage.slice("MOCK:REPLY ".length);
} else if (userMessage.startsWith("MOCK:SLOWWRITE ") || userMessage.startsWith("MOCK:WRITE ")) {
  const slow = userMessage.startsWith("MOCK:SLOWWRITE ");
  const source = userMessage.slice(slow ? "MOCK:SLOWWRITE ".length : "MOCK:WRITE ".length).trim();
  const draft = await readFile(source, "utf8");
  await mkdir(path.dirname(path.join(workspace, artifact)), { recursive: true });
  await writeFile(path.join(workspace, artifact), draft, "utf8");
  content = `Draft written to ${artifact} from ${source}.`;
  // The slow variant keeps the process alive after writing so a test can edit
  // the project draft while the turn is still running.
  if (slow) {
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
}

process.stdout.write(JSON.stringify({
  type,
  content,
  sessionId,
  metadata: { turn: state.sessions[sessionId] }
}) + "\n");
