/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";

function assertUnique(items, kind) {
  const seen = new Set();

  for (const item of items) {
    if (seen.has(item.id)) {
      throw new Idea2GoError("IDEA2GO-TRACE-001", `Duplicate ${kind} identifier: ${item.id}`);
    }
    seen.add(item.id);
  }
}

export function compareIds(a, b) {
  const [left, x] = a.split("-");
  const [right, y] = b.split("-");
  return left.localeCompare(right) || Number(x) - Number(y);
}

export function validateTraceability({ idea, requirements, tasks = null }) {
  assertUnique(idea.expectations, "expectation");

  if (requirements === null) {
    return;
  }

  assertUnique(requirements.requirements, "requirement");

  const expectationIds = new Set(idea.expectations.map(item => item.id));
  const requirementById = new Map(
    requirements.requirements.map(requirement => [requirement.id, requirement])
  );
  const coveredExpectations = new Set();

  for (const requirement of requirements.requirements) {
    for (const expectationId of requirement.expectations) {
      if (!expectationIds.has(expectationId)) {
        throw new Idea2GoError(
          "IDEA2GO-TRACE-002",
          `${requirement.id} references unknown expectation ${expectationId}.`
        );
      }
      coveredExpectations.add(expectationId);
    }
  }

  const uncoveredExpectations = [...expectationIds]
    .filter(id => !coveredExpectations.has(id))
    .sort();

  if (uncoveredExpectations.length > 0) {
    throw new Idea2GoError(
      "IDEA2GO-TRACE-011",
      `Expectations without a covering requirement: ${uncoveredExpectations.join(", ")}.`
    );
  }

  if (!tasks) {
    return;
  }

  assertUnique(tasks.tasks, "task");
  const covered = new Set();
  const expectationsByTask = new Map();

  for (const task of tasks.tasks) {
    const derivedExpectations = new Set();

    for (const requirementId of task.requirements) {
      const requirement = requirementById.get(requirementId);
      if (!requirement) {
        throw new Idea2GoError(
          "IDEA2GO-TRACE-003",
          `${task.id} references unknown requirement ${requirementId}.`
        );
      }

      covered.add(requirementId);
      requirement.expectations.forEach(id => derivedExpectations.add(id));
    }

    expectationsByTask.set(task.id, [...derivedExpectations].sort(compareIds));
  }

  const uncovered = requirements.requirements
    .map(requirement => requirement.id)
    .filter(id => !covered.has(id));

  if (uncovered.length > 0) {
    throw new Idea2GoError(
      "IDEA2GO-TRACE-004",
      `Requirements without an implementing task: ${uncovered.join(", ")}.`
    );
  }
  return expectationsByTask;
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
