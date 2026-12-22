/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { useRef, useState } from "react";
import { Box, Text, render, useApp, useInput, useWindowSize } from "ink";
import { choices, choose, initialState, messages, nextPage, review, steps } from "./wizard.mjs";

function wrap(lines, width) {
  const result = [];
  for (const line of lines) {
    let row = "";
    let size = 0;
    for (const char of line) {
      const length = Bun.stringWidth(char);
      if (size + length > width) {
        result.push(row);
        row = "";
        size = 0;
      }
      row += char;
      size += length;
    }
    result.push(row);
  }
  return result;
}

function Menu({ items, selected, height }) {
  const start = Math.max(0, Math.min(selected - Math.floor(height / 2), items.length - height));
  return <>
    {items.slice(start, start + height).map(([, label], i) => {
      const active = start + i === selected;
      return <Text key={i} color={active ? "cyan" : undefined} bold={active} wrap="truncate">
        {active ? "› " : "  "}{label}
      </Text>;
    })}
    {items.length > height && <Text dimColor>{selected + 1} / {items.length}</Text>}
  </>;
}

function Wizard() {
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [state, setState] = useState(initialState);
  // Ink can deliver several keys before React commits the next frame.
  const latest = useRef(state);
  const request = useRef(null);
  const { pages, uiLocale, error, busy, offset = 0 } = state;
  const page = pages.at(-1);
  const ui = messages[uiLocale];
  const items = choices(page, state, ui);
  const selected = items.findIndex(([value]) => value === state[page]);
  const editing = page === "folder" || page === "manual";
  const detail = error ?? (page === "model" ? state.diagnostic : null);
  const height = Math.max(1, rows - 12 - (detail ? items.length : 0));
  const lines = wrap(page === "review" ? review(state, ui) : detail?.split("\n") ?? [], columns - 4);
  const maxOffset = Math.max(0, lines.length - height);
  const top = Math.min(offset, maxOffset);

  function update(patch) {
    latest.current = { ...latest.current, error: null, offset: 0, ...patch };
    setState(latest.current);
  }

  async function accept(answers) {
    if (editing && !answers[page].trim()) {
      update({ error: page === "folder" ? ui.invalidFolder : ui.invalidId });
      return;
    }
    // Esc can dismiss a lookup before the adapter returns.
    const controller = new AbortController();
    request.current = controller;
    let stage;
    try {
      const { next, ...patch } = await nextPage(page, answers, name => {
        stage = name;
        if (request.current === controller) update({ busy: ui[name] });
      }, controller.signal);
      if (request.current === controller) {
        update({ ...patch, pages: [...pages, next], busy: null, editing: false });
      }
    } catch (cause) {
      if (request.current !== controller) return;
      const title = stage === "checking" ? ui.invalidFolder :
        stage === "validating" ? ui.invalidSettings : ui.agentError;
      const detail = [cause.code, cause.message].filter(Boolean).join("\n");
      update({ busy: null, editing: false, error: `${title}\n${detail}` });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  useInput((input, key) => {
    if (key.eventType === "release") return;
    const current = latest.current;
    if (key.escape || (key.ctrl && input === "c")) {
      const waiting = request.current;
      request.current = null;
      waiting?.abort();
      if (!key.escape || page === "language") {
        exit({ cancelled: true, uiLocale });
        return;
      }
      update({ pages: waiting ? pages : pages.slice(0, -1), busy: null, editing: false });
      return;
    }
    if (request.current) return;
    if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
      const direction = key.upArrow || key.pageUp ? -1 : 1;
      if (maxOffset && (!items.length || key.pageUp || key.pageDown)) {
        const offset = Math.max(0, Math.min((current.offset ?? 0) + direction, maxOffset));
        update({ offset, error });
      } else if (items.length && (key.upArrow || key.downArrow)) {
        const position = items.findIndex(([value]) => value === current[page]);
        const index = (position + direction + items.length) % items.length;
        update(choose(page, items[index][0]));
      }
      return;
    }
    if (page === "review") {
      if (!key.ctrl && !key.meta && /^(y+|д+)$/iu.test(input)) {
        exit({ cancelled: false, uiLocale, selections: state.selections });
      }
      return;
    }
    if (key.return) {
      void accept(current);
    } else if (editing) {
      if (key.ctrl && input === "u") update({ [page]: "", editing: true });
      else if (key.backspace || key.delete) {
        update({ [page]: [...current[page]].slice(0, -1).join(""), editing: true });
      } else if (!key.ctrl && !key.meta && input && !/\p{Cc}/u.test(input)) {
        update({ [page]: (current.editing ? current[page] : "") + input, editing: true });
      }
    }
  });

  const action = page === "review" ? ui.confirm : editing ? ui.edit : ui.select;
  const scroll = items.length ? ui.pageScroll : ui.scroll;
  const back = page === "language" ? `Esc ${ui.cancel}` : ui.back;
  return <Box flexDirection="column" paddingX={2} paddingY={1}>
    <Text bold color="cyan">Idea2Go   {ui.step} {steps[page]} / 5</Text>
    <Box marginY={1}><Text bold>{ui[page]}</Text></Box>
    {busy ? <Text>{busy}</Text> : <>
      {editing && <Text color="cyan" wrap="truncate-start">› {state[page]}▏</Text>}
      <Menu items={items} selected={selected} height={height} />
      {page === "agent" && !state.agents[selected].available && <Text color="yellow">{ui.doctor}</Text>}
      {page === "model" && !state.models.length && <Text color="yellow">{ui.noModels}</Text>}
      {lines.length > 0 && <Text color={error ? "red" : undefined}>{lines.slice(top, top + height).join("\n")}</Text>}
      {page === "review" && state.inPlace && <Text color="yellow">{ui.cleanup}</Text>}
    </>}
    <Box marginTop={1}>
      <Text dimColor>{busy ? "" : action + "   "}{maxOffset ? scroll + "   " : ""}{back}   Ctrl+C {ui.cancel}</Text>
    </Box>
  </Box>;
}

export async function runWizard() {
  const app = render(<Wizard />, {
    interactive: true, alternateScreen: true, exitOnCtrlC: false, patchConsole: false
  });
  const result = await app.waitUntilExit();
  if (result.cancelled) process.stdout.write(messages[result.uiLocale].cancelled + "\n");
  return result;
}
