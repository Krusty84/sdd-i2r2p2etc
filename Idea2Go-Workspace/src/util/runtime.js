/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const vendor = path.resolve(__dirname, '../../vendor');
const runtime = name => import(pathToFileURL(path.join(vendor, 'runtime', name + '.mjs')).href);
const schema = async name => JSON.parse(await fs.readFile(path.join(vendor, 'schemas', `${name}.schema.json`), 'utf8'));

module.exports = { runtime, schema };
