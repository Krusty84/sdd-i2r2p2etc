/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Self-contained: serialized into the offline report by report.mjs.
export function reportClient() {
  "use strict";
  const data = JSON.parse(document.getElementById("report-data").textContent);
  const ru = data.locale === "ru";
  const tr = (en, russian) => ru ? russian : en;
  const $ = id => document.getElementById(id);
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (text, action, className = "btn") => {
    const node = el("button", text, className);
    node.type = "button";
    node.onclick = action;
    return node;
  };
  const unique = values => [...new Set(values)];
  const kinds = { e: tr("Expectations", "Ожидания"), r: tr("Requirements", "Требования"),
    t: tr("Tasks", "Задачи"), c: tr("Code", "Код"), v: tr("Tests", "Тесты") };
  const models = data.models;
  const entities = {
    e: models?.idea.expectations ?? [], r: models?.requirements.requirements ?? [], t: models?.tasks.tasks ?? []
  };
  const map = new Map(Object.entries(entities).flatMap(([kind, items]) => items.map(item => [item.id, { ...item, kind }])));
  const checked = data.implementation.state === "complete";
  const sites = (id, kind) => (data.implementation.sites[id]?.[kind === "c" ? "@implements" : "@verifies"] ?? [])
    .map(site => ({ ...site, kind, id: `${kind}:${site.path}:${site.line}`, title: `${site.path}:${site.line}` }));
  const rows = data.graph.flatMap(e => e.requirements.flatMap(r => r.tasks.map(t => ({ e: e.expectation, r: r.requirement, t }))));
  const fileMap = new Map(entities.t.flatMap(t => ["c", "v"].flatMap(k => sites(t.id, k))).map(s => [s.id, s]));
  const get = id => map.get(id) ?? fileMap.get(id);
  const matches = (row, id) => {
    const selected = fileMap.get(id);
    if (!selected) return Object.values(row).includes(id);
    return ["c", "v"].some(kind => sites(row.t, kind).some(site => site.path === selected.path));
  };
  const status = id => !checked ? tr("— Not checked", "— Не проверено")
    : sites(id, "c").length && sites(id, "v").length ? tr("✓ Both links", "✓ Обе связи")
    : !sites(id, "c").length && !sites(id, "v").length ? tr("⚠ No links", "⚠ Нет связей")
    : !sites(id, "c").length ? tr("⚠ No code", "⚠ Без кода") : tr("⚠ No tests", "⚠ Без тестов");
  const stateText = data.implementation.state === "complete" ? tr("Implementation scan complete", "Проверка реализации завершена")
    : data.implementation.state === "incomplete" ? tr("Implementation check incomplete", "Проверка реализации не завершена")
    : tr("Implementation not checked", "Реализация не проверялась");
  const tabs = { overview: tr("Overview", "Обзор"), table: tr("Table", "Таблица"), matrix: tr("Matrix", "Матрица"),
    graph: tr("Graph", "Граф"), diagnostics: tr("Diagnostics", "Диагностика") };
  let mode = "overview", focus = "", visible = rows, graphElement;
  const select = (id, options) => {
    const node = el("select");
    node.id = id;
    node.setAttribute("aria-label", id === "pair" ? tr("Matrix axes", "Оси матрицы") : id === "level" ? tr("Level", "Уровень") : tr("Links", "Связи"));
    for (const [value, label, disabled] of options) {
      const option = el("option", label);
      option.value = value;
      option.disabled = Boolean(disabled);
      node.append(option);
    }
    node.onchange = render;
    return node;
  };
  const search = el("input");
  search.id = "search";
  search.type = "search";
  search.placeholder = tr("Search ID, title or path", "Поиск по ID, названию, пути");
  search.setAttribute("aria-label", search.placeholder);
  search.oninput = render;
  const filter = select("filter", [["all", tr("All tasks", "Все задачи")],
    ["code", tr("No code", "Без кода"), !checked], ["tests", tr("No tests", "Без тестов"), !checked],
    ["gaps", tr("Has gaps", "Есть пробелы"), !checked]]);
  const pair = select("pair", ["er", "rt", "et", "tc", "tv", "rv"].map(p => [p, `${kinds[p[0]]} × ${kinds[p[1]]}`, !checked && /[cv]/u.test(p)]));
  const level = select("level", [["all", tr("All levels", "Все уровни")], ["WARN", "⚠ WARN"], ["ERROR", "✕ ERROR"]]);
  const reset = () => { focus = ""; search.value = ""; filter.value = "all"; level.value = "all"; close(); render(); };
  const count = el("span", "", "push muted");
  const csv = button("CSV ↓", saveCSV);
  const svgDownload = button("SVG ↓", () => {
    if (graphElement) download(new XMLSerializer().serializeToString(graphElement), "traceability.svg", "image/svg+xml");
  });
  $("tools").append(search, filter, pair, level, button(tr("Reset", "Сброс"), reset), csv, svgDownload, count);
  $("title").textContent = tr("Traceability", "Трассируемость");
  $("heading").append(el("h1", tr("Specification traceability", "Трассируемость спецификации")),
    el("p", `${tr("Revision", "Ревизия")}: ${data.revision ?? "—"} · ${data.checkedAt} · ${tr("Mode", "Режим")}: ${
      { specification: tr("Specification", "Спецификация"), implementation: tr("Implementation", "Реализация"), strict: tr("Strict", "Строгий") }[data.mode]
    } · ${{ OK: "✓ OK", WARN: "⚠ WARN", ERROR: "✕ ERROR" }[data.status]}`, "sub"));
  $("notice").textContent = `${stateText}. ${!models ? tr("Specification invalid. Chains and coverage unavailable.", "Спецификация повреждена. Цепочки и проценты недоступны.") : ""}`;
  $("notice").classList.add(data.status === "ERROR" ? "err" : data.status === "WARN" ? "gap" : "neutral");
  $("footer").textContent = tr("Markers declare links. They do not prove implementation or passing tests. Project code and tests were not run. Regenerate by running validate.mjs.",
    "Маркеры заявляют связи. Они не доказывают выполнение требований или прохождение тестов. Код и тесты проекта не запускались. Для обновления запустите validate.mjs.");

  function item(id) {
    const value = get(id);
    const node = button("", () => detail(id), value?.path ? "file" : "item");
    node.append(el("b", value?.path ? value.title : id, "id"));
    if (value && !value.path) node.append(el("span", value.title));
    return node;
  }
  function locations(id, kind) {
    const node = el("div");
    const list = sites(id, kind);
    if (list.length) list.forEach(site => node.append(item(site.id)));
    else node.append(el("span", checked ? tr("⚠ No link", "⚠ Нет связи") : tr("— Not checked", "— Не проверено"), checked ? "chip gap" : "chip neutral"));
    return node;
  }
  function table(list) {
    const node = el("table", undefined, "tabular");
    const head = el("thead");
    const header = el("tr");
    [kinds.e, kinds.r, kinds.t, kinds.c, kinds.v, tr("Task links", "Связи задачи")].forEach(text => header.append(el("th", text)));
    head.append(header);
    const body = el("tbody");
    for (const row of list) {
      const line = el("tr");
      for (const key of ["e", "r", "t", "c", "v", "status"]) {
        const cell = el("td");
        cell.append(key === "status" ? el("span", status(row.t)) : /[cv]/u.test(key) ? locations(row.t, key) : item(row[key]));
        line.append(cell);
      }
      body.append(line);
    }
    node.append(head, body);
    return node;
  }
  function formatCoverage(counts) {
    if (!counts || counts.total === 0) return "—";
    const { both, total } = counts;
    const percent = Math.floor(both * 1000 / total) / 10;
    const value = percent.toLocaleString(ru ? "ru-RU" : "en-US", { maximumFractionDigits: 1 });
    return `${value}% (${both}/${total})`;
  }
  function overview() {
    const node = el("div", undefined, "overview");
    const stats = el("div", undefined, "summary card");
    const counts = data.implementation.counts;
    for (const [text, value, gap] of [
      [tr("Complete links", "Полные связи"), formatCoverage(counts)],
      [kinds.c, counts ? `${counts.code}/${counts.total}` : "—"], [kinds.v, counts ? `${counts.tests}/${counts.total}` : "—"],
      [tr("Tasks with gaps", "Задачи с пробелами"), counts?.gaps ?? "—", true]
    ]) {
      const stat = button("", () => { filter.value = gap ? "gaps" : "all"; focus = ""; search.value = ""; mode = "table"; render(); }, "stat");
      stat.disabled = !models || !checked;
      stat.append(el("p", text), el("strong", value));
      stats.append(stat);
    }
    node.append(stats, el("p", Object.entries(entities).map(([k, values]) => `${kinds[k]}: ${models ? values.length : "—"}`).join(" · ")),
      el("h2", tr("File integrity", "Целостность файлов")));
    for (const file of data.files) node.append(el("p", `${{ OK: "✓ OK", WARN: "⚠ WARN", ERROR: "✕ ERROR", NOT_CHECKED: tr("— Not checked", "— Не проверено") }[file.status]} · ${file.file}`));
    return node;
  }
  function matrix(list) {
    const [a, b] = pair.value;
    const fileAxis = b === "c" || b === "v";
    const left = unique(list.map(row => row[a]));
    const right = unique(list.flatMap(row => fileAxis ? sites(row.t, b).map(s => s.id) : [row[b]]));
    if (left.length * right.length > 40000) return el("p", tr("Matrix limited to 40,000 cells. Select a branch or use search.", "Матрица ограничена 40 000 ячейками. Выберите ветвь или используйте поиск."), "blank");
    const node = el("table", undefined, "matrix");
    const head = el("thead"), header = el("tr");
    header.append(el("th", `${kinds[a]} ↓ / ${kinds[b]} →`, "axis"));
    right.forEach(id => { const cell = el("th"); cell.append(item(id)); header.append(cell); });
    head.append(header);
    const body = el("tbody");
    for (const id of left) {
      const line = el("tr"), title = el("th", undefined, "axis");
      title.append(item(id)); line.append(title);
      for (const target of right) {
        const cell = el("td");
        const paths = list.filter(row => row[a] === id && (fileAxis ? sites(row.t, b).some(s => s.id === target) : row[b] === target));
        if (paths.length) cell.append(button("✓", () => {
          focus = id; render(); open(`${id} → ${get(target)?.title ?? target}`);
          $("side").append(item(id), item(target), table(paths));
        }, "hit ok"));
        else cell.append(el("span", "·", "empty"));
        line.append(cell);
      }
      body.append(line);
    }
    node.append(head, body);
    return node;
  }
  function graph(list) {
    const wrapper = el("div");
    const taskIds = unique(list.map(row => row.t));
    if (taskIds.length > 120) {
      wrapper.append(el("p", tr("Graph limited to the first 120 tasks. Select a branch or use search.", "Граф ограничен первыми 120 задачами. Выберите ветвь или используйте поиск."), "alert gap"));
      list = list.filter(row => taskIds.slice(0, 120).includes(row.t));
    }
    const svg = (tag, attrs, text) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const positions = new Map(), edges = new Map();
    for (const [column, kind] of ["e", "r", "t"].entries()) {
      unique(list.map(row => row[kind])).forEach((id, i) => positions.set(id, { x: 20 + column * 310, y: 55 + i * 75, value: get(id) }));
    }
    let siteIndex = 0;
    if (checked) for (const kind of ["c", "v"]) {
      for (const id of unique(list.map(row => row.t))) {
        const values = sites(id, kind);
        if (!values.length) values.push({ id: `missing:${kind}:${id}`, kind, title: `${kinds[kind]}: ${tr("No link", "Нет связи")}`, missing: true });
        for (const value of values) {
          if (!positions.has(value.id)) positions.set(value.id, { x: 950, y: 55 + siteIndex++ * 75, value });
          edges.set(`${id}\n${value.id}`, [id, value.id]);
        }
      }
    }
    for (const row of list) {
      edges.set(`${row.e}\n${row.r}`, [row.e, row.r]);
      edges.set(`${row.r}\n${row.t}`, [row.r, row.t]);
    }
    const height = Math.max(220, ...[...positions.values()].map(p => p.y + 90));
    graphElement = svg("svg", { xmlns: "http://www.w3.org/2000/svg", width: 1260, height, viewBox: `0 0 1260 ${height}`, class: "graph-svg", role: "img", "aria-label": tabs.graph });
    graphElement.append(svg("rect", { width: 1260, height, fill: "#f5f8fa" }));
    [kinds.e, kinds.r, kinds.t, `${kinds.c} / ${kinds.v}`].forEach((label, i) => graphElement.append(svg("text", { x: 20 + i * 310, y: 28, fill: "#445f73", "font-family": "sans-serif", "font-size": 14 }, label)));
    for (const [from, to] of edges.values()) {
      const a = positions.get(from), b = positions.get(to);
      graphElement.append(svg("path", { d: `M${a.x + 270},${a.y + 27} C${a.x + 290},${a.y + 27} ${b.x - 20},${b.y + 27} ${b.x},${b.y + 27}`,
        fill: "none", stroke: b.value.missing ? "#9a5004" : "#78949f", "stroke-width": 1.5, "stroke-dasharray": b.value.missing ? "5 4" : "none" }));
    }
    for (const [id, { x, y, value }] of positions) {
      const group = svg("g", { role: "button", tabindex: 0, "aria-label": `${id} ${value.title}` });
      const action = () => detail(value.missing ? id.split(":").at(-1) : id);
      group.onclick = action;
      group.onkeydown = event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); } };
      group.append(svg("title", {}, `${id} ${value.title}`), svg("rect", { x, y, width: 270, height: 55, rx: 7,
        fill: value.missing ? "#fff1d9" : "white", stroke: focus === id ? "#00766d" : "#78949f", "stroke-dasharray": value.missing ? "5 4" : "none" }),
      svg("text", { x: x + 10, y: y + 20, fill: "#2456a1", "font-family": "sans-serif", "font-size": 12 }, value.path || value.missing ? kinds[value.kind] : id),
      svg("text", { x: x + 10, y: y + 40, fill: "#172e42", "font-family": "sans-serif", "font-size": 12 }, value.title.length > 36 ? value.title.slice(0, 33) + "…" : value.title));
      graphElement.append(group);
    }
    wrapper.append(graphElement);
    return wrapper;
  }
  function diagnostics() {
    const node = el("div", undefined, "overview");
    for (const d of data.diagnostics.filter(d => level.value === "all" || d.level === level.value)) {
      const line = el("div", undefined, `alert ${d.level === "ERROR" ? "err" : "gap"}`);
      line.append(el("strong", `${d.level === "ERROR" ? "✕" : "⚠"} ${d.level} ${d.code ?? ""}`),
        el("p", d.message), el("p", [d.file, d.line, d.id].filter(x => x !== undefined).join(" · ")));
      if (map.has(d.id)) line.append(item(d.id));
      node.append(line);
    }
    if (!node.childNodes.length) node.append(el("p", tr("No diagnostics", "Нет сообщений")));
    return node;
  }
  function render() {
    const query = search.value.toLocaleLowerCase();
    visible = rows.filter(row => (!focus || matches(row, focus)) &&
      [row.e, row.r, row.t, ...Object.values(row).map(id => get(id).title), ...["c", "v"].flatMap(k => sites(row.t, k).map(s => s.path))].join(" ").toLocaleLowerCase().includes(query) &&
      (filter.value === "all" || checked && (filter.value === "code" ? !sites(row.t, "c").length
        : filter.value === "tests" ? !sites(row.t, "v").length : !sites(row.t, "c").length || !sites(row.t, "v").length)));
    $("tabs").replaceChildren(...Object.entries(tabs).map(([key, text]) => {
      const tab = button(text, () => { mode = key; render(); }, `tab ${mode === key ? "active" : ""}`);
      tab.setAttribute("aria-pressed", String(mode === key));
      return tab;
    }));
    count.textContent = `${tr("Visible tasks", "Видимые задачи")}: ${unique(visible.map(row => row.t)).length} / ${models ? entities.t.length : "—"}`;
    pair.hidden = mode !== "matrix"; level.hidden = mode !== "diagnostics";
    svgDownload.hidden = mode !== "graph"; csv.disabled = !visible.length;
    $("focusbar").replaceChildren();
    if (focus) $("focusbar").append(el("span", `${tr("Selected branch", "Выбранная ветвь")}: ${get(focus)?.path ?? get(focus)?.title ?? focus} `),
      button(tr("Full graph / clear selection", "Полный граф / снять выбор"), () => { focus = ""; render(); }));
    graphElement = null;
    $("pane").replaceChildren(mode === "overview" ? overview() : mode === "diagnostics" ? diagnostics()
      : !models || !visible.length ? el("p", tr("No chains available", "Нет доступных цепочек"), "blank")
      : mode === "table" ? table(visible) : mode === "matrix" ? matrix(visible) : graph(visible));
    svgDownload.disabled = !graphElement;
  }
  let returnTo;
  function close() {
    $("shade").hidden = $("side").hidden = true;
    if (returnTo?.isConnected) returnTo.focus();
  }
  function open(title) {
    returnTo = document.activeElement;
    const exit = button("×", close, "close");
    exit.setAttribute("aria-label", tr("Close", "Закрыть"));
    $("side").replaceChildren(exit, el("h2", title));
    $("side").setAttribute("role", "dialog");
    $("side").setAttribute("aria-label", title);
    $("shade").hidden = $("side").hidden = false;
    $("side").scrollTop = 0;
    exit.focus();
  }
  function detail(id) {
    const value = get(id);
    if (!value) return;
    focus = id; render(); open(value.path ? value.title : `${id} · ${value.title}`);
    const fields = { actor: tr("Actor", "Пользователь"), expectation: tr("Expectation", "Ожидание"), rationale: tr("Rationale", "Причина"),
      statement: tr("Description", "Описание"), objective: tr("Objective", "Цель"), acceptanceCriteria: tr("Acceptance criteria", "Критерии приёмки"),
      deliverables: tr("Deliverables", "Результаты"), doneWhen: tr("Completion criteria", "Критерии готовности") };
    for (const [field, label] of Object.entries(fields)) if (value[field]) {
      $("side").append(el("h3", label), el("p", Array.isArray(value[field]) ? value[field].join("\n") : value[field]));
    }
    const related = rows.filter(row => matches(row, id));
    $("side").append(el("h3", tr("Related elements", "Связанные элементы")));
    const ids = unique(related.flatMap(row => [...Object.values(row), ...["c", "v"].flatMap(k => sites(row.t, k).map(s => s.id))]));
    ids.filter(other => other !== id).forEach(other => $("side").append(item(other)));
    for (const view of ["table", "matrix", "graph"]) $("side").append(button(tabs[view], () => { mode = view; close(); render(); }));
  }
  function download(text, name, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = el("a"); link.href = url; link.download = name;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function saveCSV() {
    const cell = value => {
      const text = String(value);
      return '"' + (/^[\s\u0000-\u001f]*[=+@-]/u.test(text) || /^[\t\r\n]/u.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
    };
    const lines = [[kinds.e, kinds.r, kinds.t, kinds.c, kinds.v, tr("Status", "Статус")], ...visible.map(row => [
      ...["e", "r", "t"].map(k => `${row[k]} ${get(row[k]).title}`),
      ...["c", "v"].map(k => sites(row.t, k).map(s => s.title).join("\n")), status(row.t)
    ])];
    download("\ufeff" + lines.map(line => line.map(cell).join(",")).join("\r\n"), "traceability.csv", "text/csv;charset=utf-8");
  }
  $("shade").onclick = close;
  document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });
  render();
}
