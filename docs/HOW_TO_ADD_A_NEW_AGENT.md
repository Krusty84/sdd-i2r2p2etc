# HOW_TO_ADD_A_NEW_AGENT.md

How to add a new AI agent to Idea2Go. A new adapter is one directory under
`adapters/` and requires no changes to the core (`core/`), the orchestrator,
the CLI, or the installer.

The full working example with a CLI emulator is the `mock` adapter
([`adapters/mock/`](../adapters/mock/)). The parts are analyzed below; use
them as the starting point.

## 0. Before you start

1. Study the agent's official documentation and `--help`. Confirm every
   flag, output format, and exit code. Unconfirmed parameters are never used.
2. Determine what the CLI can do: non-interactive mode, machine-readable
   output, sessions, model selection, permission restrictions. Mark
   everything missing as `false` in capabilities — the orchestrator uses the
   documented fallbacks.
3. Run the tests: `bun test` must be green before and after the change.

## 1. The adapter directory

```text
adapters/<agent-id>/
  adapter.mjs     the adapter class
  manifest.json   the manifest
  README.md       maintenance notes: confirmed flags, documentation links
```

`manifest.json`:

```json
{
  "id": "mock",
  "name": "Mock Agent (test fixture)",
  "apiVersion": 1,
  "entrypoint": "adapter.mjs",
  "executable": "bun",
  "transport": "cli"
}
```

Rules: `id` equals the directory name and matches `^[a-z][a-z0-9-]*$`;
`apiVersion` is the current contract version (1); `entrypoint` is
`adapter.mjs`; `executable` is the CLI name for the PATH lookup (an absolute
path through configuration can override it).

## 2. A minimal adapter

The skeleton of a real adapter (see
[`adapters/codex/adapter.mjs`](../adapters/codex/adapter.mjs)):

```js
import {
  assertRunOk, classifyReply, parseJsonl, validateConfigSection
} from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

export default class ExampleAdapter extends AgentAdapter {
  async #locate() {
    return resolveExecutable(this.manifest.executable, this.config.executable);
  }

  async getVersion() {
    const executable = await this.#locate();
    if (!executable) return null;
    const run = await spawnProcess({ executable, args: ["--version"], timeoutMs: 15000 }).done;
    return run.code === 0 && run.stdout.trim() ? run.stdout.trim() : null;
  }

  async detect() {
    const executable = await this.#locate();
    if (!executable) return { available: false, executable: null, version: null };
    return { available: true, executable, version: await this.getVersion() };
  }

  async getCapabilities() {
    return {
      headless: true, structuredOutput: true, streaming: false,
      sessionResume: false, modelSelection: false, reasoningEffort: false,
      toolRestrictions: false, internetSearch: false, attachments: false
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, { executable: "string", timeoutMs: "integer" }, this.id);
  }

  async startSession(request) {
    return { sessionId: crypto.randomUUID(), nativeSessionId: null };
  }

  async resumeSession(sessionId, context = {}) {
    // When resume is impossible, throw AgentError: the orchestrator opens a
    // new session and restores the context itself.
    throw new AgentError("IDEA2GO-AGENT-006", "This adapter cannot resume sessions.");
  }

  async cancel(session) {
    if (session?.handle) { session.handle.cancel(); return true; }
    return false;
  }

  async closeSession(session) {
    if (session?.handle) session.handle.cancel();
    session.handle = null;
  }

  async sendMessage(session, request, options = {}) {
    const executable = await this.#locate();
    if (!executable) throw new AgentError("IDEA2GO-AGENT-003", "Executable not found.");
    await this.validateConfig();

    session.handle = spawnProcess({
      executable,
      args: ["run", "--quiet", "-"],       // only confirmed flags
      cwd: request.context.workspace,      // the isolated working directory
      stdin: options.message,               // the orchestrator's single message
      timeoutMs: options.timeoutMs
    });
    const run = await session.handle.done;
    assertRunOk(run, { agent: this.manifest.name });

    const [result] = parseJsonl(run.stdout);   // your output format, your code
    if (!result?.text) throw new AgentError("IDEA2GO-AGENT-003", "No reply.");
    return {
      type: classifyReply(result.text),       // question | message
      content: result.text,
      sessionId: result.sessionId ?? null,    // the native session id, if any
      metadata: { exitCode: run.code }
    };
  }
}
```

Key rules:

- `sendMessage` receives the ready message (`options.message`) and
  `request.context.workspace`. The stage context is built by the orchestrator;
  the adapter neither builds nor changes it.
- The timeout comes from the orchestrator (`options.timeoutMs`); the adapter
  never overrides it silently.
- Errors are only `AgentError` with the codes from
  [AGENT_ADAPTER_CONTRACT.md](AGENT_ADAPTER_CONTRACT.md).
- Never pass full-access CLI flags (`yolo`, `danger-full-access`, bypass) and
  never accept them in configuration.
- Never interpret an agent reply as an Idea2Go command: the draft is detected
  by workspace file bytes.

## 3. A CLI emulator for tests

The working emulator is [`adapters/mock/cli.mjs`](../adapters/mock/cli.mjs):
a Bun script that reads the message, writes the draft into the workspace, and
prints one JSON result line. Scripted commands (`MOCK:REPLY`, `MOCK:WRITE`,
`MOCK:FAIL`, `MOCK:HANG`, `MOCK:SLOWWRITE`) keep the tests deterministic.

For a real adapter, check the contract with a fake executable the way
`tests/contract/adapter-contract.test.mjs` does (the codex section): the
script prints a known event stream, and the adapter must parse it into a
valid result.

## 4. Capabilities honestly

Use the matrix from section 4 of
[AGENT_ADAPTER_CONTRACT.md](AGENT_ADAPTER_CONTRACT.md). Examples of the
consequences:

- `sessionResume: false` → the orchestrator restores the context itself in
  every message: a brief instruction that points at the workspace files,
  including the complete prior dialogue in `prior-dialogue.md`;
  `resumeSession` may simply throw.
- `modelSelection: false` → the installer asks no model for this agent
  (return `null` from `getModelOptions()`).
- With `modelSelection: true`, implement `getModelOptions(cwd, signal)` using the
  agent's non-interactive interface. Return the [live model catalog](AGENT_ADAPTER_CONTRACT.md#installer-model-catalog)
  or inherit the default `null` for manual entry and agent settings.
- `toolRestrictions: true` → the adapter must apply least privilege (for
  example, deny shell) when the CLI allows it.

## 5. Tests

1. The registry picks the adapter up automatically: `idea2go agents list`
   and `tests/contract` check loading, the manifest, and capabilities.
2. Add a scenario to `tests/contract/adapter-contract.test.mjs` if your CLI
   has specifics (follow the scripted codex turn example).
3. Run the full suite: `bun test`.

## 6. Installer

No changes are needed: the installer builds the agent list from `adapters/`.
It asks only for the parameters the selected adapter supports
(`getModelOptions`) and detects installed CLIs through `detect()`.

## 7. Checklist

- [ ] `manifest.json` passes `schemas/agent/manifest.schema.json`.
- [ ] All contract methods are implemented; `validateConfig` rejects unknown
      keys.
- [ ] Capabilities reflect only confirmed CLI abilities.
- [ ] Full-access modes are absent from the code and rejected in
      configuration.
- [ ] Errors are normalized into `AgentError` with stable codes.
- [ ] `idea2go agents list` shows the agent; `idea2go doctor` shows its
      state.
- [ ] `bun test` is green (unit + contract + integration).
- [ ] The adapter `README.md` links the documentation that was used.
