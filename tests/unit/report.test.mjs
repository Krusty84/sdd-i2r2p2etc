/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { test } from "bun:test";
import { renderReport } from "../../core/export/report.mjs";
import { reportDOM } from "../report-dom.mjs";

for (const [locale, both, total, state, expected] of [
  ["ru", 199, 200, "complete", "99,5% (199/200)"],
  ["en", 199, 200, "complete", "99.5% (199/200)"],
  ["ru", 9999, 10000, "complete", "99,9% (9999/10000)"],
  ["ru", 200, 200, "complete", "100% (200/200)"],
  ["ru", 2, 3, "complete", "66,6% (2/3)"],
  ["ru", 0, 3, "complete", "0% (0/3)"],
  ["ru", 0, 0, "complete", "—"],
  ["ru", 0, 0, "not-checked", "—"],
  ["ru", 0, 0, "incomplete", "—"]
]) {
  test(`rendered ${locale} coverage card: ${state}, ${both}/${total}`, () => {
    const document = reportDOM(renderReport({
      locale, checkedAt: "2026-01-01T00:00:00.000Z", revision: 1, mode: "implementation", status: "OK",
      files: [], diagnostics: [], graph: [], models: {
        idea: { expectations: [] }, requirements: { requirements: [] }, tasks: { tasks: [] }
      },
      implementation: { state, sites: {}, counts: state === "complete"
        ? { total, both, code: both, tests: both, gaps: total - both } : null }
    }));
    const card = [...document.querySelectorAll(".stat")]
      .find(node => node.querySelector("p").textContent === (locale === "ru" ? "Полные связи" : "Complete links"));
    assert.ok(card);
    assert.equal(card.querySelector("strong").textContent, expected);
  });
}
