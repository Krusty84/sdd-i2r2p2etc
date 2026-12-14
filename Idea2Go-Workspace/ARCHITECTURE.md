# Idea2Go Workspace Architecture

## Overview

Idea2Go Workspace is a JavaScript VS Code extension that displays the state of an installed SDD kit and sends user requests to a child `codex app-server` process. The entry point and view registrations are defined in [package.json](package.json).

The extension operates on one selected workspace folder. The kit files in that folder are the source of truth for stage state. The project model in memory supports rendering and preliminary checks; the installed kit runtime performs stage transitions through Codex hooks. The kit itself is described in the [parent repository's architecture document](../ARCHITECTURE.md), while user workflows and installation are covered in the [README](README.md).

## Repository structure

| Path | Responsibility |
| --- | --- |
| [src/extension.js](src/extension.js) | Activation, the shared `Store`, `createController`, commands, folder selection, the file watcher, and component wiring. |
| [src/core/agent.js](src/core/agent.js) | `CodexAgent`: connection, threads, turns, events, and responses to server requests. |
| [src/core/model.js](src/core/model.js) | SDD loading and validation, artifact indexing, relationships, and data for rendering. |
| [src/core/actions.js](src/core/actions.js) | Approval eligibility checks and control message construction. |
| [src/codex/](src/codex/) | The app-server process and transport, plus project and hook trust setup. |
| [src/util/](src/util/) | File reading, path resolution, and loading the bundled runtime. |
| [src/ui/](src/ui/) | Webview providers, browser code for chat and graph views, HTML, CSS, the icon, and the status bar. |
| [scripts/build.js](scripts/build.js), `media/`, `vendor/` | The build and its output: webview assets and a copy of the kit's validation modules. |
| [test/](test/), [scripts/](scripts/) | Unit tests, integration tests, and separate smoke checks. |
| [.vscode/](.vscode/) | Extension Development Host launch configuration and the build task. |

The repository also retains prototype files: [src/core/schemas/](src/core/schemas/), [src/util/validate.js](src/util/validate.js), and [src/core/extension.js](src/core/extension.js). The last file simply forwards loading to the main entry point. These files are outside the current execution path and are excluded from the VSIX through [.vscodeignore](.vscodeignore).

## Main runtime components and boundaries

### Activation, store, and controller

`activate()` in [src/extension.js](src/extension.js) creates one `Store`, an Output Channel, views, and commands. It selects a folder containing `.agents/STATUS.json`, falling back to the first workspace folder if none contains that file. The selected project path is canonicalized with `realpath`.

`Store` holds the SDD model, selected node, graph/board mode, chat, draft input, connection and trust status, pending requests, diff, and plan. `set()` mutates the shared object and synchronously notifies subscribers. There is no separate state management library.

`createController()` handles VS Code commands and webview messages. It checks project availability, prevents overlapping operations through `busy`/`remoteBusy`, invokes the model or agent, and publishes results. The same controller opens documents and the graph, serializes state for the UI, and handles errors.

The directory structure does not enforce strict architectural layers: `extension.js` combines VS Code integration with workflow coordination. `core/agent.js` depends on `codex/`, `core/model.js` depends on `util/`, and `util/files.js` uses the kit runtime's resolver. Active `core` modules do not import VS Code; dependencies such as checking Workspace Trust and saving the thread ID are passed to the agent through its constructor.

### SDD model and stage actions

[loadModel()](src/core/model.js) reads STATUS, the workflow, TRACE, and Markdown artifacts. It checks stage order and state, identifier registries, approved documents, and stored relationships. Artifact errors become part of the model so the UI can display the affected document. A folder without a kit returns `null`. A missing STATUS in an installed project, a v1 file or an unfinished transaction blocks model loading.

Rendering uses `parseArtifact()`, which tolerates incomplete text. It indexes record headings, document line positions, and references. Bundled runtime functions determine validity, so a node appearing in the graph does not by itself mean the document can be approved. The model uses verified TRACE links and direct Markdown references. The shared runtime derives the expectations of each task.

[approvalBlockers() and stagePrompt()](src/core/actions.js) produce preliminary constraints and action text. Before Approve, Reject, and Reopen, the controller rereads state and compares the stage and revision with those displayed; Approve also compares the document digest. These checks do not replace the installed runtime's validation and locking when writing state.

### Codex agent and transport

[CodexAgent](src/core/agent.js) coordinates connection, trust setup, thread restoration, and turn startup. One instance serves the selected folder. The controller creates it lazily when Codex is first accessed.

[CodexClient](src/codex/client.js) launches `codex app-server --listen stdio://` without a command shell. After the process emits its spawn event, the client performs the `initialize` / `initialized` handshake. JSONL on stdout carries responses, notifications, and server-initiated requests; stderr is forwarded to the log. The client matches responses to pending promises by request ID and passes events to the agent through `EventEmitter`.

The default timeout for an individual RPC response is 30 seconds. This does not limit the duration of an entire model turn: after the `turn/start` response, the agent waits for a completion event. On an RPC timeout, malformed JSON, or process exit, the client closes the connection and rejects pending operations. User requests are not automatically resent.

### User interface

| View | Implementation | Contents |
| --- | --- | --- |
| `sdd.sidebar` in Activity Bar container `sdd` | [sidebarView.js](src/ui/sidebarView.js), [sidebar.js](src/ui/sidebar.js) | Pipeline, Artifacts, stage actions, and opening chat. |
| `sdd.chat` in Panel container `sdd-chatPanel` | The same `WebviewProvider`, [chat.js](src/ui/chat.js) | Chat, input, connection, trust, questions, permissions, the plan, and turn controls. |
| `sdd.workspace` in an editor tab | [workspacePanel.js](src/ui/workspacePanel.js), [workspace.js](src/ui/workspace.js) | Graph/board views, node layout, chain highlighting, zoom, and navigation. |
| Status bar | [statusBar.js](src/ui/statusBar.js) | Stage, revision, and the number of detected issues. |

Browser code uses the DOM and `acquireVsCodeApi()`. Actions reach the Extension Host through `postMessage`; updates arrive as `{ type: 'state', state }`. Webviews receive the shared serialized model and render the parts they need. They do not launch Codex or read the project's file system directly.

[webviewHtml.js](src/ui/webviewHtml.js) generates HTML with a CSP and a script nonce. Local resources are restricted to `media/`. Providers subscribe to the store and dispose of their subscriptions when a view is destroyed. Webview context is retained while hidden; the extension owns the agent's lifecycle, independently of Panel visibility.

## Data flow and state ownership

### Project refresh

1. Activation, Refresh, or a file watcher event calls `reload()`.
2. The watcher monitors `.agents`, `docs`, and `.codex` in the selected folder; events are debounced for 200 ms.
3. `loadModel()` reads and validates files through [util/files.js](src/util/files.js) and [util/runtime.js](src/util/runtime.js).
4. The result is written to the store, and subscribers update the views. A load counter prevents an older asynchronous result from replacing a newer one.

The shared reader checks the transaction journal and compares file bytes and the revision before accepting the model. During recovery a trusted user can send an explicit decision through the chat. The hook consumes it for recovery.

### Sending a message and executing an action

1. A webview sends `ask` or `action`; a VS Code command invokes the same controller. Commands such as `/draft` are converted into a stage action.
2. The controller checks Workspace Trust and the project. The selected entity ID is appended to ordinary messages. `$idea2go-*` invocations are passed without additional context because kit hooks depend on their syntax.
3. The agent prepares the connection and checks the kit. If a saved thread exists, it checks for an already running turn.
4. `thread/start` or `thread/resume` selects a thread with the project's `cwd`, `sandbox: workspace-write`, and `approvalPolicy: on-request`. A nonempty `sdd.model` setting is passed as an override.
5. `turn/start` sends the text. The agent converts message, plan, diff, and tool events into events consumed by the store. Final message text replaces accumulated deltas.
6. After completion or an error, the controller rereads the project. If the revision has not changed after a decision, the UI reports that the runtime transition has not been confirmed.

The agent stores server-initiated permission and input requests and displays them in chat. User responses pass through `answer()` back to the transport. The agent checks that a request belongs to the current thread/turn and is still pending. Stop interrupts a known turn through `turn/interrupt`; during connection preparation, it cancels preparation and closes the client.

### Trust setup

[setupTrust()](src/codex/trust.js) runs on Connect and before sending a message, after Workspace Trust has been checked. This operation does not call the model.

1. `config/read` returns the configuration and its layers. Writes target the main user layer, using its file path and version.
2. When necessary, `config/batchWrite` saves `projects[canonicalPath].trust_level = trusted`. The path is passed as a literal object key rather than as part of the `keyPath` string.
3. After a write, the client reconnects. `hooks/list` must return exactly one definition each for `userPromptSubmit` and `preToolUse` from `.codex/hooks.json`, with handler paths pointing to the installed Idea2Go kit.
4. For modified, untrusted, or disabled hooks, `enabled` and `trusted_hash` are written using the key and current hash returned by the server.
5. After reconnecting, both hooks and the five enabled project skills are checked. Success publishes trust status `ready`; failure publishes `error` with a retry option.

Writes use `upsert`, `expectedVersion`, and `reloadUserConfig`. Values that already meet the requirements are not rewritten. Trust does not approve execution of a specific command: tool permissions are handled separately. A missing or ambiguous hook, an administrator-disabled hook, or configuration that fails to take effect stops preparation. Authentication is checked through `account/read` after trust setup; successful trust setup does not by itself mean the account is ready.

### State storage

| Data | Storage and owner |
| --- | --- |
| Stages, registries, digests, and approved relationships | The project's `.agents/STATUS.json` and `.agents/TRACE.json`; the installed kit runtime performs writes. |
| Specifications | Markdown files named in the workflow; the extension reads them, and changes made by Codex go through the installed kit. |
| Current model, chat, plan, diff, and active requests | `Store` and `CodexAgent` in Extension Host memory. |
| Thread ID and draft input for each folder | `context.workspaceState`, under `thread:<folder URI>` and `draft:<folder URI>`. |
| Full thread history | Codex storage; the extension retrieves history through `thread/resume` and turns it into UI messages. |
| Graph zoom/position and local webview state | The webview API's `getState()` / `setState()`; draft input is also passed to the store. |
| Project and hook trust | User-level Codex configuration, modified through app-server. |

## Key design decisions

- **One owner of SDD transitions.** The extension does not implement its own STATUS or TRACE writes. Exact control messages preserve the contract with the installed kit's `UserPromptSubmit` hook.
- **Two runtime copies with different roles.** `vendor/` contains modules for local reading and validation; Codex executes handlers from the project's `.agents/idea2go/runtime/` to manage state. Building the extension does not update the installed kit.
- **A shared store for all views.** Selecting a graph node provides chat context without separate synchronization between webviews. The controller remains the common handler for their actions.
- **Validation at the Extension Host boundary.** Controller checks supplement disabled buttons: the controller checks action state and permits opening only SDD artifacts. `safePath()` delegates project escape and symbolic link checks to the kit's resolver.
- **Connection closure when an RPC outcome is uncertain.** The client does not retry a potentially mutating request after a timeout. The user reconnects and checks the thread state.

## External dependencies and integrations

The extension uses the VS Code API and built-in Node.js modules; [package.json](package.json) declares no npm runtime dependencies. Extension Host code uses CommonJS `.js`, browser assets use plain JavaScript, and the bundled kit runtime uses ESM `.mjs`, loaded through dynamic `import()`.

Codex CLI is installed and authenticated separately. `sdd.codexPath` specifies its executable. The extension uses the `config/*`, `hooks/list`, `skills/list`, `account/read`, `thread/*`, and `turn/*` RPC families, along with notifications and server-initiated requests. It implements the required subset of the protocol; smoke scripts check compatibility with a specific version. The tested version recorded in the README is Codex CLI 0.153.4.

The kit must already be installed in the target project. Its handlers require Bun; the installer and test fixtures reside in the parent repository. VS Code runs the extension on the workspace side (`extensionKind: workspace`), which also determines where Codex and project files reside in Remote SSH/WSL.

## Build and validation notes

[scripts/build.js](scripts/build.js) copies the listed browser assets from `src/ui/` to `media/`, eight validation modules from `../common/plugin/runtime/` and the schemas to `vendor/`, and the parent project's license. Adding a browser asset requires updating this explicit list. Edit source files rather than generated directories.

Building from source requires the parent kit repository. The VSIX includes the validation runtime and works without that source tree, but still requires an installed kit in the user's project and Codex CLI. `npm run package` invokes VSCE; `vscode:prepublish` rebuilds before packaging. Exclusion rules are defined in [.vscodeignore](.vscodeignore).

| Check | What it verifies |
| --- | --- |
| `npm test` | The build and `node --test test/*.test.js`: transport, agent, trust, controller, and model behavior using temporary RU/EN kit installations. |
| [test/vscode-smoke.js](test/vscode-smoke.js) | Extension Host activation, Panel registration, commands, state retention while hidden, navigation, the watcher, and server startup failure. |
| [scripts/smoke-ui.js](scripts/smoke-ui.js) | Browser assets through Playwright: a compact Panel, input, drafts, questions, and permissions. Requires a separate Playwright installation and browser. |
| [scripts/smoke-trust.js](scripts/smoke-trust.js) | A real app-server with temporary Codex configuration: trust writes, a repeat check without writes, a changed hash, and preservation of unrelated settings. |
| [scripts/smoke-codex.js](scripts/smoke-codex.js) | Reading metadata from a real app-server and creating an ephemeral thread without sending a message to the model. |

Smoke checks are not part of `npm test`. Fixture preparation and development commands are described in the [README](README.md#разработка-и-проверки). These checks do not replace a complete document-editing workflow with a real model: they do not automatically run such a turn.

## Known constraints

- One selected folder and one active turn are handled at a time. There is no message queue or parallel management of multiple projects.
- The extension uses a child app-server over stdio. Connections to an external server over WebSocket are not implemented.
- The UI retains the latest 300 messages. On resume, history is loaded in full from the response; there is no separate interface for paginated history.
- Arbitrary MCP forms support only an explicit decline. Unsupported server-initiated requests are rejected rather than executed automatically.
- The bundled runtime and the kit installed in the project are not automatically kept at matching versions. Local validation remains preliminary; the project's runtime makes the final decision.
- Stop does not roll back files already changed. New session clears the selected thread ID but does not delete history in Codex.
- Virtual workspaces are disabled in the manifest. Restricted Mode allows reading and local validation; launching Codex requires a trusted workspace. The README lists the kit's platform constraints and environment requirements.
