/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import path from "node:path";
import { onTestFinished } from "bun:test";
import { SOURCE_ROOT } from "../../tests/helpers.mjs";

export const enter = "\r", up = "\x1b[A", down = "\x1b[B", esc = "\x1b", cancel = "\x03";

export function terminal({ cwd, root = SOURCE_ROOT, args = [], env = {}, direct = false, launcher }) {
  const command = launcher ? [launcher] : direct
    ? [process.execPath, path.join(root, "install.mjs")]
    : ["/bin/sh", path.join(root, "install.sh")];
  const decoder = new TextDecoder();
  let output = "";
  const child = Bun.spawn([...command, ...args], {
    cwd,
    env: {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: cwd, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      TERM: "xterm-256color", LANG: "ru_RU.UTF-8", LC_ALL: "ru_RU.UTF-8",
      ...env
    },
    terminal: {
      cols: 80, rows: 24,
      data(_, bytes) { output += decoder.decode(bytes, { stream: true }); }
    }
  });
  onTestFinished(() => {
    if (child.exitCode === null) child.kill();
    child.terminal.close();
  });

  async function send(keys, expected, timeout = 4000) {
    const start = output.length;
    if (keys) child.terminal.write(keys);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const frame = Bun.stripANSI(output.slice(start));
      if (typeof expected === "function" ? expected(frame) : frame.includes(expected)) return frame;
      await Bun.sleep(10);
    }
    const last = Bun.stripANSI(output.slice(start)) || Bun.stripANSI(output).split("\n").slice(-24).join("\n");
    assert.fail(`Expected "${expected}" in:\n${last}`);
  }

  async function finish(keys = "", code = 0) {
    if (keys) child.terminal.write(keys);
    assert.equal(await child.exited, code, Bun.stripANSI(output));
    return output;
  }
  return { send, finish };
}
