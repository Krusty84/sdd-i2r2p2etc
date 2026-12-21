/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { test } from "bun:test";

import { languageFor, parseMarkers } from "../../core/export/markers.mjs";

const parse = (ext, source) => [...parseMarkers(source, languageFor(ext))];

test("standalone markers use the source language, exact role and one or more task IDs", () => {
  for (const [prefix, extensions] of [
    ["//", "js jsx mjs cjs ts tsx mts cts swift java kt kts c cc cpp h hpp cs go rs php"],
    ["#", "py pyw rb php sh bash zsh"],
    ["--", "sql SQL"]
  ]) {
    for (const ext of extensions.split(" ")) {
      assert.deepEqual(parse(ext, `\r\n  ${prefix} @implements TASK-001\tTASK-1234 TASK-001   \r\n${prefix}@verifies TASK-001`), [
        { marker: "@implements", id: "TASK-001", line: 2, valid: true },
        { marker: "@implements", id: "TASK-1234", line: 2, valid: true },
        { marker: "@verifies", id: "TASK-001", line: 3, valid: true }
      ]);
    }
  }
  assert.equal(languageFor("md"), undefined);
});

test("markers in strings, block comments, inline comments and prose do not count", () => {
  for (const [ext, source] of [
    ["js", 'const msg = "// @verifies TASK-001";\nrun(); // @implements TASK-001'],
    ["ts", 'const example = `\n// @implements TASK-001\n`'],
    ["py", 'text = """\n# @verifies TASK-001\n"""'],
    ["sql", "SELECT '\n-- @verifies TASK-001\n';"],
    ["swift", "/*\n// @implements TASK-001\n*/"],
    ["cpp", "// TASK-001\n// see @implements TASK-001\n// @implementsOther TASK-001"],
    ["py", "// @implements TASK-001\n-- @verifies TASK-001"]
  ]) assert.deepEqual(parse(ext, source), []);
});

test("malformed and missing IDs on exact markers remain visible to the checker", () => {
  for (const id of ["", "TASK-1", "task-001", "REQ-001", "TASK-123,", "TASK-123x"]) {
    assert.deepEqual(parse("js", `// @verifies ${id}`), [
      { marker: "@verifies", id, line: 1, valid: false }
    ]);
  }
  assert.equal(parse("py", "# @implements TASK-001 bad")[1].valid, false);
});

test("multiline literals end before the next real marker", () => {
  for (const [ext, prefix, start, end] of [
    ["sh", "#", "cat <<'TEXT'", "TEXT"],
    ["rb", "#", "example = <<~TEXT", "TEXT"],
    ["php", "//", "$example = <<<'TEXT'", "TEXT;"],
    ["sql", "--", "SELECT $example$", "$example$;"],
    ["cs", "//", 'string sample = @"', '";']
  ]) {
    const example = [start, prefix + " @implements TASK-001", end, prefix + " @verifies TASK-002"];
    assert.deepEqual(parse(ext, example.join("\n")).map(item => item.line), [4], ext);
  }
});
