/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";

// The real Codex host uses a scripted, loopback Responses endpoint. No account,
// remote inference, plugin registration, or developer profile is needed.
export function modelFixture() {
  const requests = [];
  const replies = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const body = await request.json();
      requests.push(body);
      const item = replies.shift() ?? message("Fixture turn complete.");
      const response = { id: `resp_${requests.length}`, object: "response", status: "completed", output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      const events = [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_item.added", output_index: 0, item },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response },
      ];
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return { requests, replies, url: `http://127.0.0.1:${server.port}/v1`, close: () => server.stop(true) };
}

export function message(text) {
  return { id: "msg_fixture", type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text, annotations: [] }] };
}

export function patchReply(patch) {
  return { id: "patch_fixture", type: "custom_tool_call", call_id: `call_${crypto.randomUUID()}`,
    name: "apply_patch", input: patch };
}

export async function configureProfile(codexHome, model) {
  await writeFile(path.join(codexHome, "config.toml"), [
    'model_provider = "fixture"',
    '[model_providers.fixture]', 'name = "Local integration fixture"',
    `base_url = ${JSON.stringify(model.url)}`, 'wire_api = "responses"',
    'requires_openai_auth = false', 'request_max_retries = 0', 'stream_max_retries = 0',
    '',
  ].join("\n"));
}

export async function trustProjects(codexHome, roots) {
  await writeFile(path.join(codexHome, "config.toml"), roots.map(root =>
    `\n[projects.${JSON.stringify(root)}]\ntrust_level = "trusted"\n`).join(""), { flag: "a" });
}

export async function trustHooks(codexHome, hooks) {
  // Mirror /hooks approval of the exact definitions, only in the disposable profile.
  await writeFile(path.join(codexHome, "config.toml"), hooks.map(hook =>
    `\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(hook.currentHash)}\n`).join(""), { flag: "a" });
}

export async function codexClient(codexHome, cwd) {
  const env = { ...process.env, CODEX_HOME: codexHome };
  // Linux Codex refuses to create sandbox helper aliases below its temporary directory.
  if (process.platform === "linux") {
    env.TMPDIR = await mkdtemp(path.join(path.dirname(codexHome), "codex-tmp-"));
  }
  const child = spawn("codex", ["app-server", "--stdio"], {
    cwd, env, stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  const events = [];
  let sequence = 0;
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", data => { stderr += data; });
  child.stdout.on("data", data => {
    buffer += data;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      const value = JSON.parse(line);
      if (value.id !== undefined && pending.has(value.id)) {
        const { resolve, reject, timer } = pending.get(value.id);
        pending.delete(value.id);
        clearTimeout(timer);
        value.error ? reject(new Error(JSON.stringify(value.error))) : resolve(value.result);
      } else {
        events.push(value);
      }
    }
  });
  function fail(error) {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(error); }
    pending.clear();
  }
  child.on("error", fail);
  child.on("exit", code => fail(new Error(`Codex exited ${code}: ${stderr}`)));
  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out: ${stderr}`)); }, 20000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  await rpc("initialize", { clientInfo: { name: "idea2go_tests", version: "1.0.0" }, capabilities: { experimentalApi: true } });
  child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
  return {
    rpc, events,
    async turn(threadId, text, skill) {
      const offset = events.length;
      const input = [{ type: "text", text }];
      if (skill) input.push({ type: "skill", name: skill.name, path: skill.path });
      const { turn } = await rpc("turn/start", { threadId, input });
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const completed = events.slice(offset).find(event => event.method === "turn/completed" && event.params.turn.id === turn.id);
        if (completed) return { turn: completed.params.turn, events: events.slice(offset) };
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error(`Turn timed out: ${JSON.stringify(events.slice(offset))}\n${stderr}`);
    },
    close() { child.stdin.end(); child.kill(); },
  };
}
