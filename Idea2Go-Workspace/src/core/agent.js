/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const { EventEmitter } = require('node:events');
const path = require('node:path');
const { CodexClient } = require('../codex/client');
const { setupTrust } = require('../codex/trust');

class CodexAgent extends EventEmitter {
  constructor({ root, executable, model = '', threadId = null, saveThread = async () => {}, client, isTrusted = () => false, log = () => {} }) {
    super();
    Object.assign(this, { root, model, threadId, saveThread, isTrusted, log });
    this.client = client || new CodexClient({ cwd: root, executable, log });
    this.requests = new Map();
    this.items = new Map();
    this.client.on('state', state => this.emit('connection', state));
    this.client.on('notification', message => this.onNotification(message));
    this.client.on('request', message => this.onRequest(message));
    this.client.on('disconnect', error => {
      this.resumed = false;
      this.remoteTurnId = null; this.emit('remoteTurn', null);
      this.requests.clear(); this.emitRequests();
      this.finish(error || new Error('Codex disconnected.'));
      if (error) this.emit('warning', error.message);
    });
  }

  async connect() {
    if (this.preparing) return this.preparing;
    if (this.active || this.remoteTurnId) throw new Error('Codex is already working. Stop the current turn or wait for completion.');
    const generation = this.generation || 0;
    const check = () => {
      if (!this.isTrusted()) throw new Error('Trust this VS Code workspace before starting Codex.');
      if ((this.generation || 0) !== generation) throw new Error('Настройка доверия остановлена.');
      if (this.active || this.remoteTurnId) throw new Error('Stop the current turn before configuring trust.');
    };
    this.preparing = (async () => {
      try {
        check();
        this.emit('trust', { status: 'checking', message: 'Подключение к Codex…' });
        await this.client.connect();
        check();
        // Discover a saved running turn before any configuration writes or server restart.
        if (this.threadId && !this.resumed) {
          const result = await this.client.request('thread/read', { threadId: this.threadId, includeTurns: true });
          if (result.thread.turns?.some(turn => turn.status === 'inProgress')) {
            await this.ensureThread();
            throw new Error('The saved session is still running. Wait or press Stop before configuring trust.');
          }
        }
        await setupTrust({ client: this.client, root: this.root, check,
          reconnect: async () => { check(); this.client.dispose(); await this.client.connect(); check(); },
          report: message => this.emit('trust', { status: 'checking', message }),
        });
        this.emit('trust', { status: 'ready', message: 'Проект и хуки Idea2Go доверены' });
      } catch (error) {
        this.emit('trust', { status: 'error', message: error.message });
        throw error;
      }
      const account = await this.client.request('account/read', { refreshToken: false });
      check();
      if (account.requiresOpenaiAuth && !account.account) throw new Error('Codex is not signed in. Run codex login in a terminal, then connect again.');
    })();
    try { await this.preparing; } finally { this.preparing = null; }
  }

  async ensureThread() {
    if (this.resumed) return;
    const params = { cwd: this.root, sandbox: 'workspace-write', approvalPolicy: 'on-request' };
    if (this.model) params.model = this.model;
    const method = this.threadId ? 'thread/resume' : 'thread/start';
    const result = await this.client.request(method, this.threadId ? { ...params, threadId: this.threadId } : params);
    if (result.thread.cwd && path.resolve(result.thread.cwd) !== path.resolve(this.root)) throw new Error('The saved Codex thread belongs to another project. Start a new session.');
    this.threadId = result.thread.id;
    this.resumed = true;
    await this.saveThread(this.threadId);
    this.emit('thread', this.threadId);
    this.emit('history', result.thread.turns || []);
    const running = result.thread.turns?.find(turn => turn.status === 'inProgress');
    this.remoteTurnId = running?.id || null;
    this.emit('remoteTurn', this.remoteTurnId);
  }

  async send(text) {
    if (this.sending) throw new Error('Codex is already working. Stop the current turn or wait for completion.');
    this.sending = true;
    try {
      await this.connect();
      await this.ensureThread();
      if (this.remoteTurnId) throw new Error('The saved session is still running. Wait or press Stop before sending another message.');
      this.items.clear();
      return await new Promise((resolve, reject) => {
        const active = { resolve, reject, turnId: null };
        this.active = active;
        this.client.request('turn/start', { threadId: this.threadId, input: [{ type: 'text', text }] })
          .then(result => { if (this.active === active) active.turnId = result.turn.id; })
          .catch(error => { if (this.active === active) this.finish(error); });
      });
    } finally { this.sending = false; }
  }

  finish(error, turn) {
    const active = this.active;
    this.active = null;
    this.requests.clear(); this.emitRequests();
    if (!active) return;
    if (error) active.reject(error); else active.resolve(turn);
  }

  onNotification({ method, params: p = {} }) {
    if (p.threadId && p.threadId !== this.threadId) return;
    if (method === 'warning' || method === 'configWarning') this.emit('warning', p.message || p.summary);
    if (method === 'serverRequest/resolved') { this.requests.delete(p.requestId); this.emitRequests(); }
    if (method === 'turn/completed' && p.turn.id === this.remoteTurnId) {
      this.remoteTurnId = null; this.emit('remoteTurn', null);
    }
    if (!this.active) return;
    if (method === 'turn/started') this.active.turnId = p.turn.id;
    if (p.turnId && this.active.turnId && p.turnId !== this.active.turnId) return;
    if (method === 'item/agentMessage/delta') this.emit('message', { id: p.itemId, delta: p.delta });
    if (method === 'item/started' || method === 'item/completed') {
      this.items.set(p.item.id, p.item);
      if (p.item.type === 'agentMessage') this.emit('message', { id: p.item.id, text: p.item.text || '' });
      else if (['commandExecution', 'fileChange', 'plan', 'mcpToolCall', 'webSearch'].includes(p.item.type)) this.emit('item', p.item);
    }
    if (method === 'turn/diff/updated') this.emit('diff', p.diff);
    if (method === 'turn/plan/updated') this.emit('plan', p.plan);
    if (method === 'hook/completed') this.log(`Hook: ${JSON.stringify(p.run)}\n`);
    if (method === 'error') this.emit('warning', p.error.message);
    if (method === 'turn/completed' && (!this.active.turnId || p.turn.id === this.active.turnId)) {
      this.finish(p.turn.status === 'failed' ? new Error(p.turn.error?.message || 'Codex turn failed.') : null, p.turn);
    }
  }

  onRequest(request) {
    const p = request.params || {};
    const turnId = this.active?.turnId || this.remoteTurnId;
    if ((!this.active && !this.remoteTurnId) || (p.threadId && p.threadId !== this.threadId) || (p.turnId && turnId && p.turnId !== turnId)) {
      this.client.rejectRequest(request.id, 'No matching active turn'); return;
    }
    const supported = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request'];
    if (!supported.includes(request.method)) {
      this.client.rejectRequest(request.id);
      this.emit('warning', `Unsupported Codex request: ${request.method}`);
      return;
    }
    this.requests.set(request.id, { ...request, item: this.items.get(p.itemId) });
    this.emitRequests();
  }

  emitRequests() { this.emit('requests', [...this.requests.values()]); }

  answer(id, { decision, answers } = {}) {
    const request = this.requests.get(id);
    if (!request) throw new Error('This Codex request is no longer pending.');
    const p = request.params;
    let result;
    if (request.method === 'item/tool/requestUserInput') {
      const values = {};
      for (const question of p.questions) {
        const answer = answers?.[question.id];
        if (typeof answer !== 'string' || !answer.trim()) throw new Error('Answer every question before submitting.');
        values[question.id] = { answers: [answer.trim()] };
      }
      result = { answers: values };
    } else if (request.method === 'mcpServer/elicitation/request') {
      // Generic external forms are declined explicitly; no invented answers or automatic URL flows.
      if (decision !== 'decline') throw new Error('This client supports declining MCP elicitation. Use the Codex CLI for this external form.');
      result = { action: 'decline', content: null };
    } else {
      if (!['accept', 'decline'].includes(decision)) throw new Error('Invalid approval decision.');
      if (Array.isArray(p.availableDecisions) && !p.availableDecisions.includes(decision)) throw new Error('This decision is not offered by Codex.');
      result = request.method === 'item/permissions/requestApproval'
        ? { permissions: decision === 'accept' ? p.permissions : {}, scope: 'turn' }
        : { decision };
    }
    this.client.respond(id, result);
    this.requests.delete(id); this.emitRequests();
  }

  async interrupt() {
    const turnId = this.active?.turnId || this.remoteTurnId;
    if (turnId) return this.client.request('turn/interrupt', { threadId: this.threadId, turnId });
    if (this.sending || this.preparing) this.dispose();
  }

  async newSession() {
    if (this.sending || this.remoteTurnId) throw new Error('Stop the current turn before starting a new session.');
    this.client.dispose();
    this.threadId = null; this.resumed = false;
    await this.saveThread(null);
    this.emit('thread', null);
  }

  dispose() { this.generation = (this.generation || 0) + 1; this.client.dispose(); }
}

module.exports = { CodexAgent };
