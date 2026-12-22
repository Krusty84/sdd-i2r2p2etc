/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import path from "node:path";
import { Box, Text } from "ink";
import { formatMessage } from "../../core/errors.mjs";
import { count, panel } from "./screen.mjs";

const bg = "#101721", bar = "#192331", tint = "#142d32", rule = "#314256";
const accent = "#70e3d6", green = "#75dca8", red = "#ff9292", white = "#e0e9f4", muted = "#a3b5cc";
const width = Bun.stringWidth;
const plain = value => Bun.stripANSI(String(value)).replaceAll("\t", "    ").replace(/\p{Cc}/gu, "");
const color = state => state === "passed" || state === "available" ? green :
  state === "failed" || state === "absent" ? red : muted;
const mark = state => ({ passed: "✓", failed: "×", skipped: "?", na: "–" })[state];

function wrap(text, columns) {
  const lines = [];
  for (const raw of text.split(/\r?\n/u)) {
    let line = "", size = 0;
    for (const char of plain(raw)) {
      if (size + width(char) > columns) {
        const space = line.lastIndexOf(" ");
        const end = space > columns / 2 ? space + 1 : line.length;
        lines.push(line.slice(0, end));
        line = line.slice(end);
        size = width(line);
      }
      line += char;
      size += width(char);
    }
    lines.push(line);
  }
  return lines;
}

function Header({ data, wide, padding }) {
  const { ui, projectRoot, revision, time, errors } = data;
  const stats = [[ui.revision, revision], [ui.checked, time],
    [ui.result, errors.length ? "× " + count(errors.length, ui.errors) : "✓ " + ui.passed]];
  return <Box backgroundColor={bar} flexDirection={wide ? "row" : "column"} height={wide ? 4 : 2}
    paddingX={padding} justifyContent="space-between" alignItems={wide ? "center" : "stretch"}>
    <Text color={white} wrap="truncate"><Text color={accent} bold>›_ </Text><Text bold>Idea2Go Validator</Text>
      <Text color={muted}> / </Text>{plain(path.basename(projectRoot))}</Text>
    <Box flexShrink={0} justifyContent="space-between">
      {stats.map(([label, value], i) => <Box key={label} flexDirection={wide ? "column" : "row"}
        paddingX={wide ? 2 : 0} alignItems="flex-end" borderStyle="single" borderColor={rule}
        borderLeft={wide && i > 0} borderTop={false} borderBottom={false} borderRight={false}>
        <Text color={muted}>{label}{wide ? "" : " "}</Text>
        <Text bold color={i < 2 ? white : errors.length ? red : green}>{value}</Text>
      </Box>)}
    </Box>
  </Box>;
}

function Navigation({ state, wide, padding, inner }) {
  const { ui, rows } = state.data;
  const active = state.mode === "summary" ? 0 : state.row;
  const tabs = ["summary", "idea", "requirements", "tasks", "links"];
  const length = tabs.reduce((n, id) => n + width(ui[id]), 0) + 18;
  const separator = "─".repeat(Math.max(0, Math.floor((inner - length - 10) / 3)));
  return <Box height={wide ? 3 : 2} paddingX={padding} paddingTop={wide ? 1 : 0} justifyContent="space-between"
    borderStyle="single" borderColor={rule} borderTop={false} borderLeft={false} borderRight={false}>
    {tabs.map((id, i) => <Box key={id}>
      {i > 1 && <Text color={rule}>{separator} </Text>}
      <Text color={active === i ? accent : muted} bold={active === i} underline={active === i}
        backgroundColor={active === i ? tint : bg}>{" "}
        {i > 0 && <Text color={color(rows[i].state)}>{mark(rows[i].state)} </Text>}{ui[id]}{" "}</Text>
    </Box>)}
  </Box>;
}

function Summary({ state, inner, height }) {
  const { ui, rows } = state.data;
  const column = Math.floor(inner * 0.38);
  const roomy = height >= 16;
  const grid = height >= 11;
  const pad = roomy ? 1 : 0;
  return <Box flexDirection="column">
    <Box paddingX={2}>
      <Box width={column}><Text color={muted} bold>{ui.check.toUpperCase()}</Text></Box>
      <Box flexGrow={1}><Text color={muted} bold>{ui.size.toUpperCase()}</Text></Box>
      <Text color={muted} bold>{ui.result.toUpperCase()}   </Text>
    </Box>
    {rows.map(({ id, name, scope, state: status, problems }, i) => {
      const active = i === state.row;
      return <Box key={id} flexDirection="column">
        {grid && <Text color={rule}>{"─".repeat(inner)}</Text>}
        <Box paddingRight={1} paddingLeft={active ? 1 : 2} marginTop={pad}
          backgroundColor={active ? tint : bg} borderStyle="single" borderColor={accent}
          borderLeft={active} borderTop={false} borderBottom={false} borderRight={false}>
          <Box width={column}><Text wrap="truncate" color={active ? accent : white} bold={active}>{plain(name)}</Text></Box>
          <Box flexGrow={1}><Text color={muted} wrap="truncate">{scope}</Text></Box>
          <Text color={color(status)}>{mark(status)} {problems.length ? count(problems.length, ui.errors) : ui[status]}</Text>
          <Text color={active ? accent : muted}>  ›</Text>
        </Box>
      </Box>;
    })}
  </Box>;
}

function body(state, info, inner, wide) {
  const { mode, data, row } = state;
  const { ui, rows, links, structure, files } = data;
  const { issue, file } = info;
  const lines = [];
  let focus = 0;
  function add(text, color = white, bold = false) {
    for (const line of wrap(text, inner)) lines.push(<Text key={lines.length} color={color} bold={bold}>{line || " "}</Text>);
  }
  function gap() { if (wide) add(""); }
  function chain({ ids, missing }, label = "") {
    const parts = ids.map(id => id ? (id === missing ? "× " : "") + id : "—");
    const text = label + parts.join(" → ");
    if (width(text) > inner) return add(text, missing ? red : white);
    lines.push(<Text key={lines.length} color={muted}>{label}
      {parts.map((part, i) => <Text key={i}>{i ? " → " : ""}
        <Text color={ids[i] === missing && missing ? red : ids[i] === issue?.record ? accent : white}>{part}</Text>
      </Text>)}
    </Text>);
  }
  if (mode === "section") {
    const current = rows[row];
    if (row === 0) {
      for (const item of structure) add(ui[item.state] + "   " + item.file, color(item.state));
    } else if (row === 4) {
      if (!links.length) add(ui.noLinks, muted);
      for (const item of links) chain(item);
    } else {
      if (file) add(file, muted);
      gap();
      for (const item of current.records ?? []) add(item.id + " — " + item.title);
    }
  } else if (mode === "issue" || mode === "document") {
    if (mode === "issue") {
      add("× " + info.title, red, true);
      gap();
      if (info.detail) add(info.detail);
      gap();
      add(issue.code, muted);
    }
    const number = issue?.line;
    const label = number ? formatMessage(ui, "line", { n: number }) : "";
    if (file) {
      const space = inner - width(plain(file)) - width(label);
      if (space > 1) add(file + " ".repeat(space) + label, muted);
      else {
        add(file, muted);
        if (label) add(label, muted);
      }
    }
    if (files.has(file) && (mode === "document" || number)) {
      gap();
      const source = files.get(file).split(/\r?\n/u);
      const digits = Math.max(3, String(source.length).length);
      const first = mode === "document" ? 0 : Math.max(0, number - 3);
      const last = mode === "document" ? source.length : Math.min(source.length, first + 3);
      for (let i = first; i < last; i++) {
        const active = number === i + 1;
        if (active) focus = Math.max(0, lines.length - 2);
        for (const [part, text] of wrap(source[i], inner - digits - 4).entries()) {
          lines.push(<Box key={lines.length} backgroundColor={active ? "#39232f" : bar}>
            <Text color={active ? red : muted}>{active ? "▌ " : "  "}</Text>
            <Text color={muted}>{(part ? "" : String(i + 1)).padStart(digits)}  </Text>
            <Text color={active ? red : white}>{text || " "}</Text>
          </Box>);
        }
      }
    }
    if (mode === "issue" && issue.record) {
      gap();
      for (const item of links) {
        if (item.ids.includes(issue.record) && (!issue.reference || item.ids.includes(issue.reference))) {
          chain(item, ui.links + "  ");
        }
      }
    }
  }
  return { lines, focus };
}

export function frame(state, { columns, rows }) {
  const { data, mode, row, selected, index, offset } = state;
  const { ui, errors } = data;
  const wide = columns >= 110 && rows >= 32;
  const padding = wide ? 3 : 1;
  const inner = Math.max(16, columns - 2 * padding);
  const info = panel(state);
  const { lines, focus } = body(state, info, inner, wide);
  const summary = mode === "summary";
  const heading = summary ? ui.summaryTitle : mode === "document" ? ui.document : ui.headings[row];
  const current = data.rows[row];
  const result = summary ? formatMessage(ui, "progress", {
    n: data.rows.filter(item => item.state === "passed").length,
    total: data.rows.filter(item => item.state !== "na").length
  }) : mode === "issue" ? formatMessage(ui, "number", { n: index + 1, total: errors.length }) :
    mode === "document" ? ui.readOnly : current.problems.length ? count(current.problems.length, ui.errors) : ui[current.state];
  const buttons = [];
  let used = 0;
  for (const [i, id] of info.actions.entries()) {
    const active = i === selected;
    const key = active ? "Enter" : ({ view: "V", again: "R", return: "Esc", back: "Esc" })[id];
    const label = " " + ui[id] + (key ? "  " + key : "") + " ";
    if (!used || used + width(label) > inner - 1) {
      used = 0;
      buttons.push([]);
    }
    buttons.at(-1).push(<Text key={id} color={active ? bg : white} bold={active}
      backgroundColor={active ? accent : bg}>{label}</Text>);
    used += width(label) + 1;
  }
  const hints = ["0–4 " + ui.sections, "↑↓ PgUp/PgDn", "Tab " + ui.select];
  if (summary && data.files.has(info.file)) hints.push("V " + ui.document);
  if (mode === "issue" && errors.length > 1) hints.push("←→ " + ui.issues);
  if (!summary) hints.push("Esc " + ui.return);
  hints.push("Q " + ui.quit);
  const footer = wrap(hints.join(" · "), inner);
  const actionHeight = 3 + buttons.length + (wide ? 4 : 0);
  const height = Math.max(1, rows - 1 - (wide ? 10 : 6) - actionHeight - footer.length - (wide ? 1 : 0));
  const maxOffset = Math.max(0, lines.length - height);
  const top = Math.min(maxOffset, offset ?? focus);
  const screen = <Box flexDirection="column" width={columns} backgroundColor={bg}>
    <Header data={data} wide={wide} padding={padding} />
    <Navigation state={state} wide={wide} padding={padding} inner={inner} />
    <Box height={wide ? 3 : 2} paddingTop={1} paddingX={padding} justifyContent="space-between">
      <Text color={muted} bold>{heading.toUpperCase()}{maxOffset ? `  ${top + 1}–${top + height}/${lines.length}` : ""}</Text>
      <Text color={summary || mode === "document" ? muted : color(current.state)}>{result}</Text>
    </Box>
    <Box flexDirection="column" height={height} paddingX={padding}>
      {summary ? <Summary state={state} height={height} inner={inner} /> : lines.slice(top, top + height)}
    </Box>
    <Box flexDirection="column" paddingX={padding} paddingY={wide ? 1 : 0} backgroundColor={tint}
      borderStyle="single" borderColor={accent} borderTop={false} borderRight={false} borderBottom={false}>
      <Text color={accent} bold>{ui.action.toUpperCase()}</Text>
      <Box flexDirection="column" marginY={wide ? 1 : 0}>
        <Text color={white} wrap="truncate" bold>{plain(info.advice ?? info.title)}</Text>
        <Text color={muted} wrap="truncate">{plain(info.hint)}</Text>
      </Box>
      {buttons.map((group, i) => <Box key={i} gap={1}>{group}</Box>)}
    </Box>
    <Box paddingX={padding} paddingTop={wide ? 1 : 0}><Text color={muted}>{footer.join("\n")}</Text></Box>
  </Box>;
  return { screen, height, maxOffset, top };
}
