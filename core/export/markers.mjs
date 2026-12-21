/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const LANGUAGES = [
  { extensions: "js jsx mjs cjs ts tsx mts cts go", prefixes: ["//"], multiline: ["`"] },
  { extensions: "swift java kt kts", prefixes: ["//"], multiline: ['"""'] },
  { extensions: "cs csx", prefixes: ["//"], multiline: ['"""', '"'] },
  { extensions: "c cc cpp cxx c++ h hh hpp hxx rs", prefixes: ["//"], multiline: ['"'] },
  { extensions: "py pyw pyi", prefixes: ["#"], multiline: ['"""', "'''"] },
  { extensions: "rb sh bash zsh ksh", prefixes: ["#"], multiline: ["'", '"', "`"], heredoc: "<<" },
  { extensions: "php phtml", prefixes: ["//", "#"], multiline: ["'", '"', "`"], heredoc: "<<<" },
  { extensions: "sql", prefixes: ["--"], multiline: ["'", '"', "`"], dollarQuotes: true }
];

export function languageFor(extension) {
  return LANGUAGES.find(language => language.extensions.split(" ").includes(extension.toLowerCase()));
}

// Track quoted text and block comments across lines so examples inside them do not count.
function nextDelimiter(line, language, end) {
  if (end?.label) return line.trim().replace(/;$/u, "") === end.label ? null : end;
  for (let i = 0; i < line.length; i++) {
    if (end) {
      if (line.startsWith(end, i)) {
        i += end.length - 1;
        end = null;
      } else if (line[i] === "\\" && end !== "*/") i++;
      continue;
    }
    if (language.prefixes.some(prefix => line.startsWith(prefix, i))) break;
    if (language.prefixes[0] !== "#" && line.startsWith("/*", i)) {
      end = "*/";
      i++;
    } else if (language.heredoc && line.startsWith(language.heredoc, i)) {
      const label = /^[-~]?\s*(['"]?)([a-zA-Z_]\w*)\1\s*$/u.exec(line.slice(i + language.heredoc.length));
      if (label) return { label: label[2] };
    } else if (language.dollarQuotes && line[i] === "$") {
      end = /^\$(?:[a-zA-Z_]\w*)?\$/u.exec(line.slice(i))?.[0];
      if (end) i += end.length - 1;
    } else if (/['"`]/u.test(line[i])) {
      end = language.multiline.find(quote => line.startsWith(quote, i)) ?? line[i];
      i += end.length - 1;
    }
  }
  return end === "*/" || end?.startsWith("$") || language.multiline.includes(end) ? end : null;
}

export function* parseMarkers(text, language) {
  let end = null;
  let number = 0;
  for (const line of text.split(/\r?\n/u)) {
    number++;
    const match = !end && /^\s*(\/\/|#|--)\s*(@implements|@verifies)(?:\s+(.*))?$/u.exec(line);
    if (match && language.prefixes.includes(match[1])) {
      const ids = match[3]?.trim().split(/\s+/u) ?? [""];
      for (const id of new Set(ids)) {
        yield { marker: match[2], id, line: number, valid: /^TASK-[0-9]{3,}$/u.test(id) };
      }
    } else {
      end = nextDelimiter(line, language, end);
    }
  }
}
