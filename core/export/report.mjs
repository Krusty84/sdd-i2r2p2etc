/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from "node:crypto";
import { lstat, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { reportClient } from "./report-client.mjs";
import { reportStyles } from "./report-styles.mjs";

export function renderReport(result) {
  const data = JSON.stringify(result).replace(/[<>&\u2028\u2029]/gu,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `<!doctype html>
<html lang="${result.locale === "ru" ? "ru" : "en"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<title>Idea2Go · ${result.locale === "ru" ? "Трассируемость" : "Traceability"}</title>
<style>${reportStyles}</style></head><body>
<header class="bar"><div class="box"><div class="brand">Idea2Go</div><span id="title"></span></div></header>
<main class="box"><div id="heading"></div><p id="notice" class="alert"></p>
<section class="card"><div id="tabs" class="tabs"></div><div id="tools" class="tools"></div>
<div id="focusbar"></div><div id="pane" class="pane"></div></section><footer id="footer"></footer></main>
<div id="shade" class="shade" hidden></div><aside id="side" class="side" hidden></aside>
<script id="report-data" type="application/json">${data}</script>
<script>(${reportClient.toString()})();</script></body></html>\n`;
}

async function checkTarget(target) {
  try {
    if (!(await lstat(target)).isFile()) throw new Error("Report target must be a regular file, not a directory or symbolic link");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function writeReport(directory, result) {
  const target = path.join(directory, "traceability.html");
  const temporary = path.join(directory, `.traceability-${randomUUID()}.tmp`);
  await checkTarget(target);
  const file = await open(temporary, "wx", 0o600);
  try {
    try { await file.writeFile(renderReport(result), "utf8"); }
    finally { await file.close(); }
    await checkTarget(target);
    // Rename replaces the directory entry; it never writes through a target link.
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return target;
}
