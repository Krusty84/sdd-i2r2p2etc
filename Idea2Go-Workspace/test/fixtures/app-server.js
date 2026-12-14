/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// An actual JSONL process for deterministic transport/turn tests, never a production fallback.
const readline = require('node:readline');
const mode = process.argv[2];
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
let initialized = false;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') { send({ id: message.id, result: { userAgent: 'test-server' } }); return; }
  if (message.method === 'initialized') { initialized = true; return; }
  if (!initialized) { send({ id: message.id, error: { code: -32000, message: 'Not initialized' } }); return; }
  if (message.method === 'hang') return;
  if (message.method === 'crash') { process.exit(9); return; }
  if (message.method === 'malformed') { process.stdout.write('invalid JSON\n'); return; }
  if (message.method === 'failure') { send({ id: message.id, error: { code: 42, message: 'Test error' } }); return; }
  if (message.method === 'echo') {
    const output = JSON.stringify({ id: message.id, result: message.params }) + '\n';
    process.stdout.write(output.slice(0, 8)); setTimeout(() => process.stdout.write(output.slice(8)), 5); return;
  }
  send({ id: message.id, result: { mode } });
});
