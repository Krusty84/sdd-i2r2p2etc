/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
async function project(t, locale = 'en', stage = 'idea') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'idea2go-extension-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  execFileSync('bun', [path.join(__dirname, 'setup-fixture.mjs'), root, locale, stage]);
  return root;
}
module.exports = { project };
