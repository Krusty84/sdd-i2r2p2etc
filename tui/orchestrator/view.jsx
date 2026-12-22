/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import path from "node:path";
import { Box, Text } from "ink";
import { formatMessage } from "../../core/errors.mjs";
import { panel, shortcuts, stageInfo } from "./screen.mjs";

const bg = "#101721", bar = "#192331", tint = "#142d32";
const accent = "#70e3d6", green = "#75dca8", muted = "#a3b5cc", white = "#e0e9f4";
const yellow = "#ffca72", red = "#ff968c", purple = "#c2aafa";
const width = Bun.stringWidth;

// Never send control sequences from documents or transcripts to the terminal.
function plain(value) {
  return Bun.stripANSI(String(value)).replaceAll("\t", "    ").replace(/[^\P{Cc}\n]/gu, "");
}

function wrap(text, columns) {
  const rows = [];
  for (const line of plain(text).split("\n")) {
    let row = "", size = 0;
    for (const char of line) {
      if (size + width(char) > columns) {
        const space = row.lastIndexOf(" ");
        const split = space > columns / 2 ? space + 1 : row.length;
        rows.push(row.slice(0, split));
        row = row.slice(split);
        size = width(row);
      }
      row += char;
      size += width(char);
    }
    rows.push(row);
  }
  return rows;
}

function Header({ state, wide, padding }) {
  const { root, ui, agent } = state;
  const fields = [[ui.agent, agent.name], [ui.model, agent.model], [ui.effort, agent.effort]];
  return <Box backgroundColor={bar} flexDirection={wide ? "row" : "column"} paddingX={padding}
    height={wide ? 4 : 2} justifyContent="space-between" alignItems={wide ? "center" : "stretch"}>
    <Text color={white} wrap="truncate"><Text color={accent} bold>›_ </Text><Text bold>Idea2Go</Text>
      <Text color={muted}> / </Text>{plain(path.basename(root))}</Text>
    <Box flexShrink={0}>
      {fields.map(([name, value], i) => <Box key={name} flexDirection={wide ? "column" : "row"}
        paddingLeft={i ? 2 : 0} alignItems="flex-end">
        <Text color={muted} wrap="truncate">{name}{wide ? "" : " "}</Text>
        <Text color={i === 0 ? accent : white} bold wrap="truncate">{plain(value)}</Text>
      </Box>)}
    </Box>
  </Box>;
}

function Stages({ state, info, wide, padding }) {
  const { ui, project: { workflow, status }, viewStage } = state;
  if (state.project.unavailable) return <Box height={wide ? 3 : 2} />;
  const current = workflow.stages.findIndex(stage => stage.id === status.currentStage);
  return <Box height={wide ? 3 : 2} paddingX={padding} paddingTop={wide ? 1 : 0} justifyContent="space-between">
    <Box>
      {workflow.stages.map(({ id }, index) => {
        const selected = id === viewStage;
        const approved = status.stages[id].state === "approved";
        const mark = approved ? "✓" : index === current ? "●" : "×";
        return <Text key={id} color={muted}>
          {index ? wide ? "  ──────  " : " ─ " : ""}
          <Text bold={selected} underline={selected} backgroundColor={selected ? tint : bg}
            color={selected || index === current && !approved ? accent : approved ? green : muted}>
            {selected ? "[" : " "}{mark} {index + 1} {ui[id]}{selected ? "]" : " "}
          </Text>
        </Text>;
      })}
    </Box>
    <Text color={muted}>{info.complete ? ui.all : formatMessage(ui, "step", { n: current + 1 })}</Text>
  </Box>;
}

function bodyLines(state, info, columns, wide) {
  const { mode, ui, root, inputs, viewStage, editing, notice, error, progress, project } = state;
  const lines = [];
  function add(text, color = white, indent = 0) {
    for (const row of wrap(text, columns - indent)) {
      lines.push(<Text key={lines.length} color={color}>{" ".repeat(indent)}{row || " "}</Text>);
    }
  }
  if (mode === "document") {
    add(info.text);
  } else if (mode === "export" || mode === "done") {
    if (mode === "export") {
      add(ui.files.toUpperCase(), accent);
      add("IDEA.md   REQUIREMENTS.md   TASKS.md   TRACE.json");
      add("MANIFEST.json   AGENTS.md   validate.mjs");
      add("");
    }
    add(ui.target.toUpperCase(), accent);
    add(path.resolve(root, state.target));
  } else if (!project.pending) {
    if (!info.transcript.length) add(ui.empty, muted);
    for (const { role, text, at } of info.transcript) {
      const agent = role === "agent";
      const time = new Date(at).toTimeString().slice(0, 5);
      if (lines.length || wide) add("");
      lines.push(<Text key={lines.length} color={muted}>
        <Text color={agent ? accent : purple} bold>{agent ? "✦  " + ui.agent : "›  " + ui.you}</Text>  {time}
      </Text>);
      add(text, white, 3);
    }
    if (editing && wrap(inputs[viewStage] ?? "", columns - 5).length > 2) {
      add(ui.you, purple);
      add(inputs[viewStage], white, 3);
    }
    if (info.turn.notice) add(info.turn.notice, accent);
    if (info.turn.issue) add(info.turn.issue, red);
    if (info.problem) add(ui.invalid + " · " + info.problem, red);
    if (progress) add(progress, accent);
  }
  if (notice) add(notice, yellow);
  if (error) add(error, red);
  return lines;
}

function controls(state, info, action, columns) {
  const { ui, mode, busy, selected, editing } = state;
  const confirm = mode === "approve" || mode === "reopen";
  const { actions, title, hint } = action;
  const buttons = [];
  let length = 0;
  for (const [index, id] of actions.entries()) {
    const active = selected === index;
    const key = id === "confirm" ? "Y/Д" : id === "cancel" ? "Esc" : active ? "Enter" : shortcuts[id];
    const text = ` ${ui[id]}${key ? "  " + key : ""} `;
    if (!length || length + width(text) + 1 > columns) {
      buttons.push([]);
      length = 0;
    }
    buttons.at(-1).push(<Text key={id} backgroundColor={active ? accent : bg}
      color={active ? bg : white} bold={active}>{text}</Text>);
    length += width(text) + 1;
  }
  const input = editing ? state.inputs[state.viewStage] ?? "" : mode === "export" ? state.target : null;
  const field = input === null || busy ? [] : wrap("› " + input + "▏", columns).slice(-2);
  const text = [...wrap(title, columns), ...(hint ? wrap(hint, columns) : [])];
  const hints = [];
  if (busy === "turn") hints.push("Esc/Ctrl+C " + ui.cancel);
  else if (!busy) {
    if (field.length) hints.push("Ctrl+U " + ui.clear, "Esc " + (editing ? ui.unfocus : ui.cancel));
    else if (!confirm && mode !== "done" && !state.project.pending && !state.project.unavailable) {
      hints.push("1–3 " + ui.stages);
      if (actions.length > 1) hints.push("Tab/⇧Tab " + ui.select);
      if (actions[0] === "open") hints.push("V " + ui.document);
    }
    if (!field.length && !confirm && (mode !== "chat" || info.history)) hints.push("Esc " + ui.back);
    hints.push((field.length ? "" : "Q/") + "Ctrl+C " + ui.quit);
  }
  return { buttons, field, text, hints };
}

export function frame(state, { columns, rows }) {
  const { ui, project, mode, viewStage, busy } = state;
  const wide = columns >= 110 && rows >= 30;
  const padding = wide ? 3 : 1;
  const inner = Math.max(12, columns - 2 * padding);
  const info = stageInfo(state);
  const action = panel(state, info);
  const lines = bodyLines(state, info, inner, wide);
  const { buttons, field, text, hints } = controls(state, info, action, inner - 2);
  const result = info.text !== undefined && !project.pending && !["export", "done"].includes(mode);
  const panelHeight = 1 + text.length + buttons.length + field.length + (wide ? 3 : 0);
  const fixed = (wide ? 4 + 3 + 2 : 2 + 2 + 1) + (result ? wide ? 2 : 1 : 0) + panelHeight;
  const available = rows - fixed - 1;
  if (!busy && lines.length > available - 1) hints.splice(-1, 0, "↑↓ PgUp/PgDn");
  const footer = wrap(hints.join(" · "), inner);
  const height = Math.max(1, available - footer.length);
  const maxOffset = Math.max(0, lines.length - height);
  const top = Math.min(maxOffset, (mode === "document" ? state.docOffset : state.offset) ?? maxOffset);
  const heading = mode === "document" ? ui.document :
    mode === "export" || mode === "done" ? ui.export : ui.dialogue;
  const checked = info.valid && !info.turn.issue && !state.error;
  const screen = <Box flexDirection="column" width={columns} backgroundColor={bg}>
    <Header state={state} wide={wide} padding={padding} />
    <Stages state={state} info={info} wide={wide} padding={padding} />
    <Box height={wide ? 2 : 1} paddingX={padding} justifyContent="space-between">
      <Text color={muted} bold>{heading.toUpperCase()} / {ui[viewStage].toUpperCase()}
        {maxOffset ? `  ${top + 1}–${top + height}/${lines.length}` : ""}</Text>
      <Text color={busy ? accent : info.approved && !info.problem ? green : yellow}>
        {busy ? "◌ " : info.approved && !info.problem ? "✓ " : "● "}{action.status}
      </Text>
    </Box>
    <Box flexDirection="column" height={height} paddingX={padding}>
      {lines.slice(top, top + height)}
    </Box>
    {result && <Box paddingX={padding} height={wide ? 2 : 1} justifyContent="space-between">
      <Text color={white}>   {info.filename}   <Text color={muted}>{info.count}</Text></Text>
      <Text color={checked ? green : red}>{checked ? "✓ " + ui.valid : info.problem ? "× " + ui.invalid : ""}</Text>
    </Box>}
    <Box flexDirection="column" paddingX={padding} paddingY={wide ? 1 : 0} backgroundColor={tint}
      borderStyle="single" borderColor={accent} borderTop={false} borderRight={false} borderBottom={false}>
      <Text bold color={accent}>{(action.actions[0] === "export" ? ui.finished : ui.action).toUpperCase()}</Text>
      {text.map((line, i) => <Text key={i} bold={i === 0} color={i === 0 ? white : muted}>{line}</Text>)}
      {field.map((line, i) => <Text key={i} color={white}>{line || " "}</Text>)}
      <Box flexDirection="column" marginTop={wide ? 1 : 0}>
        {buttons.map((row, i) => <Box key={i} gap={1}>{row}</Box>)}
      </Box>
    </Box>
    <Box paddingX={padding}><Text color={muted}>{footer.join("\n") || " "}</Text></Box>
  </Box>;
  return { screen, top, maxOffset, height };
}
