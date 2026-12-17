/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import process from "node:process";
import { spawn } from "node:child_process";

// Shorter than the transport's SIGKILL grace, which only reaches this process.
const KILL_GRACE_MS = 4000;

// Qwen Code re-executes itself inside its sandbox, so a signal to the CLI
// process alone leaves the sandboxed agent running. The launcher starts the
// CLI as the leader of a new process group and forwards a termination signal
// to the whole group.
const [executable, ...args] = process.argv.slice(2);
const child = spawn(executable, args, { detached: true, stdio: "inherit" });

let stopping = false;
const killGroup = signal => {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is already gone.
  }
};

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    killGroup("SIGTERM");
    setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS).unref?.();
  });
}

child.on("error", error => {
  process.stderr.write(`Cannot run the Qwen Code executable ${executable}: ${error.message}\n`);
  process.exit(127);
});
// The exit code of a stopped run is the one of the signal (128 + signal).
const SIGNAL_CODES = Object.freeze({ SIGHUP: 129, SIGINT: 130, SIGTERM: 143 });

child.on("exit", (code, signal) => {
  // After a stop signal, nothing of the group may outlive the CLI process.
  if (stopping) killGroup("SIGKILL");
  process.exit(code ?? SIGNAL_CODES[signal] ?? 1);
});
