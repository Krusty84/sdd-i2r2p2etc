/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { onTestFinished } from "bun:test";
import { Window } from "happy-dom";

// Execute only the application's generated HTML, with external resources disabled.
export function reportDOM(html) {
  const noNetwork = () => { throw new Error("Report must not request network resources"); };
  const window = new Window({ settings: {
    enableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, errorCapture: "disabled",
    suppressInsecureJavaScriptEnvironmentWarning: true,
    fetch: { interceptor: { beforeAsyncRequest: noNetwork, beforeSyncRequest: noNetwork } }
  } });
  onTestFinished(() => window.happyDOM.close());
  window.document.write(html);
  return window.document;
}

export function click(document, selector, text) {
  const node = [...document.querySelectorAll(selector)].find(element => element.textContent === text);
  assert.ok(node, `Missing ${selector}: ${text}`);
  node.click();
}
