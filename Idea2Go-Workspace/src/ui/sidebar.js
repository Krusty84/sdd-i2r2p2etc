/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Pipeline and artifacts share the controller with the chat in Panel.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};
  const collapsed = new Set(saved.collapsed || []);
  let S;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const post = message => vscode.postMessage(message);
  const icon = state => state === 'approved' ? '<span class="ok">✓</span>' : state === 'draft' ? '<span class="accent">●</span>' : '<span class="muted">⊘</span>';
  function render() {
    const { model } = S;
    const busy = S.busy || S.remoteBusy;
    const disabled = busy || !S.trusted;
    const current = model?.stages.find(s => s.id === model.currentStage);
    const blockers = model?.blockers[current.id] || [];
    app.innerHTML = `<div class="toolbar"><button class="primary" data-command="openChat">Open Idea2Go Chat</button></div>
      ${!S.trusted ? '<div class="banner warn">Trust this VS Code workspace to use Codex. <button data-command="manageTrust">Manage Workspace Trust</button></div>' : ''}
      ${!model ? `<div class="empty">Open a project with the SDD kit installed (.agents/STATUS.json). ${esc(S.error || '')}</div>` : `
      <section class="${collapsed.has('pipeline') ? 'collapsed' : ''}"><h3 data-toggle="pipeline">⌄ Pipeline</h3>
      ${model.stages.map(s => `<div class="row ${s.id === current.id ? 'current' : ''} ${s.state === 'locked' ? 'dim' : ''}" data-artifact="${esc(s.artifact)}">${icon(s.state)}<span class="name">${esc(s.id)}</span><span class="meta">${esc(s.state)}${s.id === current.id ? ` · rev ${model.revision}` : ''}${s.digestMatches === false ? ' <span class="warn">changed</span>' : ''}</span></div>`).join('')}
      <div class="stage-actions"><button data-action="draft" ${disabled || current.state !== 'draft' ? 'disabled' : ''}>Draft</button><button data-action="review" ${disabled ? 'disabled' : ''}>Review</button><button class="primary" data-action="approve" ${disabled || blockers.length ? 'disabled' : ''} title="${esc(blockers.join('\n'))}">Approve</button></div>
      <div class="stage-actions"><button data-action="reject" ${disabled || current.state !== 'draft' ? 'disabled' : ''}>Reject</button><button data-action="reopen" ${disabled || !model.stages.some(s => s.state === 'approved') ? 'disabled' : ''}>Reopen…</button><button data-action="validate" ${busy ? 'disabled' : ''}>Validate</button></div>
      ${blockers.length && current.state === 'draft' ? `<div class="blockers">${esc(blockers[0])}${blockers.length > 1 ? ` (+${blockers.length - 1})` : ''}</div>` : ''}</section>
      <section class="${collapsed.has('artifacts') ? 'collapsed' : ''}"><h3 data-toggle="artifacts">⌄ Artifacts <span class="tail warn">${model.errors.length ? `${model.errors.length} issues` : ''}</span></h3>
      ${model.stages.map(s => `<div class="row ${s.exists ? '' : 'dim'}" data-artifact="${esc(s.artifact)}"><span class="muted">▫</span><span class="name">${esc(s.artifact)}</span><span class="meta">${s.ids.length} ${esc(s.prefix)}</span></div>`).join('')}
      <div class="row" data-artifact=".agents/STATUS.json"><span class="name">.agents/STATUS.json</span><span class="meta">rev ${model.revision}</span></div>
      <div class="row" data-artifact=".agents/TRACE.json"><span class="name">.agents/TRACE.json</span><span class="meta">${model.edges.length} links · ${model.gaps.length} gaps</span></div>
      <div class="row" data-command="openWorkspace"><span class="name">Open trace graph</span><span>↗</span></div></section>
`}`;
    app.querySelectorAll('[data-command]').forEach(el => el.onclick = () => post({ type: el.dataset.command }));
    app.querySelectorAll('[data-toggle]').forEach(el => el.onclick = () => {
      const key = el.dataset.toggle;
      collapsed.has(key) ? collapsed.delete(key) : collapsed.add(key);
      vscode.setState({ collapsed: [...collapsed] }); render();
    });
    app.querySelectorAll('[data-action]').forEach(el => el.onclick = () => post({ type: 'action', action: el.dataset.action, revision: model.revision, stage: model.currentStage, digest: current.digest }));
    app.querySelectorAll('[data-artifact]').forEach(el => el.onclick = () => post({ type: 'openArtifact', path: el.dataset.artifact }));
  }
  window.addEventListener('message', event => { if (event.data.type === 'state') { S = event.data.state; render(); } });
  // Carry an existing sidebar draft into the new chat on first use.
  if (saved.draft) { post({ type: 'migrateDraft', text: saved.draft }); vscode.setState({ collapsed: [...collapsed] }); }
  post({ type: 'ready' });
})();
