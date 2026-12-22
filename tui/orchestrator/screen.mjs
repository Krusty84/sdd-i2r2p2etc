/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import path from "node:path";
import { formatMessage } from "../../core/errors.mjs";
import { assertProjectValid, inspectProject, projectContext, readProject } from "../../core/validation/validator.mjs";
import { readSessions } from "../../orchestrator/sessions.mjs";
import en from "../locales/orchestrator.en.json";
import ru from "../locales/orchestrator.ru.json";

export const translations = { en, ru };
export const shortcuts = { open: "V", openTasks: "V", approve: "A", revise: "R", reopen: "R" };

export async function snapshot(root) {
  let project;
  try {
    project = await readProject(root);
  } catch (error) {
    if (error.code !== "IDEA2GO-STATE-006") throw error;
    // Do not recover a pending decision just because the user opened the TUI.
    project = await inspectProject(await projectContext(root));
    project.pending = true;
  }
  return { ...project, runs: (await readSessions(root)).runs };
}

export async function agentInfo(config, registry) {
  const ui = translations[config.locale];
  const id = config.activeAgent;
  const adapter = registry.has(id) ? registry.get(id) : null;
  const capabilities = await adapter?.getCapabilities();
  const values = config.agents?.[id];
  return {
    name: adapter ? adapter.manifest.name : id ?? ui.none,
    model: capabilities?.modelSelection ? values?.model || ui.default : "—",
    effort: capabilities?.reasoningEffort ? values?.reasoningEffort || ui.default : "—",
    problem: adapter ? null : id ? ui.doctor : ui.noAgent
  };
}

export function describeError(error) {
  return [error.code, error.message].filter(Boolean).join(" ");
}

export function turnResult(outcome, messages, ui) {
  if (outcome.workflowComplete) return { notice: outcome.message };
  const { result, restored, savedDraft, draftConflict, validationErrors } = outcome;
  const issue = draftConflict ? messages.draftConflict :
    validationErrors.length ? [messages.draftInvalid, ...validationErrors].join("\n") :
    result.type === "error" ? result.content : null;
  const notice = [restored && ui.restored, savedDraft && !issue && ui.saved].filter(Boolean).join(" ");
  return { issue, notice, question: result.type === "question" };
}

export function canExport(project) {
  return !project.pending && !project.unavailable && !project.problems.length &&
    project.workflow.stages.every(({ id }) => project.status.stages[id].state === "approved");
}

export function stageInfo(state) {
  const { project, viewStage: id, ui } = state;
  const { status, workflow, models, files, runs } = project;
  const stage = workflow.stages.find(item => item.id === id);
  const model = models[id];
  const count = (model?.expectations ?? model?.requirements ?? model?.tasks)?.length;
  const label = { idea: ui.expectations, requirements: ui.requirementsCount, tasks: ui.tasksCount }[id];
  let problem;
  try {
    assertProjectValid(project, id);
  } catch (error) {
    problem = describeError(error);
  }
  return {
    stage, problem, text: files.get(stage.artifact), filename: path.basename(stage.artifact),
    count: count === undefined ? "" : `${label} ${count}`,
    valid: !problem && Boolean(project.documents[id]),
    transcript: runs[id]?.transcript ?? [],
    approved: !project.unavailable && status.stages[id].state === "approved",
    complete: canExport(project),
    history: status.currentStage !== id,
    turn: state.turn?.id === id ? state.turn : {}
  };
}

export function panel(state, info) {
  const { ui, viewStage: id, agent, project, busy, editing, mode, inputs } = state;
  const { stage, approved, valid, complete, history, text, transcript, turn, problem } = info;
  const open = text === undefined ? [] : ["open"];
  const next = stage.nextStage ? formatMessage(ui, "next", { stage: ui[stage.nextStage] }) : ui.last;
  function base(status, title, hint, ...actions) {
    if (mode === "document" && !busy) {
      const decisions = actions.filter(id => ["approve", "revise", "reopen"].includes(id));
      return { status, title: info.filename, hint: "", actions: ["back", ...decisions] };
    }
    return { status, title, hint, actions };
  }
  if (busy === "turn") return base(ui.working, ui.wait, "", "cancel");
  if (busy) return base(ui.working, ui.working + "…", "");
  if (project.unavailable) return base(ui.failed, ui.diagnose, "", "refresh");
  if (project.pending) return base(ui.pending, ui.recover, "", "recover");
  if (mode === "approve" || mode === "reopen") {
    const later = project.workflow.stages.slice(project.workflow.stages.indexOf(stage) + 1);
    const warning = later.length
      ? formatMessage(ui, "cascade", { stages: later.map(item => ui[item.id]).join(", ") }) : ui.noNext;
    return base(ui.decision, formatMessage(ui, mode + "Title", { stage: ui[id] }),
      mode === "approve" ? next : warning, "confirm", "cancel");
  }
  if (mode === "export") return base(ui.all, ui.path, "", "publish");
  if (mode === "done") return base(ui.all, formatMessage(ui, "exported", { n: state.revision }), "", "project");
  if (editing) {
    const title = turn.question ? ui.answer : open.length ? ui.feedback :
      transcript.length ? ui.continue : ui.describe;
    return base(turn.question ? ui.question : ui.waiting, title, ui.inputHint, "send");
  }
  if (state.error || problem || turn.issue) {
    const actions = ["refresh", ...open];
    if (!approved && !agent.problem) {
      if (turn.retryMessage !== undefined) actions.unshift("retry");
      actions.push(open.length ? "revise" : "edit");
    }
    if (history) actions.push("return");
    return base(ui.failed, ui.diagnose, "", ...actions);
  }
  if (history) return base(ui.approved, ui.readOnly, complete ? ui.all :
    formatMessage(ui, "current", { stage: ui[project.status.currentStage] }),
    ...open, complete ? "summary" : "return", "reopen");
  if (complete) return base(ui.approved, ui.ready, ui.package, "export", "openTasks", "reopen");
  if (turn.question && !agent.problem) return base(ui.question, ui.answer, ui.inputHint, "continue", ...open);
  if (valid) {
    const name = { idea: ui.reviewIdea, requirements: ui.reviewRequirements, tasks: ui.reviewTasks }[id];
    const actions = ["open", "approve"];
    if (!agent.problem) {
      actions.push("revise");
      if (transcript.length && !turn.id) actions.push("continue");
    }
    return base(ui.decision, formatMessage(ui, "review", { stage: name }), next, ...actions);
  }
  if (agent.problem) return base(ui.failed, agent.problem, "", "refresh", ...open);
  if (inputs[id] || transcript.length || id === "idea") {
    return base(ui.waiting, transcript.length ? ui.continue : ui.describe, ui.inputHint, inputs[id] ? "edit" : "continue");
  }
  return base(ui.waiting, formatMessage(ui, "begin", { stage: ui[id] }), ui.startHint, "start");
}
