# AGENT_ADAPTER_CONTRACT.md

The Idea2Go agent adapter program contract (apiVersion 1).

An adapter is the only place that knows a specific agent CLI: locating the
executable, command-line arguments, output formats, sessions, permissions,
and error normalization. Everything outside an adapter works with any agent
unchanged.

## 1. Manifest

Every adapter lives in an `adapters/<id>/` directory and is described by a
`manifest.json` checked against `schemas/agent/manifest.schema.json`:

```json
{
  "id": "opencode",
  "name": "OpenCode",
  "apiVersion": 1,
  "entrypoint": "adapter.mjs",
  "executable": "opencode",
  "transport": "cli"
}
```

| Field | Meaning |
|---|---|
| `id` | The configuration key and CLI argument: `[a-z][a-z0-9-]*`, equal to the directory name |
| `name` | A human-readable name for output |
| `apiVersion` | The contract version; the registry rejects incompatible values |
| `entrypoint` | Always `adapter.mjs`; the module must export a default class |
| `executable` | The executable name for the PATH lookup (or an absolute path) |
| `transport` | The transport; apiVersion 1 supports only `cli` |

## 2. The adapter class

The class extends `AgentAdapter` from
[`adapters/contract.mjs`](../adapters/contract.mjs) and implements all
methods:

```js
export default class MyAdapter extends AgentAdapter {
  async detect()                  // { available, executable, version }
  async getVersion()              // string | null
  async getCapabilities()         // the capabilities object (section 4)
  async validateConfig()          // checks config.agents.<id>; throws AgentError
  async startSession(request)      // { sessionId, nativeSessionId? }
  async sendMessage(session, request, options)   // a normalized result
  async resumeSession(sessionId, context)        // { sessionId, nativeSessionId }
  async cancel(session)           // boolean: whether a turn was active
  async closeSession(session)    // idempotent
  async getModelOptions(cwd, signal) // Promise<ModelOption[] | null>
}
```

The registry checks the contract structurally (the presence of all methods),
not with `instanceof`: the registry and the adapter may be loaded from two
copies of the kit (the sources and the installed copy).

### Installer model catalog

`getModelOptions(cwd, signal)` accepts an optional target project directory
and an optional `AbortSignal`. If the signal is already aborted, skip the
lookup. If it aborts during a lookup, stop the catalog process group.
Return `null` if no programmatic catalog is available. The installer also
offers manual entry and agent settings on an empty list or a failed lookup.

```ts
interface ModelOption {
  id: string
  displayName?: string
  isDefault?: boolean
  reasoningEfforts?: string[]
  defaultReasoningEffort?: string
}
```

Use the agent's CLI identifier as `id`. Display names and defaults are
menu hints. Only an explicit selection overrides the agent. Offer levels
only when the adapter supports reasoning effort and the selected model
lists them. Limit the entire lookup to 10 seconds and stop its processes.
Use only the agent interface, without provider API calls, credential file
access, test prompts or persistent catalogs.

### Errors

All adapter failures normalize into an `AgentError` with a stable code:

| Code | Situation |
|---|---|
| `IDEA2GO-AGENT-001` | Manifest or contract violation |
| `IDEA2GO-AGENT-002` | A message failed schema validation |
| `IDEA2GO-AGENT-003` | Missing executable, crash exit, malformed output |
| `IDEA2GO-AGENT-004` | Invalid agent configuration |
| `IDEA2GO-AGENT-005` | Turn timeout or cancellation |
| `IDEA2GO-AGENT-006` | A saved session is unavailable |
| `IDEA2GO-SECURITY-001` | An attempt to use a full-access mode |

## 3. Request and result

The orchestrator prepares an agent-neutral request (the
`schemas/agent/request.schema.json` schema) and renders the single message
itself ([`orchestrator/context.mjs`](../orchestrator/context.mjs)). The
adapter does NOT build context — it only delivers `options.message` to its
CLI and turns the output into a result (the
`schemas/agent/result.schema.json` schema):

```json
{ "type": "message", "content": "...", "sessionId": "...", "metadata": {} }
```

- `type` ∈ `question | message | draft | progress | error`.
- `sessionId` is the agent's native session id (or null). The orchestrator
  stores it and calls `resumeSession` on the next turn.
- A draft is detected by the bytes of a file in the isolated working
  directory (`context.workspace`); the agent's self-report never influences
  the save decision.

Turn errors are thrown as `AgentError`; the `type: "error"` result is
reserved for soft error messages that the orchestrator shows to the user
without ending the dialogue.

## 4. Capabilities

`getCapabilities()` returns an honest matrix (the
`schemas/agent/capabilities.schema.json` schema) based on confirmed
documentation and the installed version:

```json
{
  "headless": true,          // a non-interactive CLI mode exists
  "structuredOutput": true,  // a documented machine-readable output format
  "streaming": true,         // events arrive while the turn runs
  "sessionResume": true,     // native session resume
  "modelSelection": true,     // model choice from the CLI
  "reasoningEffort": true,   // effort-level control from the CLI
  "toolRestrictions": true,  // permission restriction from the CLI
  "internetSearch": true,    // controllable web search
  "attachments": true         // file attachments in the message
}
```

With `sessionResume: false`, the orchestrator opens a new session for every
turn and restores the context itself: the message carries the instructions,
the approved documents list, the ID registry, and a brief instruction that
points at the workspace files — including the complete prior dialogue in
`prior-dialogue.md`. The request never embeds the history; the agent manages
its own context window. With `sessionResume: true` but an unavailable
saved session (an `AgentError` from `resumeSession`), the orchestrator does
the same once and clears the saved id.

Security is never weakened automatically. Full-access modes
(`danger-full-access`, `yolo`, bypass) are rejected with
`IDEA2GO-SECURITY-001` in both configuration and CLI arguments.

## 5. Configuration

The `agents.<id>` section of `.agents/config.json` belongs to the adapter.
Common rules: unknown keys are rejected; keys and types are checked by the
adapter itself in `validateConfig()` (the `validateConfigSection` helper in
`adapters/cli-shared.mjs`). Keys, tokens, and passwords are never stored in
the project configuration.

Standard keys:

| Key | Type | Meaning |
|---|---|---|
| `executable` | string | Absolute path to the executable (overrides PATH) |
| `model` | string | Model; the adapter validates the format |
| `reasoningEffort` | string | Non-empty effort level string. The agent determines availability |
| `timeoutMs` | integer | A positive per-turn timeout in milliseconds |

## 6. Transport

The only apiVersion 1 transport starts a CLI through `Bun.spawn`
([`orchestrator/transport/process.mjs`](../orchestrator/transport/process.mjs)).
The transport gives the adapter:

- bounded output capture (64 MB) and an overflow flag;
- a turn timeout with SIGTERM and a fail-safe SIGKILL;
- turn cancellation (`cancel`);
- a per-line stdout callback for JSONL progress.

Hooks, MCP, and ACP are not used. Alternative transports may arrive in future
contract versions through a new `transport` value in the manifest.

## 7. Registry

`adapters/registry.mjs` loads only the trusted adapters shipped with the kit
(`.agents/idea2go/adapters/`). It checks the manifest schema, `apiVersion`,
that `id` matches the directory name, the absence of duplicates, the
structural implementation of the contract, and capability validity. Arbitrary
code from a user project is never loaded. Adding a new adapter requires no
changes to the core, the orchestrator, the CLI, or the installer — see
[HOW_TO_ADD_A_NEW_AGENT.md](HOW_TO_ADD_A_NEW_AGENT.md).

## 8. Contract tests

`tests/contract/adapter-contract.test.mjs` is mandatory for every adapter and
checks the contract independently of the implementation: registry loading,
the capabilities matrix, the refusal of full-access modes, the refusal of
unknown configuration keys, detection, and a scripted turn (the mock adapter
runs the full path; a real adapter runs against a fake executable).
