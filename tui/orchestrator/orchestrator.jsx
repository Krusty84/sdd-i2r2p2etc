/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import path from "node:path";
import { useRef, useState } from "react";
import { render, useApp, useInput, usePaste, useWindowSize } from "ink";
import { formatMessage } from "../../core/errors.mjs";
import { exportSpecification } from "../../core/export/export.mjs";
import { readProjectConfig } from "../../core/storage/status-store.mjs";
import { withProjectLock, recoverTransaction } from "../../core/storage/transaction.mjs";
import { projectContext } from "../../core/validation/validator.mjs";
import { executeControlCommand } from "../../core/workflow/controller.mjs";
import { agentInfo, canExport, describeError, panel, shortcuts, snapshot, stageInfo, translations, turnResult } from "./screen.mjs";
import { frame } from "./view.jsx";

async function settings(root, config, createKitRegistry) {
  const registry = await createKitRegistry(root, config);
  const agent = await agentInfo(config, registry);
  return { config, registry, agent, ui: translations[config.locale] };
}

function App({ initial, createKitRegistry, prepareDialogue }) {
  const { exit } = useApp();
  const size = useWindowSize();
  const [state, setState] = useState(initial);
  // Several key events can arrive before Ink displays the next frame.
  const latest = useRef(state);
  const request = useRef(null);
  const { ui, root } = state;
  const { screen, top, maxOffset, height } = frame(state, size);

  function update(patch) {
    latest.current = { ...latest.current, ...patch };
    setState(latest.current);
  }

  function home(patch = {}) {
    update({ mode: "chat", editing: false, selected: 0, busy: null, notice: "", error: "", ...patch });
  }

  function selectStage(current, stage) {
    const { status, workflow } = current.project;
    if (status.stages[stage.id].state === "locked") {
      const previous = workflow.stages[workflow.stages.indexOf(stage) - 1];
      update({ notice: formatMessage(ui, "locked", { stage: ui[previous.id] }), offset: null });
      return;
    }
    home({ viewStage: stage.id, offset: null, error: current.error });
  }

  async function cancelTurn() {
    const active = request.current;
    if (!active || active.cancelled) return;
    active.cancelled = true;
    update({ progress: ui.cancelling });
    // The adapter can still be preparing its process when Esc arrives.
    while (request.current === active && active.dialogue) {
      if (await active.dialogue.cancel()) break;
      await Bun.sleep(30);
    }
  }

  async function send(current, message) {
    const id = current.viewStage;
    const active = { cancelled: false };
    request.current = active;
    home({ busy: "turn", turn: null, progress: "", offset: null });
    let result;
    try {
      const fresh = await settings(root, await readProjectConfig(root), createKitRegistry);
      update(fresh);
      const context = await projectContext(root);
      active.dialogue = await prepareDialogue(context, fresh.config, fresh.registry);
      if (!active.cancelled) {
        const progress = text => {
          if (!active.cancelled) update({ progress: text });
        };
        const outcome = await active.dialogue.turn({
          stageId: id, userMessage: message, onProgress: event => progress(event.content)
        }, progress);
        result = turnResult(outcome, context.messages, fresh.ui);
      }
    } catch (error) {
      result = { issue: describeError(error) + "\n" + ui.doctor };
    } finally {
      request.current = null;
    }
    if (active.cancelled && (!result || result.issue)) result = { issue: ui.cancelled };
    // A configuration error can also prevent a fresh project read.
    const project = active.dialogue ? await snapshot(root) : current.project;
    const viewStage = project.status.currentStage;
    const turn = { id, ...result };
    if (result.issue) turn.retryMessage = message;
    const inputs = { ...current.inputs };
    if (!result.issue && inputs[id] === message) delete inputs[id];
    home({
      project, viewStage, progress: "", turn, inputs, offset: null,
      notice: viewStage === id ? "" : result.issue || ui.changed,
      editing: id === viewStage && !result.issue && result.question && !project.pending
    });
  }

  async function decide(current) {
    const { mode: action, viewStage: stageId } = current;
    const result = await executeControlCommand({
      cwd: root, command: { action, stageId }, expectedFiles: current.project.files
    });
    const project = await snapshot(root);
    const { status } = project;
    const notice = result.recovered ? result.message :
      result.stale || status.revision !== result.status.revision ? ui.changed :
      action === "approve" ? ui.approved : ui.reopened;
    home({ project, viewStage: status.currentStage, notice, turn: null, offset: null });
  }

  async function publish(current) {
    if (!current.target.trim()) {
      update({ busy: null, error: ui.path });
      return;
    }
    try {
      const { revision } = await exportSpecification(root, path.resolve(root, current.target));
      home({ mode: "done", revision, offset: 0 });
    } catch (error) {
      const reason = error.code === "EEXIST" ? ui.occupied : describeError(error);
      const failure = ui.exportError + " " + reason;
      const project = await snapshot(root);
      const { revision, currentStage } = project.status;
      const changed = revision !== current.project.status.revision || currentStage !== current.viewStage;
      if (!canExport(project)) {
        home({ project, viewStage: currentStage, turn: null, offset: null, notice: failure });
        return;
      }
      update({ project, turn: changed ? null : current.turn, error: failure, busy: null, offset: null });
    }
  }

  async function perform(action, current) {
    const id = current.viewStage;
    try {
      switch (action) {
        case "send":
          return await send(current, current.inputs[id] ?? "");
        case "retry":
          if (current.turn?.id === id && current.turn.retryMessage !== undefined) {
            return await send(current, current.turn.retryMessage);
          }
          return;
        case "start":
          return await send(current, "");
        case "edit":
        case "continue":
        case "revise":
          return home({ editing: true });
        case "back":
          return update({ mode: "chat", selected: 0, notice: "" });
        case "approve":
        case "reopen":
          return update({ mode: action, previous: current.mode, notice: "", selected: 0 });
        case "return":
        case "summary":
          return home({ viewStage: current.project.status.currentStage, offset: null });
        case "export":
          return update({ mode: "export", target: "./spec", replacePath: true, offset: 0, selected: 0, notice: "" });
        case "project":
          return home({ offset: null });
        case "publish":
          update({ busy: action });
          return await publish(current);
        case "confirm":
          update({ busy: action });
          return await decide(current);
        case "open":
        case "openTasks":
        case "refresh":
        case "recover": {
          update({ busy: action });
          let notice = "";
          if (action === "recover") {
            const context = await projectContext(root);
            const recovered = await withProjectLock(root, () => recoverTransaction(context));
            if (recovered) notice = formatMessage(context.messages, recovered.result, { revision: recovered.status.revision });
          }
          const project = await snapshot(root);
          const changed = project.status.revision !== current.project.status.revision;
          const viewStage = changed ? project.status.currentStage : id;
          const document = (action === "open" || action === "openTasks") && !changed && !project.pending &&
            project.files.has(project.status.stages[id].artifact);
          const refreshed = action === "refresh" ? await settings(root, await readProjectConfig(root), createKitRegistry) : {};
          home({
            ...refreshed, project, viewStage, mode: document ? "document" : "chat", docOffset: 0,
            turn: changed || action === "refresh" ? null : current.turn,
            notice: notice || (changed ? ui.changed : ""), offset: document ? current.offset : null
          });
          return;
        }
      }
    } catch (error) {
      let project;
      try {
        project = await snapshot(root);
      } catch {
        project = { ...current.project, unavailable: true };
      }
      home({ project, viewStage: project.status.currentStage, progress: "", offset: null,
        error: ui.error + " " + describeError(error) });
    }
  }

  function edit(value, erase = false) {
    const current = latest.current;
    if (current.busy) return;
    const id = current.viewStage;
    const change = text => erase ? [...text].slice(0, -1).join("") : text + value;
    if (current.mode === "export") {
      const target = change(current.replacePath && !erase ? "" : current.target);
      update({ target, replacePath: false, error: "", offset: null });
    } else if (current.editing) {
      update({ inputs: { ...current.inputs, [id]: change(current.inputs[id] ?? "") }, notice: "" });
    }
  }

  usePaste(text => edit(text.replaceAll("\r\n", "\n").replaceAll("\r", "\n")));
  useInput((input, key) => {
    if (key.eventType === "release") return;
    const current = latest.current;
    const { mode, editing, busy, selected, project } = current;
    const ctrlC = key.ctrl && input === "c";
    if (busy) {
      if (busy === "turn" && (ctrlC || key.escape)) void cancelTurn();
      return;
    }
    if (ctrlC) return exit();
    const info = stageInfo(current);
    const confirm = mode === "approve" || mode === "reopen";
    const field = editing || mode === "export";
    if (key.escape) {
      if (confirm) update({ mode: current.previous, selected: 0 });
      else if (editing) update({ editing: false, selected: 0 });
      else if (mode === "document") void perform("back", current);
      else if (mode !== "chat") home({ offset: null });
      else if (info.history) home({ viewStage: project.status.currentStage, offset: null });
      return;
    }
    if (key.upArrow || key.downArrow || key.pageDown || key.pageUp) {
      const distance = key.pageUp || key.pageDown ? height : 1;
      const delta = key.upArrow || key.pageUp ? -distance : distance;
      const name = mode === "document" ? "docOffset" : "offset";
      const from = Math.min(maxOffset, current[name] ?? top);
      update({ [name]: Math.max(0, Math.min(maxOffset, from + delta)) });
      return;
    }
    if (field) {
      if (key.return) void perform(editing ? "send" : "publish", current);
      else if (key.ctrl && input === "u") {
        if (editing) update({ inputs: { ...current.inputs, [current.viewStage]: "" } });
        else update({ target: "", error: "", replacePath: false });
      } else if (key.backspace || key.delete) edit("", true);
      else if (!key.ctrl && !key.meta && input && !key.tab) edit(input.replace(/\r\n?/gu, "\n"));
      return;
    }
    if (key.ctrl || key.meta) return;
    if (/^q$/iu.test(input)) return exit();
    if (confirm) {
      if (/^[yд]$/iu.test(input)) void perform("confirm", current);
      return;
    }
    if (/^[123]$/u.test(input) && !project.pending && !project.unavailable && mode !== "done") {
      selectStage(current, project.workflow.stages[Number(input) - 1]);
      return;
    }
    const { actions } = panel(current, info);
    const shortcut = actions.find(action => shortcuts[action] === input.toUpperCase());
    if (shortcut) {
      void perform(shortcut, current);
    } else if (key.tab) {
      update({ selected: (selected + (key.shift ? -1 : 1) + actions.length) % actions.length });
    } else if (key.return) {
      void perform(actions[selected], current);
    }
  });

  return screen;
}

export async function runOrchestrator(options) {
  const { projectRoot: root, config, createKitRegistry } = options;
  const project = await snapshot(root);
  const viewStage = project.status.currentStage;
  const initial = { ...await settings(root, config, createKitRegistry),
    root, project, viewStage, mode: "chat", selected: 0, inputs: {} };
  const info = stageInfo(initial);
  initial.editing = !project.pending && !initial.agent.problem && viewStage === "idea" &&
    !info.problem && info.text === undefined && !info.transcript.length;
  const app = render(<App initial={initial} {...options} />, {
    interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false
  });
  await app.waitUntilExit();
}
