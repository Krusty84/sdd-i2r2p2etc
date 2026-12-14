/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { createInterface } = require('node:readline');

// App-server JSONL transport. Requests and notifications share stdout; stderr is diagnostic only.
class CodexClient extends EventEmitter {
  constructor({ executable = 'codex', cwd, requestTimeout = 30000, spawnProcess = spawn, log = () => {} } = {}) {
    super();
    Object.assign(this, { executable, cwd, requestTimeout, spawnProcess, log });
    this.pending = new Map();
    this.nextId = 1;
    this.state = 'disconnected';
  }

  setState(state) { this.state = state; this.emit('state', state); }

  async connect() {
    if (this.state === 'connected') return;
    if (this.connecting) return this.connecting;
    this.connecting = this.start();
    try { await this.connecting; } finally { this.connecting = null; }
  }

  async start() {
    this.setState('connecting');
    try {
      const child = this.spawnProcess(this.executable, ['app-server', '--listen', 'stdio://'], {
        cwd: this.cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true,
      });
      this.child = child;
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', text => this.log(text));
      child.on('error', error => this.fail(child, new Error(`Cannot start Codex: ${error.message}. Check sdd.codexPath and run codex login.`)));
      child.stdin.on('error', error => this.fail(child, error));
      child.on('exit', (code, signal) => this.fail(child, new Error(`Codex app-server exited (${signal || code}). Connect again to resume.`)));
      this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      this.lines.on('line', line => {
        if (this.child !== child || !line.trim()) return;
        let message;
        try { message = JSON.parse(line); } catch { this.fail(child, new Error('Invalid JSON received from Codex app-server.')); return; }
        if (message.method) {
          this.emit(message.id == null ? 'notification' : 'request', message);
        } else {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) {
            const error = new Error(message.error.message || JSON.stringify(message.error));
            error.code = message.error.code;
            pending.reject(error);
          } else pending.resolve(message.result);
        }
      });
      await once(child, 'spawn').catch(error => { throw new Error(`Cannot start Codex: ${error.message}. Check sdd.codexPath and run codex login.`); });
      await this.request('initialize', { clientInfo: { name: 'idea2go_workspace', title: 'Idea2Go Workspace', version: '1.1.0' } });
      this.send({ method: 'initialized', params: {} });
      this.setState('connected');
    } catch (error) {
      if (this.child) this.fail(this.child, error);
      else this.setState('disconnected');
      throw error;
    }
  }

  send(message) {
    if (!this.child || this.child.stdin.destroyed) throw new Error('Codex app-server is disconnected.');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error(`Codex request timed out: ${method}. The connection was closed; reconnect to check the session.`);
        if (this.child) this.fail(this.child, error);
      }, this.requestTimeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (error) {
        clearTimeout(timer); this.pending.delete(id); reject(error);
      }
    });
  }

  respond(id, result) { this.send({ id, result }); }
  rejectRequest(id, message = 'Unsupported client request') { this.send({ id, error: { code: -32601, message } }); }

  fail(child, error, intentional = false) {
    if (this.child !== child) return;
    this.child = null;
    this.lines?.close();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    child.stdin.destroy();
    child.kill();
    const killTimer = setTimeout(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL'); }, 2000);
    killTimer.unref();
    child.once('exit', () => clearTimeout(killTimer));
    this.setState('disconnected');
    this.emit('disconnect', intentional ? null : error);
  }

  dispose() { if (this.child) this.fail(this.child, new Error('Codex disconnected.'), true); }
}

module.exports = { CodexClient };
