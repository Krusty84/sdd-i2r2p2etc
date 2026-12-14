/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const vscode = require('vscode');
const fs = require('node:fs');
const { loadModel } = require('./core/model');
const { safePath } = require('./util/files');
const { runtime } = require('./util/runtime');
const { CodexAgent } = require('./core/agent');
const { approvalBlockers, stagePrompt, chatDisplayText } = require('./core/actions');
const { WebviewProvider } = require('./ui/sidebarView');
const { WorkspacePanel } = require('./ui/workspacePanel');
const { StatusBar } = require('./ui/statusBar');

class Store {
  constructor() {
    this.state = { model: null, chat: [], selection: null, view: 'graph', showRetired: false, busy: false,
      error: null, connection: 'disconnected', threadId: null, requests: [], diff: '', plan: [], activity: '', root: null, trusted: false, remoteBusy: false, draft: null, trust: { status: 'idle', message: '' } };
    this.listeners = new Set();
  }
  get() { return this.state; }
  set(patch) { Object.assign(this.state, patch); for (const listener of this.listeners) listener(this.state); }
  onChange(listener) { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; }
}

function createController({ store, getAgent, reload, extensionUri, output, focusChat = async () => {} }) {
  const say = (role, text, id, pending = false) => store.set({ chat: [...store.get().chat, { role, text, id, pending, at: Date.now() }].slice(-300) });
  const fail = error => { store.set({ error: error.message }); output.appendLine(error.stack || error.message); };
  const run = async fn => {
    if (store.get().busy || store.get().remoteBusy) { fail(new Error('Codex is working. Wait for completion or press Stop.')); return false; }
    store.set({ busy: true, error: null });
    try { await fn(); return true; } catch (error) { fail(error); return false; }
    finally { store.set({ busy: false, activity: '' }); }
  };
  const requireProject = () => {
    if (!vscode.workspace.isTrusted) throw new Error('Trust this VS Code workspace before starting Codex.');
    if (!store.get().model) throw new Error('Open a project with the SDD kit installed (.agents/STATUS.json).');
  };
  const ctl = {
    say, fail,
    serialize(state) {
      const { model } = state;
      return { ...state, model: model && { currentStage: model.currentStage, revision: model.revision, stages: model.stages,
        entities: model.entities, edges: model.edges, gaps: model.gaps, errors: model.errors,
        blockers: Object.fromEntries(model.stages.map(s => [s.id, approvalBlockers(model, s.id)])) } };
    },
    async handle(message) {
      try {
        if (!message || typeof message.type !== 'string') return;
        switch (message.type) {
          case 'select': if (message.id === null || store.get().model?.entities[message.id]) store.set({ selection: message.id }); return;
          case 'setView': if (['board', 'graph'].includes(message.view)) store.set({ view: message.view }); return;
          case 'toggleRetired': store.set({ showRetired: !store.get().showRetired }); return;
          case 'openChat': return await ctl.openChat();
          case 'manageTrust': return await vscode.commands.executeCommand('workbench.trust.manage');
          case 'draft': if (typeof message.text === 'string') store.set({ draft: message.text }); return;
          case 'migrateDraft': if (store.get().draft === null && typeof message.text === 'string') store.set({ draft: message.text }); return;
          case 'retryTrustSetup': return await ctl.connect();
          case 'openWorkspace': return ctl.openWorkspace();
          case 'open': return await ctl.openEntity(message.id);
          case 'openArtifact': return await ctl.openFile(message.path);
          case 'ask': return await ctl.ask(message.text);
          case 'action': return await ctl.stageAction(message.action, message.revision === undefined ? undefined : {
            revision: message.revision, currentStage: message.stage, digest: message.digest,
          });
          case 'connect': return await ctl.connect();
          case 'disconnect': getAgent().dispose(); return;
          case 'stop': return await getAgent().interrupt();
          case 'newSession': return await ctl.newSession();
          case 'answer': getAgent().answer(message.id, message); return;
          case 'showDiff': return await ctl.showDiff();
          case 'showLogs': output.show(true); return;
          case 'refresh': return await reload();
        }
      } catch (error) { fail(error); }
    },
    openChat() { return focusChat(); },
    openWorkspace() { return WorkspacePanel.show(extensionUri, store, ctl); },
    async openFile(relative, line = 0) {
      const model = store.get().model;
      if (!model) throw new Error('No SDD project loaded.');
      const allowed = ['.agents/STATUS.json', '.agents/TRACE.json', ...model.stages.map(s => s.artifact)];
      if (!allowed.includes(relative)) throw new Error('Only SDD artifacts can be opened from the webview.');
      const document = await vscode.workspace.openTextDocument(await safePath(model.root, relative));
      const position = new vscode.Position(Math.max(0, line || 0), 0);
      await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position), preview: false, viewColumn: vscode.ViewColumn.Beside });
    },
    async openEntity(id) {
      const model = store.get().model, entity = model?.entities[id];
      if (!entity) throw new Error(`${id} was not found.`);
      if (entity.line === null) throw new Error(`${id} is retired and no longer appears in its artifact.`);
      store.set({ selection: id });
      await ctl.openFile(model.stages.find(s => s.id === entity.stage).artifact, entity.line);
    },
    connect() { return run(async () => { await ctl.openChat(); requireProject(); await getAgent().connect(); }); },
    newSession() { return run(async () => { requireProject(); await getAgent().newSession(); store.set({ chat: [], diff: '', plan: [], error: null }); }); },
    async ask(text) {
      if (typeof text !== 'string' || !text.trim()) return;
      text = text.trim();
      if (text.startsWith('/')) {
        if (!/^\/(draft|review|approve|reject|reopen|validate)$/.test(text)) { fail(new Error('Commands: /draft, /review, /approve, /reject, /reopen, /validate')); return; }
        return ctl.stageAction(text.slice(1));
      }
      return run(async () => {
        await ctl.openChat();
        await reload();
        if (store.get().recoveryPending && vscode.workspace.isTrusted) {
          const { parseControlCommand } = await runtime('command-parser');
          if (parseControlCommand(text)) return ctl.send(text);
          throw new Error(store.get().error);
        }
        requireProject();
        const { model, selection } = store.get();
        // Exact skill invocations must reach UserPromptSubmit unchanged.
        let prompt = text;
        if (!text.startsWith('$idea2go-')) {
          const stage = model.stages.find(s => s.id === model.currentStage);
          prompt = [
            stage.state === 'draft' ? `$${stage.skill}` : 'The Idea2Go workflow is complete. Answer in read-only mode; do not modify artifacts or reopen stages.',
            `[Idea2Go Chat context]\nCurrent Idea2Go stage: ${stage.id} (${stage.state}). Artifact: ${stage.artifact}.`,
            'Use the user message below as input for this stage. Continue from the existing conversation and artifact; do not restart the interview or ask for an idea description already supplied. Ask only about missing information. Stay within the current stage; do not implement the application or advance the workflow.',
            selection ? `Selected SDD entity: ${selection}` : '',
            `User message:\n${text}`,
          ].filter(Boolean).join('\n\n');
        }
        await ctl.send(prompt, text);
      });
    },
    async send(prompt, display = prompt) {
      const userId = `user-${Date.now()}`;
      say('user', display, userId, true);
      store.set({ diff: '', plan: [] });
      try {
        const result = await getAgent().send(prompt);
        if (result.status === 'interrupted') say('system', 'Turn stopped. Files already changed by Codex remain on disk.');
      } finally {
        store.set({ chat: store.get().chat.map(message => message.id === userId ? { ...message, pending: false } : message) });
        await reload();
      }
    },
    stageAction(action, expected) {
      const shown = store.get().model;
      expected ||= shown && { revision: shown.revision, currentStage: shown.currentStage, digest: shown.stages.find(s => s.id === shown.currentStage)?.digest };
      return run(async () => {
        await ctl.openChat();
        if (action === 'validate') {
          await reload();
          const model = store.get().model;
          if (!model) throw new Error(store.get().error || 'No SDD project loaded.');
          const problems = model.errors.map(error => `${error.file}: ${error.message}`);
          if (!model.stages.some(stage => stage.exists)) problems.push('No Idea2Go artifacts found in docs.');
          say('system', problems.length ? problems.join('\n') : 'SDD project validation passed.');
          return;
        }
        requireProject();
        await reload();
        const model = store.get().model;
        if (!model) throw new Error(store.get().error || 'Unable to read SDD project.');
        const assertCurrent = () => {
          const latest = store.get().model;
          if (!latest || latest.revision !== expected?.revision || latest.currentStage !== expected?.currentStage ||
              (action === 'approve' && latest.stages.find(s => s.id === latest.currentStage)?.digest !== expected?.digest)) {
            throw new Error('The SDD stage or artifact changed. Review the refreshed state and repeat your decision.');
          }
        };
        if (['approve', 'reject', 'reopen'].includes(action)) assertCurrent();
        let stageId;
        if (action === 'reopen') {
          const approved = model.stages.filter(s => s.state === 'approved').map(s => s.id);
          if (!approved.length) throw new Error('There are no approved stages to reopen.');
          stageId = await vscode.window.showQuickPick(approved, { placeHolder: 'Reopen which stage? Later stages will require approval again.' });
          if (!stageId) return;
          await reload();
          assertCurrent();
        }
        const prompt = stagePrompt(action, model, stageId);
        await ctl.send(prompt);
        if (['approve', 'reject', 'reopen'].includes(action) && store.get().model?.revision === model.revision) {
          say('system', 'The SDD revision did not change. Check the Codex reply and hooks; this decision has not been confirmed by the runtime.');
        }
      });
    },
    async showDiff() {
      if (!store.get().diff) return;
      const doc = await vscode.workspace.openTextDocument({ content: store.get().diff, language: 'diff' });
      await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.Beside });
    },
  };
  return ctl;
}

async function activate(context) {
  const store = new Store();
  const output = vscode.window.createOutputChannel('Idea2Go · Codex');
  let folder, agent, agentConfig, watcher, timer, reloadVersion = 0;
  const reload = async () => {
    const version = ++reloadVersion;
    try {
      const model = folder ? await loadModel({ root: store.get().root }) : null;
      if (version === reloadVersion) store.set({ model, selection: model?.entities[store.get().selection] ? store.get().selection : null, error: null, recoveryPending: false });
    } catch (error) { if (version === reloadVersion) store.set({ model: null, error: error.message, recoveryPending: error.code === 'IDEA2GO-STATE-006' }); }
  };
  const getAgent = () => {
    if (!folder) throw new Error('Open a project folder first.');
    const root = store.get().root;
    const config = vscode.workspace.getConfiguration('sdd', folder.uri);
    const currentConfig = JSON.stringify([root, config.get('codexPath', 'codex'), config.get('model', '')]);
    if (agent && currentConfig !== agentConfig && !agent.sending) { agent.dispose(); agent = null; }
    if (agent) return agent;
    agentConfig = currentConfig;
    const key = `thread:${folder.uri.toString()}`;
    agent = new CodexAgent({ root, executable: config.get('codexPath', 'codex'), model: config.get('model', ''),
      isTrusted: () => vscode.workspace.isTrusted, threadId: context.workspaceState.get(key), saveThread: id => context.workspaceState.update(key, id), log: text => output.append(text) });
    agent.on('connection', connection => store.set({ connection }));
    agent.on('trust', trust => store.set({ trust }));
    agent.on('thread', threadId => store.set({ threadId }));
    agent.on('remoteTurn', turnId => {
      const wasBusy = store.get().remoteBusy;
      store.set({ remoteBusy: !!turnId });
      if (wasBusy && !turnId) void reload();
    });
    agent.on('requests', requests => store.set({ requests }));
    agent.on('diff', diff => store.set({ diff }));
    agent.on('plan', plan => store.set({ plan }));
    agent.on('warning', text => { output.appendLine(text); ctl.say('system', text); });
    agent.on('message', message => {
      const chat = [...store.get().chat];
      const index = chat.findIndex(m => m.id === message.id);
      const previous = index === -1 ? { role: 'agent', id: message.id, text: '' } : chat[index];
      const next = { ...previous, text: message.text ?? previous.text + (message.delta || '') };
      if (index === -1) chat.push(next); else chat[index] = next;
      store.set({ chat: chat.slice(-300) });
    });
    agent.on('item', item => {
      const description = item.command || item.changes?.map(c => c.path).join(', ') || item.tool || item.query || item.text || item.type;
      store.set({ activity: `${item.type}: ${description}`.slice(0, 500) });
      output.appendLine(`${item.type} · ${item.status || ''}: ${description}`);
      if (item.aggregatedOutput) output.appendLine(item.aggregatedOutput);
    });
    agent.on('history', turns => {
      const history = turns.flatMap(turn => (turn.items || []).flatMap(item => {
        if (item.type === 'agentMessage') return [{ id: item.id, role: 'agent', text: item.text }];
        if (item.type === 'userMessage') return [{ id: item.id, role: 'user', text: chatDisplayText(item.content.filter(c => c.type === 'text').map(c => c.text).join('\n')) }];
        return [];
      }));
      const current = store.get().chat;
      // The pending user message is already in the UI while resume loads history.
      if (history.length) store.set({ chat: [...history, ...current.filter(m => !history.some(h => h.id === m.id) && (m.pending || m.role === 'system'))].slice(-300) });
    });
    return agent;
  };
  let chatView;
  const ctl = createController({ store, getAgent, reload, extensionUri: context.extensionUri, output, focusChat: async () => {
    await vscode.commands.executeCommand('sdd.chat.focus');
    chatView.focusInput();
  } });
  chatView = new WebviewProvider(context.extensionUri, store, ctl, 'chat');
  const selectFolder = async selected => {
    if (store.get().busy) throw new Error('Stop Codex before changing the project.');
    agent?.dispose(); agent = null; watcher?.dispose(); clearTimeout(timer);
    folder = selected;
    store.set({ root: folder ? await fs.promises.realpath(folder.uri.fsPath) : null, model: null, chat: [], requests: [], selection: null, diff: '', plan: [], threadId: null, error: null, trust: { status: 'idle', message: '' }, draft: folder ? context.workspaceState.get(`draft:${folder.uri.toString()}`, null) : null });
    if (folder) {
      watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '{.agents,docs,.codex}/**/*'));
      const changed = () => { clearTimeout(timer); timer = setTimeout(reload, 200); };
      watcher.onDidChange(changed); watcher.onDidCreate(changed); watcher.onDidDelete(changed);
    }
    await reload();
  };
  const chooseFolder = async () => {
    const selected = await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Select the SDD project' });
    if (selected) await selectFolder(selected);
  };
  const register = (name, fn) => vscode.commands.registerCommand(`sdd.${name}`, async (...args) => {
    try { return await fn(...args); } catch (error) { ctl.fail(error); vscode.window.showErrorMessage(error.message); }
  });
  context.subscriptions.push(output, new StatusBar(store),
    vscode.window.registerWebviewViewProvider('sdd.sidebar', new WebviewProvider(context.extensionUri, store, ctl), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider('sdd.chat', chatView, { webviewOptions: { retainContextWhenHidden: true } }),
    store.onChange(state => {
      if (folder && state.draft !== null && state.draft !== context.workspaceState.get(`draft:${folder.uri.toString()}`)) {
        void context.workspaceState.update(`draft:${folder.uri.toString()}`, state.draft);
      }
    }),
    register('openChat', () => ctl.openChat()), register('retryTrustSetup', () => ctl.connect()),
    register('openWorkspace', () => ctl.openWorkspace()), register('refresh', reload),
    register('connect', () => ctl.connect()), register('disconnect', () => agent?.dispose()),
    register('stop', () => agent?.interrupt()), register('newSession', () => ctl.newSession()),
    register('showLogs', () => output.show(true)), register('showDiff', () => ctl.showDiff()), register('selectProject', chooseFolder),
    ...['review', 'approve', 'reject', 'reopen', 'validate'].map(action => register(action, () => ctl.stageAction(action))),
    register('draftNext', () => ctl.stageAction('draft')),
    register('askAgent', () => ctl.openChat()),
    register('showTrace', async id => {
      const model = store.get().model;
      if (!model) return;
      id = id || (await vscode.window.showQuickPick(Object.values(model.entities).map(e => ({ label: e.id, description: e.title })), { placeHolder: 'Show trace for…' }))?.label;
      if (model.entities[id]) { store.set({ selection: id, view: 'graph' }); ctl.openWorkspace(); }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => store.set({ trusted: true })),
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      if (folder && !vscode.workspace.workspaceFolders?.some(f => f.uri.toString() === folder.uri.toString())) {
        agent?.dispose();
        store.set({ busy: false });
        await selectFolder(vscode.workspace.workspaceFolders?.[0]).catch(ctl.fail);
      } else if (!folder) await selectFolder(vscode.workspace.workspaceFolders?.[0]).catch(ctl.fail);
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('sdd')) {
        if (store.get().busy) { ctl.say('system', 'Codex settings changed. Disconnect after this turn to apply them.'); return; }
        agent?.dispose(); agent = null;
      }
    }),
    { dispose() { clearTimeout(timer); watcher?.dispose(); agent?.dispose(); WorkspacePanel.current?.panel.dispose(); } },
  );
  store.set({ trusted: vscode.workspace.isTrusted });
  const folders = vscode.workspace.workspaceFolders || [];
  await selectFolder(folders.find(f => fs.existsSync(vscode.Uri.joinPath(f.uri, '.agents/STATUS.json').fsPath)) || folders[0]);
  return { store, controller: ctl };
}

module.exports = { activate, deactivate() {}, Store, createController };
