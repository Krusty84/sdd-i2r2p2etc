#!/usr/bin/env bun
/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Test-only fake of the Qwen Code CLI for the qwen-code adapter. It imitates
// the surface Idea2Go uses: `--version`, `sessions list --json`, `sandbox`,
// and one headless run whose stream-json output follows Qwen Code 0.30.3.
// Every headless call is recorded in <state>/calls.jsonl, and the moment that
// stands for "the model answered" in <state>/model-ran.jsonl. The behaviour
// of a headless run comes from the user message and from
// <state>/scenario.json:
//
//   init         overrides of the system/init event
//   events       JSONL events emitted before the result
//   result       overrides of the result event (null: no result event)
//   noTerminalReason   emit the result without terminal_reason
//   noIsError    emit the result without is_error
//   exitCode     process exit code (default 0)
//   stdout       replaces the whole stdout stream (raw text)
//   stderr       more stderr lines
//   banner       print the Seatbelt banner (default true); bannerProfile
//   hangMs       wait after the init event (timeout and cancel tests)
//   sleeper      start a long-lived child process (the sandboxed agent);
//                sleeperIgnoresTerm: the child ignores SIGTERM
//   write        { file, content }: a file written into the workspace
//   sessions     { stdout, exitCode }: overrides of `sessions list`
//   sandbox      { stdout, stderr, exitCode }: the `qwen sandbox` report;
//                verify: its confinement check line for `--verify`
//
// User message commands (the text after the last "[User message]"):
//
//   FAKE:REPLY <text>   replies with <text>
//   FAKE:ASK            replies with a question
//   FAKE:WRITE <source> copies <source> into the workspace artifact
//   FAKE:HANG           waits until killed
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const DEFAULT_SESSION_ID = "0199f0c1-2a3b-4c5d-8e6f-708192a3b4c5";
const TOOLS = ["web_fetch", "web_search", "run_shell_command", "monitor", "agent", "cron_create",
  "send_message", "skill", "tool_call", "read_file", "glob", "grep_search", "write_file", "edit"];
const RECORDED_ENV = ["QWEN_SANDBOX", "SEATBELT_PROFILE", "QWEN_SYSTEM_MD", "QWEN_SYSTEM_IDENTITY_MD",
  "QWEN_CODE_SAFE_MODE", "FAKE_QWEN_MARKER"];
const REMOVED_ENV = ["SANDBOX", "SANDBOX_ENFORCEMENT", "QWEN_CODE_SIMPLE"];
const WORKSPACE_CONFIG = [".qwen", ".env", ".mcp.json"];

const [, , stateDirectory, ...args] = process.argv;
const read = (name, fallback = "") => readFile(path.join(stateDirectory, name), "utf8").catch(() => fallback);
const append = (name, record) => appendFile(path.join(stateDirectory, name), JSON.stringify(record) + "\n");
const argument = name => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);

async function readStdin() {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

const version = (await read("version", "0.30.3")).trim();
if (args[0] === "--version") {
  process.stdout.write(`${version}\n`);
  process.exit(0);
}

const scenario = JSON.parse(await read("scenario.json", "{}"));

if (args[0] === "sandbox") {
  const report = scenario.sandbox ?? {
    stdout: "Boundary: tools; backend: auto → landlock (partial, ABI 10)\nFilesystem: workspace-write; workspace: /ws\n"
  };
  process.stdout.write(report.stdout ?? "Tool execution sandbox: none\nConfigure tools.executionSandbox in User or System settings.\n");
  // The confinement check runs only on request.
  if (args.includes("--verify")) process.stdout.write(report.verify ?? "PASS host-writable outside file denied\n");
  process.stderr.write(report.stderr ?? "");
  process.exit(report.exitCode ?? 0);
}

if (args[0] === "sessions" && args[1] === "list") {
  const listing = scenario.sessions ?? {};
  process.stdout.write(listing.stdout ?? await read("sessions.jsonl"));
  process.exit(listing.exitCode ?? 0);
}

// The headless run.
const message = await readStdin();
const cwd = process.cwd();
const env = Object.fromEntries(RECORDED_ENV.map(name => [name, process.env[name] ?? null]));
await append("calls.jsonl", {
  args, cwd, stdin: message, env,
  // Variables of the Idea2Go environment that reached the CLI unchanged.
  leftoverEnv: REMOVED_ENV.filter(name => name in process.env),
  workspaceConfig: WORKSPACE_CONFIG.filter(name => existsSync(path.join(cwd, name)))
});

const mode = argument("--approval-mode");
if (args.includes("--yolo") || args.includes("-y") || (mode !== undefined && mode !== "auto-edit")) {
  process.stderr.write(`fake qwen: refuses the approval mode of: ${args.join(" ")}\n`);
  process.exit(64);
}

const sessions = (await read("sessions.jsonl")).split("\n").filter(line => line.trim() !== "")
  .map(line => JSON.parse(line).sessionId);
const requested = argument("--resume");
if (requested !== undefined && !sessions.includes(requested)) {
  process.stderr.write(`No saved session found with ID ${requested}. Run \`qwen --resume\` without an ID to choose from existing sessions.\n`);
  process.exit(1);
}
const sessionId = requested ?? (await read("session-id", DEFAULT_SESSION_ID)).trim();
await append("sessions.jsonl", { sessionId, cwd, filePath: path.join(stateDirectory, "chats", `${sessionId}.jsonl`) });

if (scenario.banner !== false) {
  process.stderr.write(`using macos seatbelt (profile: ${scenario.bannerProfile ?? "permissive-open"}) ...\n`);
}
if (typeof scenario.stdout === "string") {
  process.stdout.write(scenario.stdout);
  process.stderr.write(scenario.stderr ?? "");
  process.exit(scenario.exitCode ?? 0);
}

const excluded = (argument("--exclude-tools") ?? "").split(",").filter(Boolean);
const safeMode = args.includes("--safe-mode");
const tools = TOOLS.filter(tool => !excluded.includes(tool) && (safeMode ? tool !== "web_search" : true));
emit({
  type: "system", subtype: "init", uuid: sessionId, session_id: sessionId, cwd, tools, mcp_servers: [],
  model: argument("--model") ?? "fake-model", permission_mode: mode ?? "auto", slash_commands: [],
  qwen_code_version: version, agents: [], ...scenario.init
});

const userMessage = (message.split("[User message]").at(-1) ?? "").replace(/^\s*\n?/, "").trim();
// A draft that the agent wrote before the turn ended.
if (typeof scenario.write === "object") {
  const target = path.join(cwd, scenario.write.file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, scenario.write.content, "utf8");
}

const reply = () => {
  if (userMessage.includes("FAKE:HANG")) return new Promise(() => {});
  // The child stays in the process group of the fake, like the sandboxed CLI.
  if (scenario.sleeper) {
    const seconds = scenario.sleeper === true ? "60" : scenario.sleeper;
    spawn("sh", ["-c", scenario.sleeperIgnoresTerm ? `trap '' TERM; exec sleep ${seconds}` : `exec sleep ${seconds}`],
      { stdio: "ignore" });
  }
  return sleep(scenario.hangMs ?? 0);
};
await reply();
await append("model-ran.jsonl", { sessionId });

if (userMessage.startsWith("FAKE:WRITE ")) {
  const artifact = message.match(/^Artifact: (.+)$/mu)?.[1]?.trim();
  const target = path.join(cwd, artifact);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, await readFile(userMessage.slice("FAKE:WRITE ".length).trim(), "utf8"), "utf8");
}

let text = `Fake reply to: ${userMessage.slice(0, 80)}`;
if (userMessage.startsWith("FAKE:REPLY ")) text = userMessage.slice("FAKE:REPLY ".length);
if (userMessage.includes("FAKE:ASK")) text = "Fake question: which expectations must the artifact cover?";

for (const event of Array.isArray(scenario.events) ? scenario.events : []) emit(event);
if (scenario.result !== null) {
  const result = {
    type: "result", subtype: "success", uuid: sessionId, session_id: sessionId, is_error: false,
    terminal_reason: "completed", duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: text,
    usage: { input_tokens: 1, output_tokens: 1 }, permission_denials: [], ...scenario.result
  };
  if (scenario.noTerminalReason === true) delete result.terminal_reason;
  if (scenario.noIsError === true) delete result.is_error;
  emit(result);
}
process.stderr.write(scenario.stderr ?? "");
process.exit(scenario.exitCode ?? 0);
