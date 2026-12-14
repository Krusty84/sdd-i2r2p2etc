/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Workspace webview (option 3a): stage strip · Board/Graph toggle · layered trace graph.
// Graph = HTML nodes over an SVG edge layer; simple layered layout (columns = stages,
// rows ordered by barycenter of parents). Pan with drag, zoom with wheel / buttons.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const NODE_W = 170, NODE_H = 46, COL_GAP = 78, ROW_GAP = 54, PAD = 24, TOP = 56;
  let S = null;
  let cam = vscode.getState()?.cam || { x: 0, y: 0, k: 1 };
  let lastRender = '';
  let fitted = !!vscode.getState()?.cam;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const post = (m) => vscode.postMessage(m);
  const pfx = (id) => id.split('-')[0];
  const color = (p) => `var(--${p === 'EXP' ? 'exp' : p === 'REQ' ? 'req' : 'task'})`;

  /** Build the visible graph (nodes + edges) and compute its layout. */
  function buildGraph(model, showRetired) {
    const nodes = new Map();
    for (const e of Object.values(model.entities)) if (showRetired || !e.retired) nodes.set(e.id, { ...e, parents: [...e.parents], children: [...e.children] });
    const edges = model.edges.filter((e) => nodes.has(e.source) && nodes.has(e.target)).map((e) => ({ ...e }));
    const gapIds = new Set(model.gaps.filter((g) => g.kind === 'unlinked' || g.kind === 'uncovered').map((g) => g.id));
    // layout
    const cols = model.stages.map((s) => s.prefix);
    const byCol = cols.map((p) => [...nodes.values()].filter((n) => n.prefix === p).sort((a, b) => a.id.localeCompare(b.id)));
    const pos = new Map();
    byCol.forEach((list, ci) => {
      if (ci > 0) {
        const prevRow = (id) => (pos.has(id) ? pos.get(id).row : null);
        list.forEach((n, i) => { const rows = n.parents.map(prevRow).filter((r) => r != null); n._bc = rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : i + 999; });
        list.sort((a, b) => a._bc - b._bc || a.id.localeCompare(b.id));
      }
      list.forEach((n, row) => pos.set(n.id, { x: PAD + ci * (NODE_W + COL_GAP), y: TOP + row * (NODE_H + ROW_GAP), row }));
    });
    const height = TOP + Math.max(0, ...byCol.map((l) => l.length)) * (NODE_H + ROW_GAP) + PAD;
    const width = PAD * 2 + cols.length * NODE_W + (cols.length - 1) * COL_GAP;
    return { nodes, edges, pos, gapIds, cols, width, height };
  }

  function chainOf(nodes, id) {
    const set = new Set(); if (!id || !nodes.has(id)) return set;
    const walk = (i, dir, seen) => { if (seen.has(i)) return; seen.add(i); set.add(i); const n = nodes.get(i); if (n) for (const j of n[dir]) walk(j, dir, seen); };
    walk(id, 'parents', new Set()); walk(id, 'children', new Set()); return set;
  }

  function render() {
    if (!S) return;
    const { model, selection, view, showRetired, busy } = S;
    if (!model) { app.innerHTML = `<div class="empty">No SDD workspace found (expected .agents/STATUS.json).</div>`; return; }
    const g = buildGraph(model, showRetired);
    const chain = chainOf(g.nodes, selection);
    const cur = model.stages.find((s) => s.id === model.currentStage);
    const stateIcon = (s) => (s.state === 'approved' ? '<span class="ok">✓</span>' : s.state === 'draft' ? '<span style="color:var(--accent)">●</span>' : '<span class="muted">⊘</span>');

    app.innerHTML = `
<div class="toolbar">
  <div class="seg"><button data-view="board" class="${view === 'board' ? 'on' : ''}">Board</button><button data-view="graph" class="${view === 'graph' ? 'on' : ''}">Graph</button></div>
  <div class="stages">${model.stages.map((s, i) => `${i ? '<span class="sep">›</span>' : ''}${stateIcon(s)} <span class="${s.id === cur.id ? '' : 'muted'}">${esc(s.id)}${s.id === cur.id ? ` · ${s.state} · rev ${model.revision}` : ''}</span>`).join('')}</div>
  <span class="spacer"></span>
  <span class="muted">Coverage</span><span class="coverage">${model.stages.map((s) => `<span style="color:${color(s.prefix)}">${s.prefix} ${s.coverage.covered}/${s.coverage.total}</span>`).join(' · ')}</span>
  <span class="chip ${showRetired ? 'on' : ''}" id="toggle-retired">retired</span>

  ${busy ? '<span class="muted">⋯ agent working</span>' : ''}
</div>
${view === 'graph' ? renderGraph(g, chain, selection, model) : renderBoard(g, chain, selection)}`;

    app.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => post({ type: 'setView', view: b.dataset.view })));
    document.getElementById('toggle-retired').onclick = () => post({ type: 'toggleRetired' });
    app.querySelectorAll('.node').forEach((n) => {
      n.onclick = (e) => { e.stopPropagation(); post({ type: 'select', id: n.dataset.id === selection ? null : n.dataset.id }); };
      n.ondblclick = () => post({ type: 'open', id: n.dataset.id });
      n.onkeydown = (e) => { if (e.key === 'Enter') n.ondblclick(); if (e.key === ' ') { e.preventDefault(); n.onclick(e); } };
    });
    app.querySelectorAll('[data-open]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); post({ type: 'open', id: b.dataset.open }); }));
    if (view === 'graph') wireCanvas(g);
  }

  function nodeHtml(n, g, chain, selection, badge) {
    const cls = ['node', n.retired ? 'retired' : '', g.gapIds.has(n.id) ? 'gap' : '', n.id === selection ? 'sel' : chain.has(n.id) ? 'chain' : '', selection && !chain.has(n.id) ? 'dim' : ''].join(' ');
    const p = g.pos.get(n.id);
    const status = n.retired ? '<span class="muted">retired</span>' : g.gapIds.has(n.id) ? `<span class="warn">${n.children.length ? 'unlinked' : 'no ' + (n.prefix === 'EXP' ? 'REQ' : 'TASK')}</span>` : (badge || '');
    return `<div class="${cls}" data-id="${n.id}" role="button" tabindex="0" title="${esc(n.title)}" ${p ? `style="left:${p.x}px;top:${p.y}px"` : ''}><div class="id ${n.prefix}"><span>${n.id}${n.parents.length ? ` <span class="muted">← ${n.parents.length > 1 ? n.parents.length + ' ' + pfx(n.parents[0]) : n.parents[0]}</span>` : ''}</span>${status}</div><div class="title">${esc(n.title)}</div></div>`;
  }

  function renderGraph(g, chain, selection, model) {
    const mid = (p, side) => ({ x: p.x + (side === 'r' ? NODE_W : 0), y: p.y + NODE_H / 2 });
    const paths = g.edges.map((e) => {
      const a = mid(g.pos.get(e.source), 'r'), b = mid(g.pos.get(e.target), 'l');
      const c = (b.x - a.x) / 2;
      const hi = chain.has(e.source) && chain.has(e.target);
      return `<path d="M${a.x} ${a.y} C${a.x + c} ${a.y} ${b.x - c} ${b.y} ${b.x} ${b.y}" class="${e.origin === 'draft' ? 'draft' : ''} ${hi ? 'hi' : ''} ${selection && !hi ? 'dim' : ''}"></path>`;
    }).join('');
    const labels = g.cols.map((p, i) => { const st = model.stages[i]; return `<div class="col-label" style="left:${PAD + i * (NODE_W + COL_GAP)}px;top:14px;width:${NODE_W}px;color:${color(p)}">${p} · ${esc(st.artifact.split('/').pop())}</div>`; }).join('');
    const sel = selection && g.nodes.get(selection);
    let pop = '';
    if (sel) {
      const p = g.pos.get(sel.id);
      const chainIds = [...chain].filter((id) => g.nodes.has(id)).sort((a, b) => g.cols.indexOf(pfx(a)) - g.cols.indexOf(pfx(b)) || a.localeCompare(b));
      pop = `<div class="pop" style="left:${p.x}px;top:${p.y + NODE_H + 8}px"><div class="h">${sel.id} · chain</div><div>${chainIds.map((id) => `<span class="id ${pfx(id)}">${id}</span>`).join(' → ')}</div>
        <div class="acts">${sel.line === null ? '<span class="muted">No longer in the artifact</span>' : `<button data-open="${sel.id}">Open in ${esc(model.stages.find((s) => s.prefix === sel.prefix).artifact.split('/').pop())}</button>`}</div></div>`;
    }
    return `<div id="canvas"><div id="world" style="transform:translate(${cam.x}px,${cam.y}px) scale(${cam.k});width:${g.width}px;height:${g.height}px">
  ${labels}<svg id="edges" width="${g.width}" height="${g.height}">${paths}</svg>
  ${[...g.nodes.values()].map((n) => nodeHtml(n, g, chain, selection)).join('')}${pop}</div>
  <div class="legend"><span><i></i>trace link</span><span><i class="hi"></i>selected chain</span><span><i class="pr"></i>draft link</span></div>
  <div class="zoom"><button data-zoom="1">+</button><button data-zoom="-1">−</button><button data-zoom="0" title="fit">⊡</button></div></div>`;
  }

  function renderBoard(g, chain, selection) {
    return `<div id="board">${g.cols.map((p) => `<div class="colhead" style="color:${color(p)}">${p} · ${[...g.nodes.values()].filter((n) => n.prefix === p).length}</div>`).join('')}
      ${g.cols.map((p) => `<div class="col">${[...g.nodes.values()].filter((n) => n.prefix === p).map((n) => nodeHtml(n, g, chain, selection)).join('')}</div>`).join('')}</div>`;
  }

  function wireCanvas(g) {
    const canvas = document.getElementById('canvas'), world = document.getElementById('world');
    const apply = () => { world.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${cam.k})`; vscode.setState({ cam }); };
    const fit = () => { const r = canvas.getBoundingClientRect(); cam.k = Math.min(1.4, Math.max(.3, Math.min((r.width - 40) / g.width, (r.height - 60) / g.height))); cam.x = (r.width - g.width * cam.k) / 2; cam.y = 10; apply(); };
    if (!fitted) { fit(); fitted = true; }
    let drag = null;
    canvas.onmousedown = (e) => { if (e.target.closest('.node,.pop,button,.chip')) return; drag = { x: e.clientX - cam.x, y: e.clientY - cam.y }; canvas.classList.add('panning'); };
    window.onmousemove = (e) => { if (!drag) return; cam.x = e.clientX - drag.x; cam.y = e.clientY - drag.y; apply(); };
    window.onmouseup = () => { drag = null; canvas.classList.remove('panning'); };
    canvas.onclick = (e) => { if (!e.target.closest('.node,.pop,button,.chip') && S.selection) post({ type: 'select', id: null }); };
    canvas.onwheel = (e) => { e.preventDefault(); const r = canvas.getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top; const k = Math.min(2.5, Math.max(.25, cam.k * (e.deltaY < 0 ? 1.1 : 0.9))); cam.x = mx - (mx - cam.x) * (k / cam.k); cam.y = my - (my - cam.y) * (k / cam.k); cam.k = k; apply(); };
    canvas.querySelectorAll('[data-zoom]').forEach((b) => (b.onclick = () => { const d = +b.dataset.zoom; if (!d) return fit(); const r = canvas.getBoundingClientRect(); const k = Math.min(2.5, Math.max(.25, cam.k * (d > 0 ? 1.2 : 1 / 1.2))); cam.x = r.width / 2 - (r.width / 2 - cam.x) * (k / cam.k); cam.y = r.height / 2 - (r.height / 2 - cam.y) * (k / cam.k); cam.k = k; apply(); }));
  }

  window.addEventListener('message', (e) => {
    if (e.data.type !== 'state') return;
    S = e.data.state;
    const signature = JSON.stringify([S.model, S.selection, S.view, S.showRetired, S.busy]);
    if (signature !== lastRender) { lastRender = signature; render(); }
  });
  window.addEventListener('resize', () => render());
  post({ type: 'ready' });
})();
