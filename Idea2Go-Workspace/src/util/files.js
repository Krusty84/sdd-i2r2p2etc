/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { runtime } = require('./runtime');

async function safePath(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative)) throw new Error('Expected a workspace-relative path.');
  const { resolveProjectPath } = await runtime('project-root');
  return resolveProjectPath(root, relative);
}
async function readText(root, relative, optional = false) {
  try { return await fs.readFile(await safePath(root, relative), 'utf8'); }
  catch (error) { if (optional && error.code === 'ENOENT') return null; throw error; }
}
async function readJson(root, relative, optional = false) {
  const text = await readText(root, relative, optional);
  if (text === null) return null;
  try { return JSON.parse(text); } catch (error) { throw new Error(`${relative}: ${error.message}`); }
}

module.exports = { safePath, readText, readJson };
