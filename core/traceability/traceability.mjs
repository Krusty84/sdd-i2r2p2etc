/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";

function checkUnique(items, kind, report) {
  const seen = new Set();

  for (const [index, item] of items.entries()) {
    if (seen.has(item.id)) {
      report(new Idea2GoError("IDEA2GO-TRACE-001", `Duplicate ${kind} identifier: ${item.id}`),
        { record: item.id, index });
    }
    seen.add(item.id);
  }
}

export function compareIds(a, b) {
  const [left, x] = a.split("-");
  const [right, y] = b.split("-");
  return left.localeCompare(right) || Number(x) - Number(y);
}

function checkRequirements({ idea, requirements }, report) {
  checkUnique(requirements.requirements, "requirement", report);
  if (!idea) return;

  const expectationIds = new Set(idea.expectations.map(item => item.id));
  const coveredExpectations = new Set();

  for (const [index, requirement] of requirements.requirements.entries()) {
    for (const expectationId of requirement.expectations) {
      if (!expectationIds.has(expectationId)) {
        report(new Idea2GoError(
          "IDEA2GO-TRACE-002",
          `${requirement.id} references unknown expectation ${expectationId}.`
        ), { record: requirement.id, reference: expectationId, index });
      }
      coveredExpectations.add(expectationId);
    }
  }

  const uncoveredExpectations = [...expectationIds]
    .filter(id => !coveredExpectations.has(id))
    .sort();

  if (uncoveredExpectations.length > 0) {
    report(new Idea2GoError(
      "IDEA2GO-TRACE-011",
      `Expectations without a covering requirement: ${uncoveredExpectations.join(", ")}.`
    ), { section: "links", source: "idea", uncovered: uncoveredExpectations });
  }
}

function checkTasks({ requirements, tasks }, report) {
  checkUnique(tasks.tasks, "task", report);
  if (!requirements) return;
  const requirementById = new Map(
    requirements.requirements.map(requirement => [requirement.id, requirement])
  );
  const covered = new Set();
  const expectationsByTask = new Map();

  for (const [index, task] of tasks.tasks.entries()) {
    const derivedExpectations = new Set();

    for (const requirementId of task.requirements) {
      const requirement = requirementById.get(requirementId);
      if (!requirement) {
        report(new Idea2GoError(
          "IDEA2GO-TRACE-003",
          `${task.id} references unknown requirement ${requirementId}.`
        ), { section: "links", record: task.id, reference: requirementId, index });
        continue;
      }

      covered.add(requirementId);
      requirement.expectations.forEach(id => derivedExpectations.add(id));
    }

    expectationsByTask.set(task.id, [...derivedExpectations].sort(compareIds));
  }

  const uncovered = [...requirementById.keys()].filter(id => !covered.has(id));

  if (uncovered.length > 0) {
    report(new Idea2GoError(
      "IDEA2GO-TRACE-004",
      `Requirements without an implementing task: ${uncovered.join(", ")}.`
    ), { section: "links", source: "requirements", uncovered });
  }
  return expectationsByTask;
}

export function checkStageLinks(stage, models, report) {
  if (stage === "idea") return checkUnique(models.idea.expectations, "expectation", report);
  if (stage === "requirements") return checkRequirements(models, report);
  return checkTasks(models, report);
}

export function validateTraceability(models) {
  const fail = error => { throw error; };
  checkStageLinks("idea", models, fail);
  if (!models.requirements) return;
  checkStageLinks("requirements", models, fail);
  if (models.tasks) return checkStageLinks("tasks", models, fail);
}

// Never span another marker or heading if a draft has a missing end marker.
export function clearGenerated(content) {
  return content.replace(
    /^(<!-- IDEA2GO:(TRACE|EXPECTATIONS):START -->\r?\n)(?:(?!<!-- IDEA2GO:|#)[^\n]*\n)*(?=^<!-- IDEA2GO:\2:END -->\r?$)/gmu,
    "$1"
  );
}

export function renderGenerated(draft, model, expectationsByTask, messages) {
  const tasks = model.tasks;
  const rows = [...(tasks ?? model.requirements)].sort((a, b) => compareIds(a.id, b.id));
  const table = [
    tasks ? messages.tasksTable : messages.requirementsTable,
    tasks ? "|---|---|---|" : "|---|---|",
    ...rows.map(row => {
      const refs = [...(row.requirements ?? row.expectations)].sort(compareIds).join(", ");
      const expectations = tasks ? ` ${expectationsByTask.get(row.id).join(", ")} |` : "";
      return `| ${row.id} | ${refs} |${expectations}`;
    })
  ];
  let index = 0;
  return draft.replace(/^<!-- IDEA2GO:(TRACE|EXPECTATIONS):START -->(\r?\n)/gmu, (start, name, newline) => {
    const lines = name === "TRACE" ? table : [
      messages.taskExpectations, "", ...expectationsByTask.get(tasks[index++].id).map(id => `- ${id}`)
    ];
    return start + lines.join(newline) + newline;
  });
}

export function buildTraceabilityGraph({ idea, requirements, tasks }) {
  const tasksByRequirement = new Map();

  for (const task of tasks.tasks) {
    for (const requirementId of task.requirements) {
      const list = tasksByRequirement.get(requirementId) ?? [];
      list.push(task.id);
      tasksByRequirement.set(requirementId, list);
    }
  }

  return idea.expectations.map(expectation => ({
    expectation: expectation.id,
    requirements: requirements.requirements
      .filter(requirement => requirement.expectations.includes(expectation.id))
      .map(requirement => ({
        requirement: requirement.id,
        tasks: [...(tasksByRequirement.get(requirement.id) ?? [])].sort(compareIds)
      }))
  }));
}

export function buildTraceabilityLinks({ requirements = null, tasks = null }) {
  const links = [];

  for (const requirement of requirements?.requirements ?? []) {
    for (const expectationId of requirement.expectations) {
      links.push({ source: expectationId, target: requirement.id });
    }
  }

  for (const task of tasks?.tasks ?? []) {
    for (const requirementId of task.requirements) {
      links.push({ source: requirementId, target: task.id });
    }
  }

  return links.sort((left, right) =>
    compareIds(left.source, right.source) || compareIds(left.target, right.target)
  );
}

export function formatTraceabilityGraph(graph) {
  return graph.flatMap(node => {
    const lines = [node.expectation];
    for (const requirement of node.requirements) {
      lines.push(`  -> ${requirement.requirement}`);
      requirement.tasks.forEach(task => lines.push(`      -> ${task}`));
    }
    return lines;
  }).join("\n");
}
