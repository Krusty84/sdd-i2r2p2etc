/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Codex conversation in the VS Code Panel.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};
  const answers = {};
  let S, draft = '', draftRoot, draftEdited = false, scheduled = false, focusPending = false;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const post = message => vscode.postMessage(message);
  const persist = () => { draftEdited = true; vscode.setState({ draft, root: S.root }); post({ type: 'draft', text: draft }); };
  const linkIds = text => esc(text).replace(/\b(EXP|REQ|TASK)-\d{3,}\b/g, id => `<button class="inline-id id ${id.split('-')[0]}" data-open="${id}">${id}</button>`);

  function requestHtml(request, index) {
    const p = request.params;
    if (request.method === 'item/tool/requestUserInput') {
      return `<form class="request" data-request="${index}"><strong>Codex needs your input</strong>${p.questions.map((q, qi) => {
        const key = JSON.stringify([request.id, q.id]);
        const value = answers[key] || '';
        return `<label for="answer-${index}-${qi}">${esc(q.question)}</label>
          ${q.options?.length ? `<div class="answer-options">${q.options.map((option, oi) => `<button type="button" data-option="${oi}" data-question="${qi}" title="${esc(option.description)}">${esc(option.label)}</button>`).join('')}</div>` : ''}
          <input id="answer-${index}-${qi}" data-question="${qi}" type="${q.isSecret ? 'password' : 'text'}" value="${esc(value)}" required autocomplete="off" placeholder="Your answer">`;
      }).join('')}<button class="primary" type="submit">Send answers</button></form>`;
    }
    const external = request.method === 'mcpServer/elicitation/request';
    const details = p.command || request.item?.changes?.map(c => `${c.path}\n${c.diff}`).join('\n\n') || (p.permissions && JSON.stringify(p.permissions, null, 2)) || p.message || '';
    const decisions = p.availableDecisions || ['accept', 'decline'];
    return `<div class="request" data-request="${index}"><strong>${external ? 'External form' : 'Codex requests permission'}</strong>
      <p>${esc(p.reason || p.message || request.method)}</p>${p.cwd ? `<div class="muted">${esc(p.cwd)}</div>` : ''}
      ${p.networkApprovalContext ? `<pre>${esc(JSON.stringify(p.networkApprovalContext, null, 2))}</pre>` : ''}
      ${p.grantRoot ? `<p>Requested root: ${esc(p.grantRoot)}</p>` : ''}
      ${details ? `<details open><summary>Details</summary><pre>${esc(details)}</pre></details>` : ''}
      ${external ? '<p>Use Codex CLI to complete external forms. You can decline this request here.</p>' : ''}
      <div class="stage-actions">${!external && decisions.includes('accept') ? '<button class="primary" data-decision="accept">Allow once</button>' : ''}
      ${external || decisions.includes('decline') ? '<button data-decision="decline">Decline</button>' : ''}</div></div>`;
  }

  function render() {
    if (!S) return;
    const { model, chat, selection, error, connection, requests = [], trust } = S;
    if (draftRoot !== S.root) { draftRoot = S.root; draftEdited = false; draft = S.draft ?? (saved.root === S.root ? saved.draft : '') ?? ''; }
    else if (!draftEdited && S.draft !== null) draft = S.draft;
    const busy = S.busy || S.remoteBusy;
    const focused = document.activeElement;
    const focusId = focused?.id;
    const cursor = focused?.selectionStart;
    const oldChat = document.getElementById('conversation');
    const atBottom = !oldChat || oldChat.scrollHeight - oldChat.scrollTop - oldChat.clientHeight < 80;
    const scrollTop = oldChat?.scrollTop || 0;
    const current = model?.stages.find(s => s.id === model.currentStage);
    const disabled = busy || !S.trusted || !model;
    app.innerHTML = `<div class="connection"><span class="${connection === 'connected' ? 'ok' : 'muted'}">● Codex · ${esc(connection)}</span>
      <span class="session muted" title="${esc(S.threadId || '')}">${S.threadId ? `Session ${esc(S.threadId.slice(0, 8))}` : 'No session yet'}</span><span class="spacer"></span>
      <button data-command="${connection === 'connected' ? 'disconnect' : 'connect'}" ${disabled ? 'disabled' : ''}>${connection === 'connected' ? 'Disconnect' : 'Connect'}</button>
      <button data-command="newSession" ${disabled ? 'disabled' : ''}>New session</button>${S.diff ? '<button data-command="showDiff">Diff</button>' : ''}<button data-command="showLogs">Logs</button></div>
      <div class="notices">
      ${!model ? '<div class="empty">Open a project with the SDD kit installed (.agents/STATUS.json).</div>' : ''}
      ${!S.trusted ? '<div class="banner warn">Trust this VS Code workspace to use Codex. <button data-command="manageTrust">Manage Workspace Trust</button></div>' : ''}
      ${trust.status !== 'idle' ? `<div class="banner ${trust.status === 'error' ? 'warn' : 'muted'}" role="status">${esc(trust.message)} ${trust.status === 'error' ? `<button data-command="retryTrustSetup" ${disabled ? 'disabled' : ''}>Повторить настройку</button>` : ''}</div>` : ''}
      ${error && error !== trust.message ? `<div class="banner warn" role="alert">${esc(error)}</div>` : ''}</div>
      <div id="conversation"><div id="chat" role="log" aria-label="Codex conversation">${chat.length ? chat.map(m => `<div class="msg ${esc(m.role)}"><div class="speaker"><span class="avatar" aria-hidden="true">${m.role === 'agent' ? '◈' : m.role === 'system' ? 'i' : 'U'}</span><span>${m.role === 'agent' ? 'Codex' : m.role === 'system' ? 'System' : 'You'}</span></div><div class="body">${linkIds(m.text)}</div></div>`).join('') : '<div class="muted">Draft the current stage or ask Codex a question. Enter sends; Shift+Enter adds a line.</div>'}</div>
      <div id="requests">${requests.map(requestHtml).join('')}</div>
      ${busy && S.activity ? `<div class="activity muted">${esc(S.activity)}</div>` : ''}
      ${S.plan?.length ? `<details class="plan"><summary>Plan</summary>${S.plan.map(step => `<div>${step.status === 'completed' ? '✓' : '○'} ${esc(step.step)}</div>`).join('')}</details>` : ''}
      </div><div class="composer"><div class="slash">${['draft', 'review', 'approve', 'reject'].map(action => `<button class="chip" data-action="${action}" ${disabled ? 'disabled' : ''}>/${action}</button>`).join('')}</div>
      <div class="ctx">${current ? `<span id="chat-stage" class="stage-context" title="${esc(current.artifact)}">Stage: ${esc(current.id)}${current.state === 'approved' ? ' · read-only' : ''}</span>` : ''}${selection ? `<button class="chip on" id="clear-selection">@${esc(selection)} ×</button>` : '<span class="muted">Select a graph node to add context</span>'}</div>
      <div class="entry"><div class="input"><textarea id="ask" rows="4" aria-label="Message to Codex" aria-describedby="${current ? 'chat-stage ' : ''}composer-hint" placeholder="${current?.id === 'idea' ? 'Describe your idea or answer Codex…' : 'Ask Codex…'}" ${disabled ? 'disabled' : ''}>${esc(draft)}</textarea></div>
      <div class="composer-actions"><button class="primary" id="send" ${disabled ? 'disabled' : ''}>Send</button><button data-command="stop" ${busy ? '' : 'disabled'}>Stop</button></div></div>
      <div id="composer-hint" class="composer-hint muted">Enter to send · Shift+Enter for a new line</div></div>`;
    wireCommands();
    app.querySelectorAll('[data-action]').forEach(el => el.onclick = () => post({ type: 'action', action: el.dataset.action, revision: model?.revision, stage: model?.currentStage, digest: current?.digest }));
    app.querySelectorAll('[data-open]').forEach(el => el.onclick = () => post({ type: 'open', id: el.dataset.open }));
    app.querySelectorAll('[data-request]').forEach(el => {
      const request = requests[Number(el.dataset.request)];
      el.querySelectorAll('[data-decision]').forEach(button => button.onclick = () => { button.disabled = true; post({ type: 'answer', id: request.id, decision: button.dataset.decision }); });
      if (request.method !== 'item/tool/requestUserInput') return;
      const questions = request.params.questions;
      el.querySelectorAll('input').forEach(input => input.oninput = () => { answers[JSON.stringify([request.id, questions[Number(input.dataset.question)].id])] = input.value; });
      el.querySelectorAll('[data-option]').forEach(button => button.onclick = () => {
        const qi = Number(button.dataset.question), question = questions[qi];
        const input = el.querySelector(`input[data-question="${qi}"]`);
        input.value = question.options[Number(button.dataset.option)].label; input.oninput();
      });
      el.onsubmit = event => { event.preventDefault(); post({ type: 'answer', id: request.id, answers: Object.fromEntries(questions.map(q => [q.id, answers[JSON.stringify([request.id, q.id])]])) }); };
    });
    const textarea = document.getElementById('ask');
    const resizeInput = () => { textarea.style.height = 'auto'; textarea.style.height = `${textarea.scrollHeight}px`; };
    resizeInput();
    window.onresize = resizeInput;
    const send = () => { if (!disabled && textarea.value.trim()) { post({ type: 'ask', text: textarea.value }); draft = ''; textarea.value = ''; resizeInput(); persist(); } };
    textarea.oninput = () => { draft = textarea.value; resizeInput(); persist(); };
    textarea.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); } };
    document.getElementById('send').onclick = send;
    const clear = document.getElementById('clear-selection');
    if (clear) clear.onclick = () => post({ type: 'select', id: null });
    const chatElement = document.getElementById('conversation');
    chatElement.scrollTop = atBottom ? chatElement.scrollHeight : scrollTop;
    const restore = focusId && document.getElementById(focusId);
    if (focusPending && !textarea.disabled) { textarea.focus(); focusPending = false; }
    else if (restore && !restore.disabled) { restore.focus({ preventScroll: true }); if (cursor != null && restore.setSelectionRange) restore.setSelectionRange(cursor, cursor); }
  }
  function wireCommands() { app.querySelectorAll('[data-command]').forEach(el => el.onclick = () => post({ type: el.dataset.command })); }
  window.addEventListener('message', event => {
    if (event.data.type === 'focusInput') { focusPending = true; render(); return; }
    if (event.data.type !== 'state') return;
    S = event.data.state;
    const pendingKeys = new Set((S.requests || []).flatMap(r => (r.params.questions || []).map(q => JSON.stringify([r.id, q.id]))));
    for (const key of Object.keys(answers)) if (!pendingKeys.has(key)) delete answers[key];
    if (!scheduled) { scheduled = true; requestAnimationFrame(() => { scheduled = false; render(); }); }
  });
  post({ type: 'ready' });
})();
