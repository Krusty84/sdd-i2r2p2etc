/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { useEffect, useRef, useState } from "react";
import { render, Text, useApp, useInput, useWindowSize } from "ink";
import { findProjectRoot, resolveProjectPath } from "../../core/storage/project-root.mjs";
import { readProjectConfig } from "../../core/storage/status-store.mjs";
import { readValidationSnapshot } from "../../core/validation/standalone-validator.mjs";
import { panel, report, translations } from "./screen.mjs";
import { frame } from "./view.jsx";

async function language(root) {
  try {
    await resolveProjectPath(root, ".agents/config.json");
    return translations[(await readProjectConfig(root)).locale];
  } catch {
    return translations.en;
  }
}

function Validator({ cwd, root, ui }) {
  const { exit } = useApp();
  const size = useWindowSize();
  const [state, setState] = useState({ busy: true, ui });
  const latest = useRef(state);
  function update(patch) {
    latest.current = { ...latest.current, ...patch };
    setState(latest.current);
  }

  async function check() {
    update({ busy: true });
    let snapshot;
    try {
      snapshot = await readValidationSnapshot({ cwd });
    } catch (error) {
      const issue = { section: "structure", code: error.code ?? "IDEA2GO-INTERNAL-001",
        message: error.message, file: error.file };
      const files = new Map();
      if (error.content !== undefined) files.set(error.file, error.content);
      snapshot = { projectRoot: root, files, issues: [issue] };
    }
    const ui = translations[snapshot.messages?.locale] ?? await language(root);
    const data = report(snapshot, ui);
    update({ busy: false, data, ui, mode: "summary", row: data.selected, index: 0,
      selected: 0, offset: 0, previous: null });
  }
  useEffect(() => { void check(); }, []);

  const layout = state.busy ? null : frame(state, size);
  useInput((input, key) => {
    const current = latest.current;
    const letter = input.toLowerCase();
    if (letter === "q" || (key.ctrl && letter === "c")) return exit();
    if (current.busy || !layout) return;
    if (letter === "r") return void check();
    const { data, mode, row, index, selected } = current;
    const { rows, errors } = data;
    const go = (mode, patch = {}) => update({ mode, offset: 0, selected: 0, previous: null, ...patch });
    const issue = index => {
      if (errors[index]) go("issue", { index, row: rows.findIndex(item => item.id === errors[index].section) });
    };
    if (key.escape) {
      if (mode === "document") update(current.previous);
      else go("summary");
      return;
    }
    if (input === "0") return go("summary");
    if (/^[1-4]$/u.test(input)) return go("section", { row: Number(input) });
    if (mode === "issue" && (key.leftArrow || key.rightArrow)) {
      return issue(index + (key.leftArrow ? -1 : 1));
    }
    if (key.upArrow || key.downArrow || key.pageDown || key.pageUp) {
      const step = (key.pageUp || key.pageDown ? layout.height : 1) * (key.upArrow || key.pageUp ? -1 : 1);
      if (mode === "summary") return go(mode, { row: Math.min(4, Math.max(0, row + step)) });
      const offset = Math.min(layout.maxOffset, current.offset ?? layout.top);
      return update({ offset: Math.min(layout.maxOffset, Math.max(0, offset + step)) });
    }
    const { actions, file } = panel(current);
    if (key.tab) return update({ selected: (selected + (key.shift ? -1 : 1) + actions.length) % actions.length });
    const action = letter === "v" && mode !== "document" && data.files.has(file)
      ? "view" : key.return ? actions[selected] : null;
    switch (action) {
      case "review": return issue(errors.indexOf(rows[row].problems[0]));
      case "next": return issue(index + 1);
      case "view": return go("document", { previous: current, offset: null });
      case "return": return update(current.previous);
      case "open":
      case "structure":
      case "showLinks": return go("section");
      case "back": return go("summary");
      case "again": return void check();
    }
  });
  return layout?.screen ?? <Text color="#70e3d6">{state.ui.checking}</Text>;
}

export async function runValidator(cwd) {
  const root = await findProjectRoot(cwd).catch(() => cwd);
  const app = render(<Validator cwd={cwd} root={root} ui={await language(root)} />, {
    interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false
  });
  await app.waitUntilExit();
}
