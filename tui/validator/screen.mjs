/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import path from "node:path";
import { formatMessage } from "../../core/errors.mjs";
import { STATUS, TRACE } from "../../core/storage/project-root.mjs";
import { buildTraceabilityLinks } from "../../core/traceability/traceability.mjs";
import en from "../locales/validator.en.json";
import ru from "../locales/validator.ru.json";

export const translations = { en, ru };

export function count(n, forms) {
  const index = forms.length === 2 ? Number(n !== 1) :
    n % 100 >= 11 && n % 100 <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2;
  return n + " " + forms[index];
}

function chains(models) {
  const links = buildTraceabilityLinks(models);
  const known = new Set([...(models.idea?.expectations ?? []), ...(models.requirements?.requirements ?? [])]
    .map(item => item.id));
  const result = [];
  const bySource = new Map();
  for (const { source, target } of links) {
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source).push(target);
  }
  for (const { source, target } of links) {
    if (source.startsWith("EXP-")) {
      for (const task of bySource.get(target) ?? [null]) {
        result.push({ ids: [source, target, task], missing: models.idea && !known.has(source) ? source : null });
      }
    } else if (!known.has(source)) {
      result.push({ ids: [null, source, target], missing: models.requirements ? source : null });
    }
  }
  for (const { id } of models.idea?.expectations ?? []) {
    if (models.requirements && !bySource.has(id)) result.push({ ids: [id, null, null] });
  }
  return result;
}

export function report(snapshot, ui) {
  const { workflow, files, models = {}, issues, status, projectRoot } = snapshot;
  const stages = workflow?.stages ?? [];
  const last = stages.findLastIndex(({ id, artifact }) =>
    files.has(artifact) || issues.some(issue => issue.section === id));
  const records = [null, models.idea?.expectations, models.requirements?.requirements, models.tasks?.tasks];
  const rows = ["structure", "idea", "requirements", "tasks", "links"].map((id, i) => {
    const file = stages[i - 1]?.artifact;
    const problems = issues.filter(issue => issue.section === id)
      .sort((a, b) => (a.file ?? "").localeCompare(b.file ?? "") ||
        (a.line ?? Infinity) - (b.line ?? Infinity));
    const applicable = !workflow || (i === 4 ? last >= 1 : i <= last + 1);
    const state = problems.length ? "failed" : !applicable ? "na" :
      snapshot.completed?.has(id) ? "passed" : "skipped";
    const name = i === 4 ? ui.trace : i === 0 ? ui.structure :
      path.basename(file ?? ["", "IDEA.md", "REQUIREMENTS.md", "TASKS.md"][i]);
    const scope = i === 0 ? ui.files : i === 4 ? "EXP → REQ → TASK" :
      records[i] ? count(records[i].length, [null, ui.counts, ui.reqCounts, ui.taskCounts][i]) : "—";
    return { id, name, file, records: records[i] ?? snapshot.locations?.[id], problems, state, scope };
  });
  const links = chains(models);
  const errors = rows.flatMap(row => row.problems);
  const selected = errors.length ? rows.findIndex(row => row.problems.length) : links.length ? 4 : 1;
  const structure = [STATUS, TRACE, ...stages.map(stage => stage.artifact)].map(file => {
    const failed = issues.some(issue => issue.section === "structure" && issue.file === file);
    const row = rows.find(row => row.file === file);
    const state = failed ? "failed" : files.has(file) ? "available" :
      !workflow ? "skipped" : row?.state === "na" ? "na" : "absent";
    return { file, state };
  });
  return { rows, links, errors, structure, selected, files, ui, projectRoot,
    revision: status?.revision ?? "—", time: new Date().toTimeString().slice(0, 8) };
}

function explain({ ui, rows }, issue) {
  const { code, record, reference, message } = issue;
  const reason = formatMessage(ui, code, { record, reference });
  const title = reason === code ? ui.failed : reason;
  if (code === "IDEA2GO-TRACE-002" || code === "IDEA2GO-TRACE-003") {
    const source = rows[code === "IDEA2GO-TRACE-002" ? 1 : 2];
    const ids = source.records.map(item => item.id).join(", ");
    return { title, detail: formatMessage(ui, "known", { record, reference, file: source.name, ids }),
      advice: formatMessage(ui, "compare", { record, file: source.name }), hint: ui.editLink };
  }
  if (code === "IDEA2GO-TRACE-011" || code === "IDEA2GO-TRACE-004") {
    const file = rows[code === "IDEA2GO-TRACE-011" ? 2 : 3].name;
    return { title, advice: formatMessage(ui, "coverage", { record, file }), hint: ui.readHint };
  }
  const action = {
    "IDEA2GO-STATE-006": "recover", "IDEA2GO-STATE-004": "retry", "IDEA2GO-STATE-003": "restore",
    "IDEA2GO-TRACE-001": "unique", "IDEA2GO-TRACE-005": "restore", "IDEA2GO-TRACE-008": "restore",
    "IDEA2GO-TRACE-009": "restore", "IDEA2GO-TRACE-010": "restore",
    "IDEA2GO-VALIDATION-001": "create", "IDEA2GO-VALIDATION-002": "template"
  }[code];
  const key = code + "." + (issue.reason ?? "detail");
  const detail = ui[key] ? formatMessage(ui, key, {
    file: issue.file, record, reference, field: issue.field, ...issue.params
  }) : message;
  return { title, detail, advice: ui[action] ?? ui.fix, hint: ui.retryHint };
}

export function panel(state) {
  const { data, mode, row, index } = state;
  const { ui, rows, errors, files } = data;
  const current = rows[row];
  const origin = mode === "document" ? state.previous.mode : mode;
  const issue = origin === "issue" ? errors[index] : origin === "section" ? null : current.problems[0];
  const file = issue?.file ?? current.file;
  const view = files.has(file) ? ["view"] : [];
  if (mode === "document") {
    return { actions: ["return", "again"], file, issue, title: ui.readOnly, hint: ui.readHint };
  }
  if (mode === "issue") {
    const primary = index + 1 === errors.length ? "back" : "next";
    return { actions: [primary, ...view, ...(row === 0 ? ["structure"] : []), "again"],
      issue, file: issue.file, ...explain(data, issue) };
  }
  if (mode === "section") {
    return { actions: [...(current.problems.length ? ["review"] : []), ...view, "back", "again"], file,
      title: current.name, hint: current.state === "skipped" ? ui.unavailable : ui.readHint };
  }
  if (issue) {
    const { title, detail, advice } = explain(data, issue);
    const hint = issue.reference && !issue.reason ? formatMessage(ui, "start", issue) :
      issue.file ? detail ?? advice : issue.code + " · " + detail;
    return { actions: ["review", "again"], file, title, hint };
  }
  return { actions: [row === 4 && data.links.length ? "showLinks" : "open", "again"],
    file, title: errors.length ? current.name : ui.success, hint: ui.choose };
}
