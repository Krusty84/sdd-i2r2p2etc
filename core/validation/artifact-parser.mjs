/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function meaningful(value) {
  return value
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\s*[-|:]?\s*$/gm, "")
    .trim();
}

function parseFields(body) {
  const fieldPattern = /^\*\*([^*\n]+):\*\*\s*(.*)$/gm;
  const matches = [...body.matchAll(fieldPattern)];

  return matches.map((match, index) => {
    const start = match.index + match[0].length;
    const end = matches[index + 1]?.index ?? body.length;
    const initial = match[2].trim();
    const following = body.slice(start, end).trim();

    return {
      label: match[1].trim(),
      value: [initial, following].filter(Boolean).join("\n").trim()
    };
  });
}

function artifactError(reason, message, details = {}) {
  return Object.assign(new Idea2GoError("IDEA2GO-VALIDATION-002", message), { reason, ...details });
}

function recordError(record, reason, message, details) {
  return artifactError(reason, `${record.id} ${message}`, { record: record.id, index: record.index, ...details });
}

function parseList(value, record, field, description) {
  const lines = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const items = lines.map(line => {
    const match = line.match(/^[-*]\s+(.+)$/);
    if (!match) {
      throw recordError(record, "list", `${description} must contain only Markdown bullet items.`, { field });
    }
    return match[1].trim();
  });

  return items;
}

function parseReferenceList(value, prefix, record, field, description) {
  const pattern = new RegExp(`^${escapeRegExp(prefix)}-[0-9]{3,}$`, "u");
  const items = parseList(value, record, field, description);

  for (const item of items) {
    if (!pattern.test(item)) {
      throw recordError(record, "reference", `${description} contains malformed identifier: ${item}`,
        { reference: item, field });
    }
  }

  return items;
}

function requiredHeadings(markdown) {
  return markdown
    .split(/\r?\n/)
    .filter(line => /^#{1,2}\s+\S/.test(line))
    .map(line => line.trim());
}

function contentBlocks(markdown) {
  const blocks = [];
  let section = "";
  let record = "";
  let field = "";
  let current = null;
  let blockIndex = 0;
  let itemIndex = 0;

  function flush() {
    if (current) {
      blocks.push({
        key: JSON.stringify([section, Boolean(record), field]),
        location: [record || section, field].filter(Boolean).join(" / "),
        kind: current.kind,
        number: current.number,
        value: current.lines.join("\n").trim().replace(/\s+/gu, " ")
      });
      current = null;
    }
  }

  for (let line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^(#{1,6})[ \t]+(.+)$/u);
    const label = line.match(/^\*\*([^*\n]+):\*\*[ \t]*(.*)$/u);
    if (heading || label) {
      flush();
      blockIndex = 0;
      itemIndex = 0;
      if (heading) {
        const recordId = heading[1] === "###"
          ? heading[2].match(/^((?:EXP|REQ|TASK)-[0-9]{3,})[ \t]+—/u)?.[1] ?? ""
          : "";
        if (heading[1].length <= 2 || recordId) {
          if (heading[1].length <= 2) section = heading[2].trim();
          record = recordId;
          field = "";
        }
        continue;
      }
      field = label[1].trim();
      line = label[2];
    }

    // Tables describe traceability, not content to be filled in.
    if (!line.trim() || /^\s*\|/u.test(line)) {
      flush();
      continue;
    }

    const item = line.match(/^\s*(?:[-*+]|[0-9]+[.)])[ \t]+(.+)$/u);
    if (item) {
      flush();
      current = { kind: "item", number: ++itemIndex, lines: [item[1]] };
    } else {
      current ??= { kind: "block", number: ++blockIndex, lines: [] };
      current.lines.push(line);
    }
  }
  flush();
  return blocks;
}

function assertTemplateContent(content, template) {
  const prompts = new Map();
  for (const block of contentBlocks(template)) {
    // Angle placeholders retain their existing check; reference IDs are examples.
    if (/<[^>\n]+>/u.test(block.value) || /^(?:EXP|REQ|TASK)-[0-9]{3,}$/u.test(block.value)) {
      continue;
    }
    if (!prompts.has(block.key)) prompts.set(block.key, new Set());
    prompts.get(block.key).add(block.value);
  }

  for (const block of contentBlocks(content)) {
    if (/^(?:\.\.\.|…)$/u.test(block.value) || prompts.get(block.key)?.has(block.value)) {
      const { location, kind, number, value } = block;
      const position = (kind === "item" ? "list item " : "block ") + number;
      const place = [location, position].filter(Boolean).join(" / ");
      throw artifactError(kind, `${place}: template placeholder has not been replaced: ${value}`,
        { params: { location, number, value } });
    }
  }
}

function assertTemplateStructure(content, template) {
  const expected = requiredHeadings(template);
  const actual = requiredHeadings(content);

  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    const params = { expected: expected.join(" | "), actual: actual.join(" | ") };
    throw artifactError("headings", [
      "Artifact headings do not match the canonical template.",
      `Expected: ${params.expected}`,
      `Actual: ${params.actual}`
    ].join("\n"), { params });
  }

  for (const heading of expected.filter(item => item.startsWith("## "))) {
    const start = content.indexOf(heading);
    const next = content.indexOf("\n## ", start + heading.length);
    const section = content.slice(start + heading.length, next === -1 ? content.length : next);
    if (!meaningful(section) && !(template.includes("IDEA2GO:TRACE:START") &&
        heading === expected.at(-1) && emptyTable.test(section))) {
      throw artifactError("section", `Required section is empty: ${heading}`, { params: { heading } });
    }
  }

  const placeholders = new Set(template.match(/<(?!!-- IDEA2GO:)[^>\n]+>/g) ?? []);
  for (const placeholder of placeholders) {
    if (content.includes(placeholder)) {
      throw artifactError("placeholder", `Template placeholder has not been replaced: ${placeholder}`,
        { params: { placeholder } });
    }
  }

  assertTemplateContent(content, template);
}

function recordPattern(prefix) {
  return new RegExp(
    `^###[ \\t]+(${escapeRegExp(prefix)}-[0-9]{3,})[ \\t]+—[ \\t]+(.+?)[ \\t]*$`,
    "gmu"
  );
}

// Only the first field contains primary references. Count original lines before
// generated task expectations and tables are removed from the parser input.
export function sourceLocations(content, prefix) {
  const records = [];
  let field = 0;
  const heading = recordPattern(prefix);
  for (const [index, line] of content.split(/\r?\n/u).entries()) {
    heading.lastIndex = 0;
    const match = heading.exec(line);
    if (match) {
      records.push({ id: match[1], title: match[2].trim(), line: index + 1, fields: new Map(), references: new Map() });
      field = 0;
    } else if (records.length) {
      if (/^(?:## |<!-- IDEA2GO:)/u.test(line)) field = 2;
      const label = line.match(/^\*\*([^*]+):\*\*/u);
      if (label) {
        records.at(-1).fields.set(label[1].trim(), index + 1);
        field++;
      }
      if (prefix === "EXP" || field !== 1) continue;
      const item = line.slice(label?.[0].length ?? 0).trim().match(/^[-*]\s+(.+)$/u);
      if (item) records.at(-1).references.set(item[1], index + 1);
    }
  }
  return records;
}

function splitRecords(content, prefix) {
  const escapedPrefix = escapeRegExp(prefix);
  const validPattern = recordPattern(prefix);
  const malformedPattern = new RegExp(`^###\\s+${escapedPrefix}(?:-|\\b).*$`, "gmu");
  const valid = [...content.matchAll(validPattern)];
  const validLines = new Set(valid.map(match => match[0]));

  for (const match of content.matchAll(malformedPattern)) {
    if (!validLines.has(match[0])) {
      throw artifactError("heading", `Malformed ${prefix} record heading: ${match[0]}`,
        { params: { prefix, heading: match[0] } });
    }
  }

  return valid.map((match, index) => ({
    index,
    id: match[1],
    title: match[2].trim(),
    body: content.slice(
      match.index + match[0].length,
      valid[index + 1]?.index ?? content.length
    ).replace(/\n##\s+[\s\S]*$/u, "").trim()
  }));
}

function templateFieldLabels(template, prefix) {
  const prototype = splitRecords(template, prefix)[0];
  if (!prototype) {
    throw new Idea2GoError(
      "IDEA2GO-INTERNAL-004",
      `Template does not define a ${prefix} record prototype.`
    );
  }

  return parseFields(prototype.body).map(field => field.label);
}

function checkedFields(record, expectedLabels) {
  const fields = parseFields(record.body);
  const actualLabels = fields.map(field => field.label);

  if (JSON.stringify(actualLabels) !== JSON.stringify(expectedLabels)) {
    throw recordError(record, "fields", "fields do not match the canonical template.");
  }

  for (const field of fields) {
    if (!meaningful(field.value)) {
      throw recordError(record, "emptyField", `has an empty field: ${field.label}`, { field: field.label });
    }
  }

  return fields.map(field => field.value);
}

export function parseIdea(content, template) {
  assertTemplateStructure(content, template);
  const labels = templateFieldLabels(template, "EXP");
  const records = splitRecords(content, "EXP");

  return {
    expectations: records.map(record => {
      const [actor, expectation, rationale] = checkedFields(record, labels);
      return {
        id: record.id,
        title: record.title,
        actor: meaningful(actor),
        expectation: meaningful(expectation),
        rationale: meaningful(rationale)
      };
    })
  };
}

const emptyTable = /^(?:[ \t]*\r?\n)+<!-- IDEA2GO:TRACE:START -->\r?\n<!-- IDEA2GO:TRACE:END -->(?:\r?\n)*$/u;
const emptyExpectations = /\r?\n<!-- IDEA2GO:EXPECTATIONS:START -->\r?\n<!-- IDEA2GO:EXPECTATIONS:END -->$/u;

function assertGeneratedSlots(content, taskCount) {
  const lastSection = content.slice(content.lastIndexOf("\n## ") + 1);
  if (!emptyTable.test(lastSection.slice(lastSection.indexOf("\n"))) ||
      (content.match(/<!--\s*IDEA2GO:/giu) ?? []).length !== 2 * (taskCount + 1)) {
    throw artifactError("markers", "Invalid generated markers or nonempty TRACE block.");
  }
}

export function parseRequirements(content, template) {
  assertGeneratedSlots(content, 0);
  assertTemplateStructure(content, template);
  const labels = templateFieldLabels(template, "REQ");
  const records = splitRecords(content, "REQ");

  return {
    requirements: records.map(record => {
      const [expectations, statement, criteria] = checkedFields(record, labels);
      return {
        id: record.id,
        title: record.title,
        expectations: parseReferenceList(expectations, "EXP", record, labels[0], "source expectations"),
        statement: meaningful(statement),
        acceptanceCriteria: parseList(criteria, record, labels[2], "acceptance criteria")
      };
    })
  };
}

export function parseTasks(content, template) {
  const records = splitRecords(content, "TASK");
  assertGeneratedSlots(content, records.length);
  assertTemplateStructure(content, template);
  const labels = templateFieldLabels(template, "TASK");

  return {
    tasks: records.map(record => {
      const [requirements, objective, deliverables, doneWhen] =
        checkedFields(record, labels);
      if (!emptyExpectations.test(requirements)) {
        throw recordError(record, "expectations", "requires an empty EXPECTATIONS block after its requirements.",
          { field: labels[0] });
      }

      return {
        id: record.id,
        title: record.title,
        requirements: parseReferenceList(
          requirements.replace(emptyExpectations, ""),
          "REQ",
          record, labels[0], "implemented requirements"
        ),
        objective: meaningful(objective),
        deliverables: parseList(deliverables, record, labels[2], "deliverables"),
        doneWhen: parseList(doneWhen, record, labels[3], "done-when criteria")
      };
    })
  };
}
