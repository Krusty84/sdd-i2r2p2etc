/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";
import { lstat, rm, unlink } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { assertRunOk, classifyReply, parseJsonl, validateConfigSection } from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

const AGENT = "Qwen Code";
const LAUNCHER = fileURLToPath(new URL("./launcher.mjs", import.meta.url));
const APPROVAL_MODE = "auto-edit";
const SEATBELT_PROFILE = "permissive-open";

// Verified against Qwen Code 0.30.3 (upstream tag v0.30.3, the official
// documentation, and CLI tests). Later versions run because every turn
// verifies the effective permission posture before the model starts.
const MIN_VERSION = Object.freeze([0, 30, 3]);
// The versions with documented exit paths that emit a result without
// terminal_reason (slash-command replies, startup authentication failures).
const VERSIONS_WITHOUT_TERMINAL_REASON = new Set(["0.30.3"]);

// The tools the specification stages need: read and edit.
const READ_EDIT_TOOLS = Object.freeze(["read_file", "glob", "grep_search", "write_file", "edit"]);
const WEB_TOOL = "web_fetch";
// Every other built-in tool of 0.30.3. Each one executes commands, reaches
// the network, spawns agents, schedules work, or persists state outside the
// workspace. --safe-mode honors this flag (--core-tools is ignored there).
const EXCLUDED_TOOLS = Object.freeze([
  "run_shell_command", "monitor", "web_fetch", "web_search", "agent", "task",
  "list_agents", "task_stop", "send_message", "skill", "tool_call", "tool_search",
  "read_mcp_resource", "manage_memory", "search_memory", "save_memory",
  "notebook_edit", "zoom_image", "get_goal", "update_goal", "propose_goal",
  "report_findings", "enter_worktree", "exit_worktree", "record_artifact",
  "artifact", "image_gen", "cron_create", "cron_list", "cron_delete",
  "loop_wakeup", "prune_tool_result", "ask_user_question",
  "ask_user_question_async", "wait_for_user_input", "enter_plan_mode",
  "exit_plan_mode", "list_directory", "todo_write", "lsp", "workflow",
  "create_sub_session", "list_sub_sessions", "wait_for_sub_sessions",
  "team_create", "team_delete", "team_plan_approval", "task_create",
  "task_update", "task_list", "request_shutdown", "advisor", "autofix_pr",
  "display_image", "record_source", "exec", "structured_output"
]);

// Documented terminal_reason values other than "completed"
// (docs/users/features/headless.md).
const FAILED_REASONS = Object.freeze({
  max_tokens: "the model output reached the token limit",
  model_refusal: "the model refused the request",
  hook_stopped: "a hook stopped the turn",
  tool_ended_turn: "a tool ended the turn",
  session_token_limit: "the session token limit was reached",
  user_prompt_blocked: "the prompt was blocked",
  loop_detected: "a tool-call loop was detected",
  prompt_too_long: "the prompt exceeds the context window",
  api_error: "the model API returned an error",
  budget_exceeded: "a run budget was exceeded",
  cancelled: "Qwen Code cancelled the turn",
  structured_output_missing: "structured output is missing",
  execution_error: "Qwen Code failed during execution"
});
const UNCLASSIFIED_REASON = "unclassified reason";

// Startup and runtime authentication failures of the CLI.
const AUTH_FAILURE = /credentials are no longer valid|No auth type is selected|re-authenticate with the correct type|Missing API key|environment variable not found|Invalid auth method|\[API Error: [^\]]*(?:401|403|Unauthorized|Forbidden|unauthenticated|invalid_token|invalid_grant)/iu;

// Qwen Code treats a non-UUID --resume value as a session title.
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

// Folder trust is off by default, so the CLI honors Qwen configuration that
// the agent itself can write into its workspace. None of it may exist when a
// turn starts.
const WORKSPACE_CONFIG = Object.freeze([".qwen", ".env", ".mcp.json"]);

function parseVersion(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/u.exec(text ?? "");
  return match ? match.slice(1).map(Number) : null;
}

function isAtLeast(version, minimum) {
  for (let index = 0; index < version.length; index += 1) {
    if (version[index] !== minimum[index]) return version[index] > minimum[index];
  }
  return true;
}

// Qwen Code reads its configuration from the environment, from .env files
// (which never override an exported variable), and from the workspace. The
// pins below make the Idea2Go restrictions win over all of them.
function childEnvironment() {
  const env = { ...process.env };
  for (const name of ["SANDBOX", "SANDBOX_ENFORCEMENT", "QWEN_CODE_SIMPLE"]) delete env[name];
  env.QWEN_CODE_SAFE_MODE = "1";
  env.QWEN_SYSTEM_MD = "0";
  env.QWEN_SYSTEM_IDENTITY_MD = "0";
  if (process.platform === "darwin") {
    // QWEN_SANDBOX overrides the --sandbox flag; a custom profile name loads
    // a profile file from the Qwen settings directory.
    env.QWEN_SANDBOX = "sandbox-exec";
    env.SEATBELT_PROFILE = SEATBELT_PROFILE;
  } else {
    // Linux: only the operator-configured tool execution sandbox is accepted.
    env.QWEN_SANDBOX = "false";
  }
  return env;
}

async function removeWorkspaceConfig(workspace) {
  for (const name of WORKSPACE_CONFIG) {
    const target = path.join(workspace, name);
    let stat;
    try {
      stat = await lstat(target);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (stat.isDirectory()) {
      await rm(target, { recursive: true, force: true });
    } else {
      await unlink(target);
    }
  }
}

function stderrTail(stderr) {
  const lines = stderr.trim().split("\n").filter(line => line.trim() !== "");
  return lines.length ? `\n${lines.slice(-20).join("\n")}` : "";
}

// The system/init event reports what the CLI will actually run with.
function postureFailure(init, { webSearch, seatbelt }) {
  const violation = message => ({ code: "IDEA2GO-SECURITY-001", message });
  if (init.permission_mode !== APPROVAL_MODE) {
    return violation(`the effective permission mode is ${JSON.stringify(init.permission_mode)}, expected "${APPROVAL_MODE}"`);
  }
  const tools = Array.isArray(init.tools) ? init.tools : [];
  const allowed = webSearch ? [...READ_EDIT_TOOLS, WEB_TOOL] : READ_EDIT_TOOLS;
  const unexpected = tools.filter(tool => !allowed.includes(tool));
  if (unexpected.length > 0) {
    return violation(`tools outside the Idea2Go allowlist are registered: ${unexpected.join(", ")}`);
  }
  const missing = READ_EDIT_TOOLS.filter(tool => !tools.includes(tool));
  if (missing.length > 0) {
    return { code: "IDEA2GO-AGENT-003", message: `Qwen Code does not offer the tools needed to prepare a specification (missing: ${missing.join(", ")})` };
  }
  if (!Array.isArray(init.mcp_servers) || init.mcp_servers.length > 0) {
    return violation("MCP servers are active");
  }
  if (process.platform === "darwin" && seatbelt !== SEATBELT_PROFILE) {
    return violation("the macOS Seatbelt sandbox is not applied");
  }
  return null;
}

// The last main-agent message that carries text. Reasoning (thinking blocks)
// and tool results never enter the response.
function responseText(events) {
  let text = null;
  for (const event of events) {
    if (event.type !== "assistant" || event.parent_tool_use_id) continue;
    const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
    const joined = blocks.filter(block => block?.type === "text").map(block => block.text).join("");
    if (joined.trim() !== "") text = joined;
  }
  return text;
}

function listedSessions(stdout) {
  try {
    return stdout.split("\n").filter(line => line.trim() !== "").map(line => JSON.parse(line).sessionId);
  } catch {
    return null;
  }
}

/**
 * Qwen Code adapter (QwenLM/qwen-code). Every turn is one headless process:
 *
 *   qwen --input-format text --output-format stream-json --approval-mode auto-edit
 *         --safe-mode --exclude-tools <every other built-in tool>
 *         [--sandbox sandbox-exec] [--model M] [--resume <session-id>]
 *
 * with the rendered message on stdin and cwd set to the isolated workspace.
 * The approval mode alone does not confine writes (auto-edit approves a write
 * to any path), so a turn runs only inside a filesystem sandbox: the built-in
 * Seatbelt sandbox on macOS, the tool execution sandbox that the user
 * configured (`tools.executionSandbox`) on Linux, verified by the CLI before
 * the turn (`qwen sandbox --verify`). The first output line
 * (`system/init`) reports the effective permission mode, the registered tools,
 * and the MCP servers; a turn that disagrees with the Idea2Go policy is
 * stopped before the model runs.
 *
 * The CLI is started through launcher.mjs: it re-executes itself inside the
 * sandbox, and only a process-group signal stops the sandboxed agent too.
 *
 * Session id: `session_id` of the `system/init` event. A saved id is resumed
 * with --resume only after `qwen sessions list --json` confirms it for this
 * workspace.
 */
export default class QwenCodeAdapter extends AgentAdapter {
  async #locate() {
    return resolveExecutable(this.manifest.executable, this.config.executable);
  }

  async getVersion() {
    const executable = await this.#locate();
    if (!executable) return null;
    const handle = spawnProcess({ executable, args: ["--version"], timeoutMs: 15000 });
    const run = await handle.done;
    if (run.code !== 0 || !run.stdout.trim()) return null;
    return run.stdout.trim();
  }

  async detect() {
    const executable = await this.#locate();
    if (!executable) return { available: false, executable: null, version: null };
    const version = await this.getVersion();
    return { available: version !== null, executable, version };
  }

  async getCapabilities() {
    return {
      headless: true,
      structuredOutput: true,
      streaming: true,
      sessionResume: true,
      modelSelection: true,
      reasoningEffort: false,
      toolRestrictions: true,
      // --safe-mode is required (the only verified switch that forbids
      // hooks, extensions and MCP servers), and it removes the web_search
      // tool. Direct URL retrieval (web_fetch) still follows the stage policy.
      internetSearch: false,
      attachments: false
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, {
      executable: "string",
      model: "string",
      timeoutMs: "integer",
      contextWindowTokens: "integer"
    }, "qwen-code");
  }

  async startSession(request) {
    return { sessionId: randomUUID(), nativeSessionId: null };
  }

  async resumeSession(sessionId, { workspace } = {}) {
    const unavailable = reason => new AgentError("IDEA2GO-AGENT-006",
      `The saved Qwen Code session cannot be resumed (${reason}).`);
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) {
      throw unavailable("invalid session id");
    }
    const executable = await this.#locate();
    if (!executable) throw unavailable("Qwen Code is not installed");
    const run = await spawnProcess({
      executable, args: ["sessions", "list", "--json", "--limit", "1000"],
      cwd: workspace, timeoutMs: 30000
    }).done;
    const sessions = run.code === 0 && !run.timedOut && !run.overflow ? listedSessions(run.stdout) : null;
    if (!sessions || !sessions.includes(sessionId)) {
      throw unavailable("it no longer exists in this workspace, or Qwen Code cannot list it");
    }
    return { sessionId, nativeSessionId: sessionId };
  }

  // Linux: the tool execution sandbox exists only through the user or system
  // settings, so the CLI verifies the boundary before every turn: with
  // --verify it runs a payload inside the sandbox that tries to write a file
  // outside the workspace.
  async #assertExecutionSandbox(executable, workspace, env) {
    const run = await spawnProcess({
      executable, args: ["sandbox", "--verify"], cwd: workspace, env, timeoutMs: 30000
    }).done;
    const boundary = /^Boundary: tools; backend: \S+ → \S+ \(\S+/mu.test(run.stdout);
    const filesystem = /^Filesystem: (\S+); workspace: /mu.exec(run.stdout);
    const confined = /^PASS host-writable outside file denied$/mu.test(run.stdout);
    if (run.code !== 0 || !boundary || filesystem?.[1] !== "workspace-write" || !confined) {
      const reported = (run.stderr.trim() || run.stdout.trim()).split("\n")[0];
      throw new AgentError("IDEA2GO-SECURITY-001",
        "Qwen Code does not run inside a filesystem sandbox that allows writes only to the workspace, " +
        "and Idea2Go does not run it without one: " +
        "the auto-edit approval mode approves file writes outside the workspace.\n" +
        `qwen sandbox --verify reported: ${reported || `exit code ${run.code}`}\n` +
        "Enable the tool execution sandbox in the Qwen Code user or system settings " +
        '(tools.executionSandbox with bwrap or Landlock and filesystem "workspace-write"), then retry.');
    }
  }

  async cancel(session) {
    if (session?.handle) {
      session.handle.cancel();
      return true;
    }
    return false;
  }

  async closeSession(session) {
    if (session?.handle) session.handle.cancel();
    session.handle = null;
  }

  async sendMessage(session, request, options = {}) {
    const executable = await this.#locate();
    if (!executable) {
      throw new AgentError("IDEA2GO-AGENT-003",
        "The qwen executable was not found. Install Qwen Code or set agents.qwen-code.executable to the CLI path.");
    }
    await this.validateConfig();

    const version = await this.getVersion();
    const parsed = parseVersion(version);
    if (!parsed) {
      throw new AgentError("IDEA2GO-AGENT-003", `Cannot determine the Qwen Code version (qwen --version printed: ${JSON.stringify(version)}).`);
    }
    if (!isAtLeast(parsed, MIN_VERSION)) {
      throw new AgentError("IDEA2GO-AGENT-003",
        `Incompatible Qwen Code version ${parsed.join(".")}; Idea2Go requires ${MIN_VERSION.join(".")} or newer.`);
    }
    if (process.platform !== "darwin" && process.platform !== "linux") {
      throw new AgentError("IDEA2GO-SECURITY-001",
        `Qwen Code runs through Idea2Go only on macOS and Linux: no verified filesystem sandbox exists on ${process.platform}.`);
    }

    const workspace = request.context.workspace;
    const webSearch = request.context.webSearch === true;
    await removeWorkspaceConfig(workspace);

    const env = childEnvironment();
    const excluded = (webSearch ? EXCLUDED_TOOLS.filter(tool => tool !== WEB_TOOL) : EXCLUDED_TOOLS).join(",");
    const args = ["--input-format", "text", "--output-format", "stream-json",
      "--approval-mode", APPROVAL_MODE, "--safe-mode", "--exclude-tools", excluded];
    if (process.platform === "darwin") {
      args.push("--sandbox", "sandbox-exec");
    } else {
      await this.#assertExecutionSandbox(executable, workspace, env);
    }
    if (this.config.model) args.push("--model", this.config.model);
    if (session.nativeSessionId) args.push("--resume", session.nativeSessionId);

    const watch = { seatbelt: null, failure: null, initChecked: false, pending: null, check: null };
    session.handle = spawnProcess({
      executable: process.execPath,
      args: [LAUNCHER, executable, ...args],
      cwd: workspace,
      env,
      stdin: options.message ?? "",
      timeoutMs: options.timeoutMs,
      onStdoutLine: line => {
        if (watch.failure) return;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          return; // Progress rendering only; the final parsing reports malformed output.
        }
        if (event.type === "system" && event.subtype === "init") {
          if (watch.initChecked) return;
          watch.initChecked = true;
          const check = () => {
            watch.pending = null;
            watch.failure = postureFailure(event, { webSearch, seatbelt: watch.seatbelt });
            if (watch.failure) session.handle.cancel();
          };
          watch.check = check;
          // The sandbox banner is written before the sandboxed CLI starts;
          // the delay only covers the delivery order of two pipes.
          watch.pending = process.platform === "darwin" && watch.seatbelt === null ? setTimeout(check, 250) : null;
          if (watch.pending === null) check();
        } else if (event.type === "assistant") {
          for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
            if (block?.type !== "tool_use") continue;
            options.onProgress?.({
              type: "progress",
              content: `${block.name}: ${block.input?.file_path ?? block.input?.pattern ?? block.input?.url ?? ""}`
            });
          }
        }
      },
      onStderrLine: line => {
        watch.seatbelt ??= /using macos seatbelt \(profile: ([\w-]+)\)/u.exec(line)?.[1] ?? null;
      }
    });
    const run = await session.handle.done;
    // A turn that ended inside the delay is verified here instead.
    if (watch.pending) {
      clearTimeout(watch.pending);
      watch.check();
    }
    if (watch.failure) {
      throw new AgentError(watch.failure.code,
        `${watch.failure.message}. The turn was stopped; nothing was imported.`);
    }

    // The transport flags win over the exit code: a stopped turn ends with
    // the exit code of the signal (128 + signal).
    if (run.timedOut || run.cancelled || run.overflow) {
      assertRunOk(run, { agent: AGENT, allowExit: [129, 130, 143] });
    }

    const events = parseJsonl(run.stdout);
    const result = [...events].reverse().find(event => event.type === "result");
    // A lost session fails here, before the model runs.
    if (session.nativeSessionId && !result && /No saved session found/u.test(run.stderr)) {
      throw new AgentError("IDEA2GO-AGENT-006", "The saved Qwen Code session no longer exists.");
    }
    if (!result) {
      throw new AgentError("IDEA2GO-AGENT-003",
        `Qwen Code produced no result event. Exit code ${run.code ?? run.signal}.` + stderrTail(run.stderr));
    }
    if (result.is_error === true) {
      const detail = result.error?.message ?? "Unknown error";
      if (AUTH_FAILURE.test(detail)) {
        throw new AgentError("IDEA2GO-AGENT-003", `Qwen Code authentication failed: ${detail}`);
      }
      const reason = result.terminal_reason ?? "execution_error";
      throw new AgentError("IDEA2GO-AGENT-003",
        `Qwen Code turn failed (${reason}: ${FAILED_REASONS[reason] ?? UNCLASSIFIED_REASON}): ${detail}`);
    } else if (result.is_error !== false) {
      // The outcome must be stated, not inferred: a missing or non-boolean
      // is_error is a malformed terminal result, never a success.
      throw new AgentError("IDEA2GO-AGENT-003",
        `Qwen Code produced a malformed result event: is_error must be a boolean, got ${JSON.stringify(result.is_error)}.`);
    }
    if (result.terminal_reason !== "completed") {
      const reason = result.terminal_reason;
      // Only the verified versions have documented exit paths without the field.
      if (reason !== undefined || !VERSIONS_WITHOUT_TERMINAL_REASON.has(parsed.join("."))) {
        throw new AgentError("IDEA2GO-AGENT-003",
          `Qwen Code turn ended with terminal_reason ${JSON.stringify(reason)} ` +
          `(${FAILED_REASONS[reason] ?? UNCLASSIFIED_REASON}): the turn is incomplete; nothing was imported.`);
      }
    }
    assertRunOk(run, { agent: AGENT });

    // Without the system/init event the effective posture was not verified.
    const init = events.find(event => event.type === "system" && event.subtype === "init");
    if (!init) {
      throw new AgentError("IDEA2GO-AGENT-003",
        "Qwen Code sent no system/init event; Idea2Go cannot verify the permission posture of the turn.");
    }
    const text = responseText(events) ?? (typeof result.result === "string" ? result.result : "");
    if (!text.trim()) {
      throw new AgentError("IDEA2GO-AGENT-003", "Qwen Code produced no final message.");
    }
    const nativeSessionId = [init?.session_id, result.session_id].find(id => typeof id === "string") ?? null;
    return {
      type: classifyReply(text),
      content: text,
      sessionId: nativeSessionId,
      metadata: { exitCode: run.code, terminalReason: result.terminal_reason ?? null }
    };
  }
}
